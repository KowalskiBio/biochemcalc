//! Teacher-facing aggregates over `practice_attempts`: how the class is
//! doing per topic, per question template, and per student.
//!
//! Only graded answers count (`is_correct` is set); served-but-unanswered
//! rows are deliberately invisible, matching the leaderboard semantics.

use chrono::Utc;
use rusqlite::Connection;
use serde::Serialize;
use uuid::Uuid;

use crate::db::DbError;

/// One aggregate row of a grouping: a topic, a question template, or a user.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttemptStatRow {
    pub key: Uuid,
    pub label: String,
    pub answered: i64,
    pub correct: i64,
}

/// All three groupings plus the overall total, in one response.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttemptStats {
    pub answered: i64,
    pub correct: i64,
    pub by_topic: Vec<AttemptStatRow>,
    pub by_template: Vec<AttemptStatRow>,
    pub by_user: Vec<AttemptStatRow>,
}

const ANSWERED: &str = "COUNT(*) AS answered";
// COALESCE: SUM over an empty set is NULL in SQLite, and a class with no
// graded answers must read as 0, not as an error.
const CORRECT: &str = "SUM(CASE WHEN pa.is_correct = 1 THEN 1 ELSE 0 END) AS correct";
const CORRECT_ZERO: &str =
    "COALESCE(SUM(CASE WHEN pa.is_correct = 1 THEN 1 ELSE 0 END), 0) AS correct";

/// Aggregates graded practice/test answers. `days` limits the window to the
/// last N days by `answered_at`; `None` means all time. `topic_id` narrows
/// every grouping to one topic.
pub fn attempt_stats(
    conn: &Connection,
    topic_id: Option<&Uuid>,
    days: Option<u32>,
) -> Result<AttemptStats, DbError> {
    let mut filter = String::new();
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    if let Some(days) = days {
        let index = params.len() + 1;
        filter.push_str(&format!("AND pa.answered_at >= ?{index} "));
        let cutoff = (Utc::now() - chrono::Duration::days(i64::from(days))).to_rfc3339();
        params.push(Box::new(cutoff));
    }
    if let Some(topic_id) = topic_id {
        let index = params.len() + 1;
        filter.push_str(&format!("AND pa.topic_id = ?{index} "));
        params.push(Box::new(*topic_id));
    }
    let window_params: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();

    let by_topic = grouped(
        conn,
        &format!(
            "SELECT pa.topic_id, t.name, {ANSWERED}, {CORRECT}
             FROM practice_attempts pa
             JOIN topics t ON t.id = pa.topic_id
             WHERE pa.is_correct IS NOT NULL {filter}
             GROUP BY pa.topic_id, t.name"
        ),
        &window_params,
    )?;
    let by_template = grouped(
        conn,
        &format!(
            "SELECT pa.template_id, tm.question_text, {ANSWERED}, {CORRECT}
             FROM practice_attempts pa
             JOIN templates tm ON tm.id = pa.template_id
             WHERE pa.is_correct IS NOT NULL {filter}
             GROUP BY pa.template_id, tm.question_text"
        ),
        &window_params,
    )?;
    let by_user = grouped(
        conn,
        &format!(
            "SELECT pa.user_id, u.username, {ANSWERED}, {CORRECT}
             FROM practice_attempts pa
             JOIN users u ON u.id = pa.user_id
             WHERE pa.is_correct IS NOT NULL {filter}
             GROUP BY pa.user_id, u.username"
        ),
        &window_params,
    )?;

    let overall_sql = format!(
        "SELECT {ANSWERED}, {CORRECT_ZERO}
         FROM practice_attempts pa
         WHERE pa.is_correct IS NOT NULL {filter}"
    );
    let mut stmt = conn.prepare(&overall_sql)?;
    let (answered, correct) = stmt.query_row(window_params.as_slice(), |row| {
        Ok((row.get(0)?, row.get(1)?))
    })?;

    Ok(AttemptStats {
        answered,
        correct,
        by_topic,
        by_template,
        by_user,
    })
}

fn grouped(
    conn: &Connection,
    sql: &str,
    params: &[&dyn rusqlite::ToSql],
) -> Result<Vec<AttemptStatRow>, DbError> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt
        .query_map(params, |row| {
            Ok(AttemptStatRow {
                key: row.get(0)?,
                label: row.get(1)?,
                answered: row.get(2)?,
                correct: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::repos::user_repo::{UserRecord, UserRepo};
    use crate::db::repos::{PracticeRepo, TemplateRepo, TopicRepo};
    use crate::models::{Role, SectionAccess, Template, TemplateMode, Topic};
    use rusqlite::params;
    use std::collections::HashMap;

    fn setup_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory db");
        crate::db::schema::run_migrations(&conn).expect("migrations");
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .expect("fk on");
        conn
    }

    fn insert_user(conn: &Connection, username: &str) -> Uuid {
        let user = UserRecord {
            id: Uuid::new_v4(),
            username: username.into(),
            password_hash: "h".into(),
            role: Role::Student,
            created_at: Utc::now(),
            protected: false,
            email: None,
            sections: SectionAccess::Calculations,
            preferred_section: None,
            invite_code: None,
        };
        UserRepo::insert(conn, &user).expect("insert user");
        user.id
    }

    fn insert_topic(conn: &Connection, name: &str) -> Uuid {
        let topic = Topic::new(name.into());
        TopicRepo::insert(conn, &topic).expect("insert topic");
        topic.id
    }

    fn insert_template(conn: &Connection, question_text: &str) -> Uuid {
        let template = Template::new(
            question_text.into(),
            "Y = 1".into(),
            "Y = 1".into(),
            None,
            "g".into(),
            2,
        );
        TemplateRepo::insert(conn, &template, &[], &[], None, &[]).expect("insert template");
        template.id
    }

    fn insert_graded_attempt(
        conn: &Connection,
        user_id: Uuid,
        topic_id: Uuid,
        template_id: Uuid,
        correct: bool,
    ) -> Uuid {
        let record = crate::db::repos::PracticeAttemptRecord {
            id: Uuid::new_v4(),
            user_id,
            template_id,
            topic_id,
            point_value: 2,
            mode: TemplateMode::Open,
            correct_answer: 1.0,
            correct_option: None,
            alternate_option: None,
            interval_lo: None,
            interval_hi: None,
            answers_data: None,
            assigned_values: HashMap::new(),
            assigned_strings: HashMap::new(),
            numeric_options: None,
            option_sig_digits: None,
            test_session_id: None,
            position: None,
            streak_run_id: None,
        };
        PracticeRepo::insert(conn, &record).expect("insert attempt");
        PracticeRepo::mark_answered(conn, &record.id, correct).expect("mark answered");
        record.id
    }

    #[test]
    fn aggregates_by_topic_template_and_user() {
        let conn = setup_conn();
        let student = insert_user(&conn, "jana");
        let topic = insert_topic(&conn, "Téma 1");
        let question = insert_template(&conn, "Otázka A");

        insert_graded_attempt(&conn, student, topic, question, true);
        insert_graded_attempt(&conn, student, topic, question, false);

        let stats = attempt_stats(&conn, None, None).expect("stats");
        assert_eq!(stats.answered, 2);
        assert_eq!(stats.correct, 1);
        assert_eq!(stats.by_topic.len(), 1);
        assert_eq!(stats.by_topic[0].label, "Téma 1");
        assert_eq!(stats.by_topic[0].answered, 2);
        assert_eq!(stats.by_topic[0].correct, 1);
        assert_eq!(stats.by_template[0].label, "Otázka A");
        assert_eq!(stats.by_user[0].label, "jana");
        assert_eq!(stats.by_user[0].answered, 2);
        assert_eq!(stats.by_user[0].correct, 1);
    }

    #[test]
    fn ungraded_attempts_are_invisible() {
        let conn = setup_conn();
        let student = insert_user(&conn, "jana");
        let topic = insert_topic(&conn, "Téma 1");
        let question = insert_template(&conn, "Otázka A");

        // Served but never answered: no `is_correct`, no aggregate impact.
        let record = crate::db::repos::PracticeAttemptRecord {
            id: Uuid::new_v4(),
            user_id: student,
            template_id: question,
            topic_id: topic,
            point_value: 2,
            mode: TemplateMode::Open,
            correct_answer: 1.0,
            correct_option: None,
            alternate_option: None,
            interval_lo: None,
            interval_hi: None,
            answers_data: None,
            assigned_values: HashMap::new(),
            assigned_strings: HashMap::new(),
            numeric_options: None,
            option_sig_digits: None,
            test_session_id: None,
            position: None,
            streak_run_id: None,
        };
        PracticeRepo::insert(&conn, &record).expect("insert pending");

        let stats = attempt_stats(&conn, None, None).expect("stats");
        assert_eq!(stats.answered, 0);
        assert!(stats.by_topic.is_empty());
        assert!(stats.by_user.is_empty());
    }

    #[test]
    fn topic_and_day_filters_narrow_the_window() {
        let conn = setup_conn();
        let student = insert_user(&conn, "jana");
        let topic_a = insert_topic(&conn, "Téma A");
        let topic_b = insert_topic(&conn, "Téma B");
        let question_a = insert_template(&conn, "Otázka A");
        let question_b = insert_template(&conn, "Otázka B");

        let old = insert_graded_attempt(&conn, student, topic_a, question_a, true);
        let fresh = insert_graded_attempt(&conn, student, topic_b, question_b, true);
        // Rewrite answered_at so one attempt is far in the past.
        conn.execute(
            "UPDATE practice_attempts SET answered_at = '2020-01-01T00:00:00+00:00' WHERE id = ?1",
            params![old],
        )
        .expect("age attempt");
        conn.execute(
            "UPDATE practice_attempts SET answered_at = ?1 WHERE id = ?2",
            params![Utc::now().to_rfc3339(), fresh],
        )
        .expect("fresh attempt");

        assert_eq!(
            attempt_stats(&conn, Some(&topic_a), None)
                .expect("stats")
                .answered,
            1
        );
        assert_eq!(
            attempt_stats(&conn, Some(&topic_b), None)
                .expect("stats")
                .answered,
            1
        );
        // A 30-day window hides the 2020 attempt but keeps the fresh one.
        let windowed = attempt_stats(&conn, None, Some(30)).expect("stats");
        assert_eq!(windowed.answered, 1);
        assert_eq!(windowed.by_topic[0].label, "Téma B");
        assert_eq!(attempt_stats(&conn, None, None).expect("stats").answered, 2);
    }
}

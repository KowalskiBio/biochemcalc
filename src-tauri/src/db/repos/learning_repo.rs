//! Server-side persistence for the student's cross-session mastery queue.
//!
//! One `learning_review_items` row holds the current Leitner box for a
//! (user, section, item); every answer is appended to
//! `learning_review_events` in the same transaction, so the scheduling state
//! and its audit trail can never drift apart. Both tables come from
//! migration v68.
//!
//! Scheduling mirrors `src/lib/learning/scheduler.ts`:
//! - wrong answer: box 0, due in 10 minutes, success streak reset;
//! - correct answer: advance one box (1, 3, 7, 16, 35 days, then stay at 35)
//!   and extend the success streak.
//! An item counts as mastered in the top box or after a full correct run.

use crate::db::DbError;
use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use uuid::Uuid;

pub const SECTION_CALCULATIONS: &str = "calculations";
pub const SECTION_BIOMOLECULES: &str = "biomolecules";

/// Box sizes in days. The nth consecutive correct answer moves the item to
/// `REVIEW_INTERVAL_DAYS[n - 1]`; beyond the last box it stays at 35 days.
pub const REVIEW_INTERVAL_DAYS: [i64; 5] = [1, 3, 7, 16, 35];
pub const MASTERED_INTERVAL_DAYS: i64 = 35;
pub const MASTERED_SUCCESS_STREAK: i64 = 5;
pub const WRONG_ANSWER_DELAY_MINUTES: i64 = 10;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LearningReviewItem {
    pub section: String,
    pub item_key: String,
    pub context: Value,
    pub due_at: String,
    pub interval_days: i64,
    pub success_streak: i64,
    pub last_correct: Option<bool>,
    pub last_answered_at: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LearningReviewSummary {
    pub section: String,
    pub due: i64,
    pub total: i64,
    pub mastered: i64,
}

pub struct LearningReviewRepo;

/// Short alias matching the file name; both names address the same repo.
pub type LearningRepo = LearningReviewRepo;

impl LearningReviewRepo {
    /// One item, scoped to its owner. `None` covers both "never answered" and
    /// "belongs to somebody else" — a caller must not learn which.
    pub fn get_owned(
        conn: &Connection,
        user_id: &Uuid,
        section: &str,
        item_key: &str,
    ) -> Result<Option<LearningReviewItem>, DbError> {
        validate_section(section)?;
        let item = conn
            .query_row(
                "SELECT section, item_key, context_json, due_at, interval_days,
                        success_streak, last_correct, last_answered_at, updated_at
                 FROM learning_review_items
                 WHERE user_id = ?1 AND section = ?2 AND item_key = ?3",
                params![user_id, section, item_key],
                map_item,
            )
            .optional()?;
        Ok(item)
    }

    /// The user's queue, optionally narrowed to one section and/or the items
    /// due at `now`. Ordered like the frontend scheduler: earliest due first,
    /// then section and item key.
    pub fn list_for_user(
        conn: &Connection,
        user_id: &Uuid,
        section: Option<&str>,
        due_only: bool,
        now: &str,
    ) -> Result<Vec<LearningReviewItem>, DbError> {
        if let Some(section) = section {
            validate_section(section)?;
        }
        validate_now(now)?;

        let sql = "SELECT section, item_key, context_json, due_at, interval_days,
                          success_streak, last_correct, last_answered_at, updated_at
                   FROM learning_review_items
                   WHERE user_id = ?1
                     AND (?2 IS NULL OR section = ?2)
                     AND (?3 = 0 OR julianday(due_at) <= julianday(?4))
                   ORDER BY julianday(due_at) ASC, section ASC, item_key ASC";
        let mut stmt = conn.prepare(sql)?;
        let items = stmt
            .query_map(params![user_id, section, due_only as i64, now], map_item)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(items)
    }

    /// Due/total/mastered counts for every section the user has items in.
    /// Sections are ordered calculations first, then biomolecules.
    pub fn summary_for_user(
        conn: &Connection,
        user_id: &Uuid,
        now: &str,
    ) -> Result<Vec<LearningReviewSummary>, DbError> {
        validate_now(now)?;
        let mut stmt = conn.prepare(
            "SELECT section,
                    COALESCE(SUM(CASE WHEN julianday(due_at) <= julianday(?2)
                                      THEN 1 ELSE 0 END), 0),
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN interval_days >= ?3
                                        OR success_streak >= ?4
                                      THEN 1 ELSE 0 END), 0)
             FROM learning_review_items
             WHERE user_id = ?1
             GROUP BY section
             ORDER BY CASE section
                          WHEN 'calculations' THEN 0
                          WHEN 'biomolecules' THEN 1
                          ELSE 2
                      END",
        )?;
        let rows = stmt
            .query_map(
                params![
                    user_id,
                    now,
                    MASTERED_INTERVAL_DAYS,
                    MASTERED_SUCCESS_STREAK
                ],
                |row| {
                    Ok(LearningReviewSummary {
                        section: row.get(0)?,
                        due: row.get(1)?,
                        total: row.get(2)?,
                        mastered: row.get(3)?,
                    })
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Apply one answer to the current box, upsert the item and append the
    /// event atomically. `context` must be a JSON object; it is stored
    /// verbatim and returned on subsequent reads.
    pub fn record_answer(
        conn: &Connection,
        user_id: &Uuid,
        section: &str,
        item_key: &str,
        context: &Value,
        correct: bool,
        now: &str,
    ) -> Result<LearningReviewItem, DbError> {
        validate_section(section)?;
        if !context.is_object() {
            return Err(DbError::Validation(
                "Kontext opakování musí být JSON objekt".into(),
            ));
        }
        let now_dt = parse_now(now)?;
        let context_json = serde_json::to_string(context)?;

        // `&Connection` is what the command layer has; an unchecked
        // transaction borrows it and rolls back on drop if anything fails.
        let tx = conn.unchecked_transaction()?;

        let previous_streak: i64 = tx
            .query_row(
                "SELECT success_streak FROM learning_review_items
                 WHERE user_id = ?1 AND section = ?2 AND item_key = ?3",
                params![user_id, section, item_key],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0)
            .max(0);

        let (interval_days, success_streak, due_at) = if correct {
            let success_streak = previous_streak + 1;
            let interval_days = interval_days_for_streak(success_streak);
            let due_at = (now_dt + Duration::days(interval_days)).to_rfc3339();
            (interval_days, success_streak, due_at)
        } else {
            let due_at = (now_dt + Duration::minutes(WRONG_ANSWER_DELAY_MINUTES)).to_rfc3339();
            (0, 0, due_at)
        };

        tx.execute(
            "INSERT INTO learning_review_items (
                 user_id, section, item_key, context_json, due_at,
                 interval_days, success_streak, last_correct,
                 last_answered_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
             ON CONFLICT(user_id, section, item_key) DO UPDATE SET
                 context_json = excluded.context_json,
                 due_at = excluded.due_at,
                 interval_days = excluded.interval_days,
                 success_streak = excluded.success_streak,
                 last_correct = excluded.last_correct,
                 last_answered_at = excluded.last_answered_at,
                 updated_at = excluded.updated_at",
            params![
                user_id,
                section,
                item_key,
                context_json,
                due_at,
                interval_days,
                success_streak,
                correct as i64,
                now,
            ],
        )?;

        tx.execute(
            "INSERT INTO learning_review_events (
                 id, user_id, section, item_key, correct, answered_at, context_json
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                Uuid::new_v4().to_string(),
                user_id,
                section,
                item_key,
                correct as i64,
                now,
                context_json,
            ],
        )?;

        tx.commit()?;

        Ok(LearningReviewItem {
            section: section.to_string(),
            item_key: item_key.to_string(),
            context: context.clone(),
            due_at,
            interval_days,
            success_streak,
            last_correct: Some(correct),
            last_answered_at: Some(now.to_string()),
            updated_at: now.to_string(),
        })
    }
}

/// Convenience wrappers for callers that prefer free functions over the
/// repo type. They are exactly the same operations.
#[allow(dead_code)]
pub fn get_owned(
    conn: &Connection,
    user_id: &Uuid,
    section: &str,
    item_key: &str,
) -> Result<Option<LearningReviewItem>, DbError> {
    LearningReviewRepo::get_owned(conn, user_id, section, item_key)
}

#[allow(dead_code)]
pub fn list_for_user(
    conn: &Connection,
    user_id: &Uuid,
    section: Option<&str>,
    due_only: bool,
    now: &str,
) -> Result<Vec<LearningReviewItem>, DbError> {
    LearningReviewRepo::list_for_user(conn, user_id, section, due_only, now)
}

#[allow(dead_code)]
pub fn summary_for_user(
    conn: &Connection,
    user_id: &Uuid,
    now: &str,
) -> Result<Vec<LearningReviewSummary>, DbError> {
    LearningReviewRepo::summary_for_user(conn, user_id, now)
}

#[allow(dead_code)]
#[allow(clippy::too_many_arguments)]
pub fn record_answer(
    conn: &Connection,
    user_id: &Uuid,
    section: &str,
    item_key: &str,
    context: &Value,
    correct: bool,
    now: &str,
) -> Result<LearningReviewItem, DbError> {
    LearningReviewRepo::record_answer(conn, user_id, section, item_key, context, correct, now)
}

/// The box size after `success_streak` consecutive correct answers.
pub fn interval_days_for_streak(success_streak: i64) -> i64 {
    if success_streak <= 0 {
        return 0;
    }
    let index = (success_streak.min(REVIEW_INTERVAL_DAYS.len() as i64) as usize) - 1;
    REVIEW_INTERVAL_DAYS[index]
}

pub fn validate_section(section: &str) -> Result<(), DbError> {
    if section == SECTION_CALCULATIONS || section == SECTION_BIOMOLECULES {
        Ok(())
    } else {
        Err(DbError::Validation(format!("Neplatná sekce: {section}")))
    }
}

fn validate_now(now: &str) -> Result<(), DbError> {
    parse_now(now).map(|_| ())
}

fn parse_now(now: &str) -> Result<DateTime<Utc>, DbError> {
    DateTime::parse_from_rfc3339(now)
        .map(|parsed| parsed.with_timezone(&Utc))
        .map_err(|_| DbError::Validation(format!("Neplatný čas: {now}")))
}

fn map_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<LearningReviewItem> {
    let context_json: String = row.get(2)?;
    let last_correct: Option<i64> = row.get(6)?;
    Ok(LearningReviewItem {
        section: row.get(0)?,
        item_key: row.get(1)?,
        context: serde_json::from_str(&context_json).unwrap_or_else(|_| json!({})),
        due_at: row.get(3)?,
        interval_days: row.get(4)?,
        success_streak: row.get(5)?,
        last_correct: last_correct.map(|value| value != 0),
        last_answered_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::repos::user_repo::{UserRecord, UserRepo};
    use crate::models::{Role, SectionAccess};

    const NOW: &str = "2026-01-08T12:00:00Z";

    fn setup_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory db");
        crate::db::schema::run_migrations(&conn).expect("migrations");
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .expect("fk on");
        conn
    }

    fn insert_student(conn: &Connection, username: &str) -> Uuid {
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

    fn parse(value: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(value)
            .expect("rfc3339")
            .with_timezone(&Utc)
    }

    #[test]
    fn correct_answers_walk_the_leitner_boxes_and_wrong_answers_reset() {
        let conn = setup_conn();
        let user = insert_student(&conn, "scheduler");
        let context = json!({"template": "molar-mass"});

        let mut item = LearningReviewRepo::record_answer(
            &conn,
            &user,
            "calculations",
            "m1",
            &context,
            true,
            NOW,
        )
        .expect("first correct");
        assert_eq!(item.interval_days, 1);
        assert_eq!(item.success_streak, 1);
        assert_eq!(item.last_correct, Some(true));
        assert_eq!(item.last_answered_at.as_deref(), Some(NOW));
        assert_eq!(item.context, context);
        assert_eq!(
            parse(&item.due_at) - parse(NOW),
            Duration::days(1),
            "first correct answer is due in one day"
        );

        for expected in [3, 7, 16, 35, 35] {
            item = LearningReviewRepo::record_answer(
                &conn,
                &user,
                "calculations",
                "m1",
                &context,
                true,
                NOW,
            )
            .expect("next correct");
            assert_eq!(item.interval_days, expected);
            assert_eq!(parse(&item.due_at) - parse(NOW), Duration::days(expected));
        }
        assert_eq!(
            item.success_streak, 6,
            "streak keeps growing past the last box"
        );

        item = LearningReviewRepo::record_answer(
            &conn,
            &user,
            "calculations",
            "m1",
            &context,
            false,
            NOW,
        )
        .expect("wrong");
        assert_eq!(item.interval_days, 0);
        assert_eq!(item.success_streak, 0);
        assert_eq!(item.last_correct, Some(false));
        assert_eq!(
            parse(&item.due_at) - parse(NOW),
            Duration::minutes(WRONG_ANSWER_DELAY_MINUTES)
        );

        // Every answer, including the wrong one, is in the audit log.
        let events: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM learning_review_events WHERE user_id = ?1",
                params![user],
                |row| row.get(0),
            )
            .expect("event count");
        assert_eq!(events, 7);
    }

    #[test]
    fn list_filters_by_section_and_due_time_and_gets_are_owner_scoped() {
        let conn = setup_conn();
        let alice = insert_student(&conn, "alice");
        let bob = insert_student(&conn, "bob");
        let context = json!({"label": "alpha"});

        // Due at noon: wrong answer given at 11:00 comes back at 11:10.
        let wrong = LearningReviewRepo::record_answer(
            &conn,
            &alice,
            "calculations",
            "due-item",
            &context,
            false,
            "2026-01-08T11:00:00Z",
        )
        .expect("wrong");
        assert!(parse(&wrong.due_at) <= parse(NOW));

        // A correct answer at 11:00 is not due until tomorrow.
        LearningReviewRepo::record_answer(
            &conn,
            &alice,
            "calculations",
            "future-item",
            &context,
            true,
            "2026-01-08T11:00:00Z",
        )
        .expect("correct");
        LearningReviewRepo::record_answer(
            &conn,
            &alice,
            "biomolecules",
            "bio-item",
            &json!({"slug": "glucose"}),
            false,
            "2026-01-08T11:00:00Z",
        )
        .expect("bio");

        let due =
            LearningReviewRepo::list_for_user(&conn, &alice, None, true, NOW).expect("due list");
        assert_eq!(
            due.iter()
                .map(|item| item.item_key.as_str())
                .collect::<Vec<_>>(),
            vec!["bio-item", "due-item"],
            "equal due times fall back to section then item key"
        );

        let bio_only =
            LearningReviewRepo::list_for_user(&conn, &alice, Some("biomolecules"), false, NOW)
                .expect("bio list");
        assert_eq!(bio_only.len(), 1);
        assert_eq!(bio_only[0].item_key, "bio-item");

        // Bob sees none of Alice's rows, even by guessing the item key.
        assert!(
            LearningReviewRepo::get_owned(&conn, &bob, "calculations", "due-item")
                .expect("bob get")
                .is_none()
        );
        assert!(
            LearningReviewRepo::list_for_user(&conn, &bob, None, false, NOW)
                .expect("bob list")
                .is_empty()
        );
        assert!(LearningReviewRepo::summary_for_user(&conn, &bob, NOW)
            .expect("bob summary")
            .is_empty());

        // The same section/key for another user is an independent row.
        let bob_item = LearningReviewRepo::record_answer(
            &conn,
            &bob,
            "calculations",
            "due-item",
            &json!({"label": "bob"}),
            true,
            NOW,
        )
        .expect("bob record");
        assert_eq!(bob_item.success_streak, 1);
        let alice_item = LearningReviewRepo::get_owned(&conn, &alice, "calculations", "due-item")
            .expect("alice get")
            .expect("alice item");
        assert_eq!(alice_item.context, context, "alice's context is untouched");
    }

    #[test]
    fn summary_counts_due_total_and_mastered_per_section() {
        let conn = setup_conn();
        let user = insert_student(&conn, "summary");
        let context = json!({});

        // Five consecutive correct answers reach the 35-day box.
        for _ in 0..5 {
            LearningReviewRepo::record_answer(
                &conn,
                &user,
                "calculations",
                "mastered-item",
                &context,
                true,
                NOW,
            )
            .expect("correct");
        }
        // A wrong answer is due ten minutes later.
        LearningReviewRepo::record_answer(
            &conn,
            &user,
            "calculations",
            "due-item",
            &context,
            false,
            NOW,
        )
        .expect("wrong");
        LearningReviewRepo::record_answer(
            &conn,
            &user,
            "biomolecules",
            "bio-item",
            &context,
            true,
            NOW,
        )
        .expect("bio");

        let at_ten_past = "2026-01-08T12:10:00Z";
        let summary =
            LearningReviewRepo::summary_for_user(&conn, &user, at_ten_past).expect("summary");
        assert_eq!(summary.len(), 2);
        let calculations = summary
            .iter()
            .find(|row| row.section == "calculations")
            .expect("calculations summary");
        assert_eq!(calculations.total, 2);
        assert_eq!(calculations.due, 1, "the wrong answer is due at +10m");
        assert_eq!(calculations.mastered, 1);
        let biomolecules = summary
            .iter()
            .find(|row| row.section == "biomolecules")
            .expect("biomolecules summary");
        assert_eq!(biomolecules.total, 1);
        assert_eq!(biomolecules.due, 0);
        assert_eq!(biomolecules.mastered, 0);
    }

    #[test]
    fn invalid_sections_and_contexts_are_rejected_without_writing() {
        let conn = setup_conn();
        let user = insert_student(&conn, "validation");

        let bad_section =
            LearningReviewRepo::record_answer(&conn, &user, "other", "item", &json!({}), true, NOW);
        assert!(matches!(bad_section, Err(DbError::Validation(_))));
        assert!(matches!(
            LearningReviewRepo::get_owned(&conn, &user, "other", "item"),
            Err(DbError::Validation(_))
        ));
        assert!(matches!(
            LearningReviewRepo::list_for_user(&conn, &user, Some("other"), false, NOW),
            Err(DbError::Validation(_))
        ));

        let bad_context = LearningReviewRepo::record_answer(
            &conn,
            &user,
            "calculations",
            "item",
            &json!([1, 2, 3]),
            true,
            NOW,
        );
        assert!(matches!(bad_context, Err(DbError::Validation(_))));

        let items: i64 = conn
            .query_row("SELECT COUNT(*) FROM learning_review_items", [], |row| {
                row.get(0)
            })
            .expect("item count");
        let events: i64 = conn
            .query_row("SELECT COUNT(*) FROM learning_review_events", [], |row| {
                row.get(0)
            })
            .expect("event count");
        assert_eq!(items, 0);
        assert_eq!(events, 0);
    }
}

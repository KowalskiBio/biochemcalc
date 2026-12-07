//! Teacher-facing aggregates over the section's free-practice records.
//!
//! These rows are deliberately separate from the server-seeded test
//! statistics: Biomolekuly quizzes and Peptidovka runs are graded in the
//! browser, so their stored totals are client-reported aggregates. They are
//! useful for an activity overview, but cannot be regraded after the fact.

use rusqlite::{params, Connection, Row};
use uuid::Uuid;

use crate::db::DbError;

#[derive(Debug, Clone)]
pub struct ActivityUserRow {
    pub user_id: Uuid,
    pub username: String,
    pub sessions: i64,
    pub answered: i64,
    pub correct: i64,
}

#[derive(Debug, Clone)]
pub struct ActivityGroupRow {
    pub key: String,
    pub sessions: i64,
    pub answered: i64,
    pub correct: i64,
}

#[derive(Debug, Clone)]
pub struct PeptidovkaUserRow {
    pub user_id: Uuid,
    pub username: String,
    pub sessions: i64,
    pub solved: i64,
    pub total_seconds: f64,
}

#[derive(Debug, Clone)]
pub struct PeptidovkaGroupRow {
    pub key: String,
    pub sessions: i64,
    pub solved: i64,
    pub total_seconds: f64,
}

#[derive(Debug, Clone)]
pub struct BiomoleculeActivityStats {
    pub by_user: Vec<ActivityUserRow>,
    pub by_scope: Vec<ActivityGroupRow>,
    pub by_mode: Vec<ActivityGroupRow>,
}

#[derive(Debug, Clone)]
pub struct PeptidovkaActivityStats {
    pub by_user: Vec<PeptidovkaUserRow>,
    pub by_mode: Vec<PeptidovkaGroupRow>,
}

#[derive(Debug, Clone)]
pub struct PracticeActivityStats {
    pub biomolecules: BiomoleculeActivityStats,
    pub peptidovka: PeptidovkaActivityStats,
}

fn map_user(row: &Row<'_>) -> rusqlite::Result<ActivityUserRow> {
    Ok(ActivityUserRow {
        user_id: row.get(0)?,
        username: row.get(1)?,
        sessions: row.get(2)?,
        answered: row.get(3)?,
        correct: row.get(4)?,
    })
}

fn map_group(row: &Row<'_>) -> rusqlite::Result<ActivityGroupRow> {
    Ok(ActivityGroupRow {
        key: row.get(0)?,
        sessions: row.get(1)?,
        answered: row.get(2)?,
        correct: row.get(3)?,
    })
}

fn map_peptidovka_user(row: &Row<'_>) -> rusqlite::Result<PeptidovkaUserRow> {
    Ok(PeptidovkaUserRow {
        user_id: row.get(0)?,
        username: row.get(1)?,
        sessions: row.get(2)?,
        solved: row.get(3)?,
        total_seconds: row.get(4)?,
    })
}

fn map_peptidovka_group(row: &Row<'_>) -> rusqlite::Result<PeptidovkaGroupRow> {
    Ok(PeptidovkaGroupRow {
        key: row.get(0)?,
        sessions: row.get(1)?,
        solved: row.get(2)?,
        total_seconds: row.get(3)?,
    })
}

/// `julianday` normalizes RFC3339 offsets before comparing, so rows written
/// with equivalent timestamps do not depend on their textual representation.
fn date_filter(since: Option<&str>) -> &'static str {
    if since.is_some() {
        "WHERE julianday(r.finished_at) >= julianday(?1)"
    } else {
        ""
    }
}

fn user_rows(
    conn: &Connection,
    table: &str,
    answered_expr: &str,
    correct_expr: &str,
    since: Option<&str>,
) -> Result<Vec<ActivityUserRow>, DbError> {
    let filter = date_filter(since);
    let sql = format!(
        "SELECT r.user_id, u.username,
                COUNT(*) AS sessions,
                COALESCE(SUM({answered_expr}), 0) AS answered,
                COALESCE(SUM({correct_expr}), 0) AS correct
         FROM {table} r
         JOIN users u ON u.id = r.user_id
         {filter}
         GROUP BY r.user_id, u.username"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = if let Some(since) = since {
        stmt.query_map(params![since], map_user)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        stmt.query_map([], map_user)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    Ok(rows)
}

fn group_rows(
    conn: &Connection,
    table: &str,
    group_expr: &str,
    answered_expr: &str,
    correct_expr: &str,
    since: Option<&str>,
) -> Result<Vec<ActivityGroupRow>, DbError> {
    let filter = date_filter(since);
    let sql = format!(
        "SELECT {group_expr} AS group_key,
                COUNT(*) AS sessions,
                COALESCE(SUM({answered_expr}), 0) AS answered,
                COALESCE(SUM({correct_expr}), 0) AS correct
         FROM {table} r
         {filter}
         GROUP BY {group_expr}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = if let Some(since) = since {
        stmt.query_map(params![since], map_group)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        stmt.query_map([], map_group)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    Ok(rows)
}

/// Biomolekuly categories and topics have independent slug namespaces and may
/// intentionally share a slug (`aminokyseliny`, `sacharidy`). New rows carry
/// `scope_kind`; historical rows never guess whether their slug meant the
/// category or the topic. They stay in a separate `legacy:` bucket, so a new
/// category run cannot merge with an old ambiguous row. A legacy slug that no
/// longer resolves to either namespace is reported as `unknown:`.
fn biomolecule_scope_rows(
    conn: &Connection,
    since: Option<&str>,
) -> Result<Vec<ActivityGroupRow>, DbError> {
    let filter = date_filter(since);
    let sql = format!(
        "SELECT CASE
                    WHEN r.scope_kind = 'category' THEN 'category:' || r.category_id
                    WHEN r.scope_kind = 'topic' THEN 'topic:' || r.category_id
                    WHEN r.scope_kind = 'all' THEN 'all:' || r.category_id
                    WHEN r.scope_kind IS NULL AND r.category_id = '*' THEN 'all:*'
                    WHEN r.scope_kind IS NULL
                         AND (c.slug IS NOT NULL OR t.slug IS NOT NULL)
                        THEN 'legacy:' || r.category_id
                    ELSE 'unknown:' || r.category_id
                END AS group_key,
                COUNT(*) AS sessions,
                COALESCE(SUM(r.total_count), 0) AS answered,
                COALESCE(SUM(r.correct_count), 0) AS correct
         FROM biomolecule_quiz_results r
         LEFT JOIN biomolecule_categories c ON c.slug = r.category_id
         LEFT JOIN biomolecule_topics t ON t.slug = r.category_id
         {filter}
         GROUP BY group_key"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = if let Some(since) = since {
        stmt.query_map(params![since], map_group)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        stmt.query_map([], map_group)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    Ok(rows)
}

/// Peptidovka stores only how many rounds were solved, not how many attempts
/// the run took. A run can end on a failed/expired round, but can also finish
/// by exhausting its pool, so the number of failed attempts is unknowable.
fn peptidovka_user_rows(
    conn: &Connection,
    since: Option<&str>,
) -> Result<Vec<PeptidovkaUserRow>, DbError> {
    let filter = date_filter(since);
    let sql = format!(
        "SELECT r.user_id, u.username,
                COUNT(*) AS sessions,
                COALESCE(SUM(r.correct_count), 0) AS solved,
                COALESCE(SUM(r.total_seconds), 0.0) AS total_seconds
         FROM peptidovka_runs r
         JOIN users u ON u.id = r.user_id
         {filter}
         GROUP BY r.user_id, u.username"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = if let Some(since) = since {
        stmt.query_map(params![since], map_peptidovka_user)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        stmt.query_map([], map_peptidovka_user)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    Ok(rows)
}

fn peptidovka_group_rows(
    conn: &Connection,
    since: Option<&str>,
) -> Result<Vec<PeptidovkaGroupRow>, DbError> {
    let filter = date_filter(since);
    let sql = format!(
        "SELECT r.mode AS group_key,
                COUNT(*) AS sessions,
                COALESCE(SUM(r.correct_count), 0) AS solved,
                COALESCE(SUM(r.total_seconds), 0.0) AS total_seconds
         FROM peptidovka_runs r
         {filter}
         GROUP BY r.mode"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = if let Some(since) = since {
        stmt.query_map(params![since], map_peptidovka_group)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        stmt.query_map([], map_peptidovka_group)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    Ok(rows)
}

/// Aggregate both free-practice sources. `since` is an RFC3339 UTC cutoff;
/// `None` means all recorded history.
pub fn practice_activity_stats(
    conn: &Connection,
    since: Option<&str>,
) -> Result<PracticeActivityStats, DbError> {
    let biomolecules = BiomoleculeActivityStats {
        by_user: user_rows(
            conn,
            "biomolecule_quiz_results",
            "r.total_count",
            "r.correct_count",
            since,
        )?,
        by_scope: biomolecule_scope_rows(conn, since)?,
        by_mode: group_rows(
            conn,
            "biomolecule_quiz_results",
            "r.mode",
            "r.total_count",
            "r.correct_count",
            since,
        )?,
    };
    let peptidovka = PeptidovkaActivityStats {
        by_user: peptidovka_user_rows(conn, since)?,
        by_mode: peptidovka_group_rows(conn, since)?,
    };
    Ok(PracticeActivityStats {
        biomolecules,
        peptidovka,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::repos::{BiomoleculeQuizRepo, PeptidovkaRepo, UserRecord, UserRepo};
    use crate::models::{Role, SectionAccess};
    use chrono::Utc;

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
            sections: SectionAccess::Biomolecules,
            preferred_section: None,
            invite_code: None,
        };
        UserRepo::insert(conn, &user).expect("insert user");
        user.id
    }

    #[test]
    fn aggregates_browser_reported_practice_and_filters_by_finished_at() {
        let conn = setup_conn();
        let anna = insert_user(&conn, "anna");
        let old = insert_user(&conn, "old");

        BiomoleculeQuizRepo::insert(&conn, &anna, "aminokyseliny", 8, 10, "easy").expect("quiz");
        BiomoleculeQuizRepo::insert(&conn, &anna, "dusikate-baze", 4, 5, "hard").expect("quiz");
        BiomoleculeQuizRepo::insert(&conn, &old, "aminokyseliny", 3, 4, "easy").expect("old quiz");
        conn.execute(
            "UPDATE biomolecule_quiz_results SET finished_at = ?1 WHERE user_id = ?2",
            params!["2026-06-01T10:00:00+00:00", anna],
        )
        .expect("date fresh");
        conn.execute(
            "UPDATE biomolecule_quiz_results SET finished_at = ?1 WHERE user_id = ?2",
            params!["2020-01-01T10:00:00+00:00", old],
        )
        .expect("date old");

        let all = practice_activity_stats(&conn, None).expect("all stats");
        assert_eq!(all.biomolecules.by_user.len(), 2);
        let anna_all = all
            .biomolecules
            .by_user
            .iter()
            .find(|row| row.user_id == anna)
            .expect("anna");
        assert_eq!(anna_all.sessions, 2);
        assert_eq!(anna_all.answered, 15);
        assert_eq!(anna_all.correct, 12);

        let window = practice_activity_stats(&conn, Some("2026-01-01T00:00:00+00:00"))
            .expect("windowed stats");
        assert_eq!(window.biomolecules.by_user.len(), 1);
        assert_eq!(window.biomolecules.by_user[0].username, "anna");
        assert_eq!(window.biomolecules.by_scope.len(), 2);
        assert_eq!(window.biomolecules.by_mode.len(), 2);
    }

    #[test]
    fn scope_stats_keep_category_and_topic_slugs_apart() {
        let conn = setup_conn();
        let student = insert_user(&conn, "collision");

        // `aminokyseliny` is both a built-in category and a built-in topic.
        BiomoleculeQuizRepo::insert_with_scope(
            &conn,
            &student,
            "aminokyseliny",
            Some("category"),
            8,
            10,
            "easy",
        )
        .expect("category quiz");
        BiomoleculeQuizRepo::insert_with_scope(
            &conn,
            &student,
            "aminokyseliny",
            Some("topic"),
            4,
            5,
            "hard",
        )
        .expect("topic quiz");
        BiomoleculeQuizRepo::insert_with_scope(&conn, &student, "*", Some("all"), 1, 2, "easy")
            .expect("all-ungrouped quiz");
        // Rows written before v70 have no scope kind. Even when their slug
        // matches a category today, they stay in the ambiguous legacy bucket.
        BiomoleculeQuizRepo::insert(&conn, &student, "aminokyseliny", 3, 4, "easy")
            .expect("legacy quiz");
        BiomoleculeQuizRepo::insert(&conn, &student, "odstraneny-slug", 1, 1, "hard")
            .expect("unknown legacy quiz");

        let stats = practice_activity_stats(&conn, None).expect("stats");
        assert_eq!(stats.biomolecules.by_scope.len(), 5);
        let category = stats
            .biomolecules
            .by_scope
            .iter()
            .find(|row| row.key == "category:aminokyseliny")
            .expect("category scope");
        assert_eq!(
            (category.sessions, category.answered, category.correct),
            (1, 10, 8)
        );
        let topic = stats
            .biomolecules
            .by_scope
            .iter()
            .find(|row| row.key == "topic:aminokyseliny")
            .expect("topic scope");
        assert_eq!((topic.sessions, topic.answered, topic.correct), (1, 5, 4));
        assert!(stats
            .biomolecules
            .by_scope
            .iter()
            .any(|row| row.key == "all:*"));
        let legacy = stats
            .biomolecules
            .by_scope
            .iter()
            .find(|row| row.key == "legacy:aminokyseliny")
            .expect("legacy scope stays ambiguous");
        assert_eq!(
            (legacy.sessions, legacy.answered, legacy.correct),
            (1, 4, 3)
        );
        assert!(stats
            .biomolecules
            .by_scope
            .iter()
            .any(|row| row.key == "unknown:odstraneny-slug"));
    }

    #[test]
    fn peptidovka_reports_solved_rounds_without_guessing_failed_attempts() {
        let conn = setup_conn();
        let student = insert_user(&conn, "peptak");
        PeptidovkaRepo::insert_run(&conn, &student, "ucen", 7, 12.5).expect("run");
        PeptidovkaRepo::insert_run(&conn, &student, "mistr", 0, 4.0).expect("run");

        let stats = practice_activity_stats(&conn, None).expect("stats");
        assert_eq!(stats.peptidovka.by_user.len(), 1);
        let row = &stats.peptidovka.by_user[0];
        assert_eq!(row.sessions, 2);
        assert_eq!(row.solved, 7);
        assert_eq!(row.total_seconds, 16.5);
        assert_eq!(stats.peptidovka.by_mode.len(), 2);
    }

    #[test]
    fn empty_sources_return_empty_groupings() {
        let conn = setup_conn();
        let stats = practice_activity_stats(&conn, None).expect("stats");
        assert!(stats.biomolecules.by_user.is_empty());
        assert!(stats.biomolecules.by_scope.is_empty());
        assert!(stats.peptidovka.by_user.is_empty());
        assert!(stats.peptidovka.by_mode.is_empty());
    }
}

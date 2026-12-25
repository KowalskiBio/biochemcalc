//! Storage for teacher-created Peptidovka tests and their per-student
//! attempts (migration v64). The command layer owns validation and the
//! response shapes; this repo is deliberately just the SQL. This mirrors
//! `biomolecule_test_repo` exactly — Peptidovka's pool is amino-acid slugs.

use crate::db::DbError;
use rusqlite::{params, Connection, Row};
use uuid::Uuid;

const TEST_COLUMNS: &str = "id, title, created_by, created_at, updated_at,
     pool_slugs, peptide_count, peptide_min_length, peptide_max_length, question_set,
     monochrome, available_from, available_to, seed, assigned_codes, backbone_bend,
     pool_weights, seconds_per_aa, audience";

const ATTEMPT_COLUMNS: &str = "id, test_id, user_id, seed, started_at,
     submitted_at, total_count, correct_count, detail_json";

/// One `peptidovka_tests` row, its JSON pool still as stored text.
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct PeptidovkaTestRecord {
    pub id: Uuid,
    pub title: String,
    pub created_by: Uuid,
    pub created_at: String,
    pub updated_at: String,
    pub pool_slugs: String,
    pub peptide_count: i64,
    pub peptide_min_length: i64,
    pub peptide_max_length: i64,
    pub question_set: String,
    pub monochrome: bool,
    pub available_from: String,
    pub available_to: String,
    pub seed: i64,
    /// JSON array of student invite codes; `[]` means ALL students.
    pub assigned_codes: String,
    /// Teacher-selected backbone bend in `0..=1`; layout metadata only.
    pub backbone_bend: f64,
    /// JSON object of active amino-acid slug → weight. `'{}'` is a legacy
    /// uniform pool: the command layer treats every pool slug as weight 1.
    pub pool_weights: String,
    /// Seconds per amino acid; 0 means no personal time limit (the
    /// availability window still applies), otherwise 3..=120.
    pub seconds_per_aa: i64,
    /// Student audience: `all`, `codes`, or teacher-only `print`.
    pub audience: String,
}

/// The fully-validated fields of a new test (JSON pool already normalized).
pub struct NewPeptidovkaTest {
    pub title: String,
    pub created_by: Uuid,
    pub pool_slugs: String,
    pub peptide_count: i64,
    pub peptide_min_length: i64,
    pub peptide_max_length: i64,
    pub question_set: String,
    pub monochrome: bool,
    pub available_from: String,
    pub available_to: String,
    pub seed: i64,
    /// JSON array of student invite codes; `[]` means ALL students.
    pub assigned_codes: String,
    /// Teacher-selected backbone bend in `0..=1`; layout metadata only.
    pub backbone_bend: f64,
    /// JSON object of active amino-acid slug → weight; never contains zero
    /// entries, and `'{}'` is only produced for legacy rows.
    pub pool_weights: String,
    /// Seconds per amino acid; 0 means no personal time limit, otherwise
    /// 3..=120. Already validated by the command layer.
    pub seconds_per_aa: i64,
    /// `all`, `codes`, or `print`; already validated by the command layer.
    pub audience: String,
}

/// One `peptidovka_test_attempts` row.
#[derive(Debug, Clone)]
pub struct PeptidovkaTestAttemptRecord {
    pub id: Uuid,
    pub test_id: Uuid,
    pub user_id: Uuid,
    pub seed: i64,
    pub started_at: String,
    pub submitted_at: Option<String>,
    pub total_count: Option<i64>,
    pub correct_count: Option<i64>,
    pub detail_json: Option<String>,
}

/// An attempt summary joined with the student's username for the teacher view.
#[derive(Debug, Clone)]
pub struct PeptidovkaTestAttemptSummaryRow {
    pub attempt: PeptidovkaTestAttemptRecord,
    pub username: String,
}

/// A student eligible to sit tests (Biomolekuly section access — Peptidovka
/// lives in the same section).
#[derive(Debug, Clone)]
pub struct PeptidovkaTestRosterRow {
    pub user_id: Uuid,
    pub username: String,
}

/// One student invite code plus how many accounts registered with it, for the
/// teacher's audience picker.
#[derive(Debug, Clone)]
pub struct PeptidovkaTestCodeRow {
    pub code: String,
    pub student_count: i64,
}

pub struct PeptidovkaTestRepo;

impl PeptidovkaTestRepo {
    pub fn insert(conn: &Connection, test: &NewPeptidovkaTest) -> Result<Uuid, DbError> {
        let id = Uuid::new_v4();
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO peptidovka_tests
                 (id, title, created_by, created_at, updated_at, pool_slugs,
                  peptide_count, peptide_min_length, peptide_max_length, question_set,
                  monochrome, available_from, available_to, seed, assigned_codes,
                  backbone_bend, pool_weights, seconds_per_aa, audience)
             VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                id,
                test.title,
                test.created_by,
                now,
                test.pool_slugs,
                test.peptide_count,
                test.peptide_min_length,
                test.peptide_max_length,
                test.question_set,
                test.monochrome,
                test.available_from,
                test.available_to,
                test.seed,
                test.assigned_codes,
                test.backbone_bend,
                test.pool_weights,
                test.seconds_per_aa,
                test.audience,
            ],
        )?;
        Ok(id)
    }

    pub fn find(
        conn: &Connection,
        test_id: &Uuid,
    ) -> Result<Option<PeptidovkaTestRecord>, DbError> {
        let mut stmt = conn.prepare(&format!(
            "SELECT {TEST_COLUMNS} FROM peptidovka_tests WHERE id = ?1"
        ))?;
        let mut rows = stmt.query(params![test_id])?;
        match rows.next()? {
            Some(row) => Ok(Some(map_test(row)?)),
            None => Ok(None),
        }
    }

    /// Newest first, all teachers' tests alike (the house convention).
    pub fn list(conn: &Connection) -> Result<Vec<PeptidovkaTestRecord>, DbError> {
        let mut stmt = conn.prepare(&format!(
            "SELECT {TEST_COLUMNS} FROM peptidovka_tests
             ORDER BY created_at DESC, id DESC"
        ))?;
        let rows = stmt.query_map([], map_test)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn delete(conn: &Connection, test_id: &Uuid) -> Result<usize, DbError> {
        Ok(conn.execute(
            "DELETE FROM peptidovka_tests WHERE id = ?1",
            params![test_id],
        )?)
    }

    pub fn attempt_count(conn: &Connection, test_id: &Uuid) -> Result<i64, DbError> {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM peptidovka_test_attempts WHERE test_id = ?1",
            params![test_id],
            |row| row.get(0),
        )?)
    }

    pub fn attempt_summaries(
        conn: &Connection,
        test_id: &Uuid,
    ) -> Result<Vec<PeptidovkaTestAttemptSummaryRow>, DbError> {
        let mut stmt = conn.prepare(
            "SELECT a.id, a.test_id, a.user_id, a.seed, a.started_at, a.submitted_at,
                    a.total_count, a.correct_count, a.detail_json, u.username
             FROM peptidovka_test_attempts a
             JOIN users u ON u.id = a.user_id
             WHERE a.test_id = ?1
             ORDER BY a.started_at ASC, u.username COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map(params![test_id], |row| {
            Ok(PeptidovkaTestAttemptSummaryRow {
                attempt: map_attempt(row)?,
                username: row.get(9)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Students whose section access includes Biomolekuly, narrowed to the
    /// test's audience. An empty `assigned_codes` means ALL eligible students;
    /// otherwise only accounts whose `users.invite_code` is in the audience.
    pub fn eligible_roster(
        conn: &Connection,
        assigned_codes: &[String],
    ) -> Result<Vec<PeptidovkaTestRosterRow>, DbError> {
        if assigned_codes.is_empty() {
            let mut stmt = conn.prepare(
                "SELECT id, username FROM users
                 WHERE role = 'student' AND sections IN ('biomolecules', 'both')
                 ORDER BY username COLLATE NOCASE ASC, id ASC",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(PeptidovkaTestRosterRow {
                    user_id: row.get(0)?,
                    username: row.get(1)?,
                })
            })?;
            return Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?);
        }

        let placeholders = std::iter::repeat("?")
            .take(assigned_codes.len())
            .collect::<Vec<_>>()
            .join(", ");
        let mut stmt = conn.prepare(&format!(
            "SELECT id, username FROM users
             WHERE role = 'student' AND sections IN ('biomolecules', 'both')
               AND invite_code IN ({placeholders})
             ORDER BY username COLLATE NOCASE ASC, id ASC"
        ))?;
        let rows = stmt.query_map(rusqlite::params_from_iter(assigned_codes.iter()), |row| {
            Ok(PeptidovkaTestRosterRow {
                user_id: row.get(0)?,
                username: row.get(1)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Every student-role invite code (active or retired) with the number of
    /// accounts registered through it, so the teacher UI can pick a group and
    /// show its size. Codes with zero registrations still appear.
    pub fn list_student_codes(conn: &Connection) -> Result<Vec<PeptidovkaTestCodeRow>, DbError> {
        let mut stmt = conn.prepare(
            "SELECT c.code, COUNT(u.id)
             FROM invite_codes c
             LEFT JOIN users u ON u.invite_code = c.code AND u.role = 'student'
             WHERE c.role = 'student'
             GROUP BY c.code
             ORDER BY c.created_at DESC, c.code ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(PeptidovkaTestCodeRow {
                code: row.get(0)?,
                student_count: row.get(1)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn find_attempt(
        conn: &Connection,
        test_id: &Uuid,
        user_id: &Uuid,
    ) -> Result<Option<PeptidovkaTestAttemptRecord>, DbError> {
        let mut stmt = conn.prepare(&format!(
            "SELECT {ATTEMPT_COLUMNS} FROM peptidovka_test_attempts
             WHERE test_id = ?1 AND user_id = ?2"
        ))?;
        let mut rows = stmt.query(params![test_id, user_id])?;
        match rows.next()? {
            Some(row) => Ok(Some(map_attempt(row)?)),
            None => Ok(None),
        }
    }

    /// The attempt plus its test's deadline, for the submission grace check.
    pub fn find_attempt_with_deadline(
        conn: &Connection,
        attempt_id: &Uuid,
    ) -> Result<Option<(PeptidovkaTestAttemptRecord, String)>, DbError> {
        let mut stmt = conn.prepare(
            "SELECT a.id, a.test_id, a.user_id, a.seed, a.started_at, a.submitted_at,
                    a.total_count, a.correct_count, a.detail_json, t.available_to
             FROM peptidovka_test_attempts a
             JOIN peptidovka_tests t ON t.id = a.test_id
             WHERE a.id = ?1",
        )?;
        let mut rows = stmt.query(params![attempt_id])?;
        match rows.next()? {
            Some(row) => Ok(Some((map_attempt(row)?, row.get(9)?))),
            None => Ok(None),
        }
    }

    pub fn insert_attempt(
        conn: &Connection,
        test_id: &Uuid,
        user_id: &Uuid,
        seed: i64,
    ) -> Result<PeptidovkaTestAttemptRecord, DbError> {
        let attempt = PeptidovkaTestAttemptRecord {
            id: Uuid::new_v4(),
            test_id: *test_id,
            user_id: *user_id,
            seed,
            started_at: chrono::Utc::now().to_rfc3339(),
            submitted_at: None,
            total_count: None,
            correct_count: None,
            detail_json: None,
        };
        conn.execute(
            "INSERT INTO peptidovka_test_attempts
                 (id, test_id, user_id, seed, started_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                attempt.id,
                attempt.test_id,
                attempt.user_id,
                attempt.seed,
                attempt.started_at,
            ],
        )?;
        Ok(attempt)
    }

    /// Idempotent by construction: only an unsubmitted row is updated, so a
    /// repeated submit returns 0 affected rows and never rewrites the result.
    pub fn mark_submitted(
        conn: &Connection,
        attempt_id: &Uuid,
        user_id: &Uuid,
        total_count: i64,
        correct_count: i64,
        detail_json: Option<&str>,
    ) -> Result<usize, DbError> {
        Ok(conn.execute(
            "UPDATE peptidovka_test_attempts
             SET submitted_at = ?3, total_count = ?4, correct_count = ?5, detail_json = ?6
             WHERE id = ?1 AND user_id = ?2 AND submitted_at IS NULL",
            params![
                attempt_id,
                user_id,
                chrono::Utc::now().to_rfc3339(),
                total_count,
                correct_count,
                detail_json,
            ],
        )?)
    }
}

fn map_test(row: &Row<'_>) -> rusqlite::Result<PeptidovkaTestRecord> {
    Ok(PeptidovkaTestRecord {
        id: row.get(0)?,
        title: row.get(1)?,
        created_by: row.get(2)?,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
        pool_slugs: row.get(5)?,
        peptide_count: row.get(6)?,
        peptide_min_length: row.get(7)?,
        peptide_max_length: row.get(8)?,
        question_set: row.get(9)?,
        monochrome: row.get(10)?,
        available_from: row.get(11)?,
        available_to: row.get(12)?,
        seed: row.get(13)?,
        assigned_codes: row.get(14)?,
        backbone_bend: row.get(15)?,
        pool_weights: row.get(16)?,
        seconds_per_aa: row.get(17)?,
        audience: row.get(18)?,
    })
}

fn map_attempt(row: &Row<'_>) -> rusqlite::Result<PeptidovkaTestAttemptRecord> {
    Ok(PeptidovkaTestAttemptRecord {
        id: row.get(0)?,
        test_id: row.get(1)?,
        user_id: row.get(2)?,
        seed: row.get(3)?,
        started_at: row.get(4)?,
        submitted_at: row.get(5)?,
        total_count: row.get(6)?,
        correct_count: row.get(7)?,
        detail_json: row.get(8)?,
    })
}

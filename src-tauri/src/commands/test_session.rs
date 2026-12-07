//! Fixed-batch test sessions: a timed exam drawn from a topic the teacher
//! flagged as a test — random questions at each of the 2/3/4 point values,
//! mixed across all of the topic's sets, open or closed — generated all at
//! once and answered together, as opposed to `commands::practice`'s endless
//! one-at-a-time generator.
//!
//! There are two of them (`models::TestKind`), differing only in how many
//! questions each band contributes: the úvodní test, a topic's first, takes
//! 5 per band (15 in all), and the průběžný one takes 4 (12). A topic says
//! which it offers — either, or both — through `Topic::test_kind`.
//!
//! Grading is not reimplemented here. A session's questions are ordinary
//! `practice_attempts` rows (tagged with `test_session_id`/`position`), so
//! `commands::practice::do_submit_answer` grades them unchanged, and they
//! count toward the same leaderboard as regular practice.

use crate::commands::practice::{build_question, entropy_seed, PracticeQuestion};
use crate::db::repos::{PracticeRepo, TestSessionRecord, TestSessionRepo, TopicRepo};
use crate::db::DbError;
use crate::models::TestKind;
use chrono::{DateTime, Utc};
use rand::rngs::StdRng;
use rand::seq::SliceRandom;
use rand::SeedableRng;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

/// The point-value bands every test draws from, mirroring the fixed
/// `CHECK (point_value IN (2, 3, 4))` buckets a topic is filed under.
pub const TEST_POINT_VALUE_BANDS: [u8; 3] = [2, 3, 4];

/// How long after the deadline the server still accepts an answer the
/// client already held. Matches the Biomolekuly test grace so both test
/// sections behave the same at the wire.
pub const SUBMIT_GRACE_SECONDS: i64 = 60;

/// How many questions each band contributes, per test kind: 3 bands x 5 =
/// 15 questions for the úvodní test, 3 x 4 = 12 for the průběžný one. Read
/// it off the kind rather than from here — `TestKind::questions_per_band`.

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartTestPayload {
    pub topic_id: Uuid,
    /// Which of the two tests to sit. The topic must offer it; the student
    /// reaches this through a per-kind start page listing only those that do.
    ///
    /// Defaulted, and it has to stay that way: a browser running a cached
    /// bundle from before the split sends no kind at all, and must keep
    /// getting the průběžný test it always got rather than an error.
    #[serde(default)]
    pub kind: TestKind,
    /// `None` starts an untimed test: no deadline is ever enforced. The
    /// student-facing test start page always sends a value now, but this
    /// stays optional so a session started before that UI change keeps
    /// meaning what it always did.
    #[serde(default)]
    pub time_limit_seconds: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestSessionView {
    pub session_id: Uuid,
    pub time_limit_seconds: Option<u32>,
    pub started_at: DateTime<Utc>,
    /// Server clock at the moment the session was created, so the client
    /// can measure its clock offset instead of trusting the device clock.
    pub server_now: DateTime<Utc>,
    pub questions: Vec<PracticeQuestion>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishTestPayload {
    pub session_id: Uuid,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResults {
    pub total_questions: i64,
    pub answered_count: i64,
    pub correct_count: i64,
    pub points: i64,
    pub elapsed_seconds: i64,
}

/// A template eligible for one band, deduplicated to a single (id, mode)
/// pair: a template linked into both an open and a closed set is one
/// question, drawn once, in one of those modes.
fn dedupe_templates(
    pairs: Vec<(Uuid, crate::models::TemplateMode)>,
) -> Vec<(Uuid, crate::models::TemplateMode)> {
    let mut seen = std::collections::HashSet::new();
    pairs
        .into_iter()
        .filter(|(id, _)| seen.insert(*id))
        .collect()
}

/// Validate the assembled selection before any session or attempt row is
/// written. A topic can be listed while every band is full and then be
/// depleted before the start request arrives, so the pool sizes alone are
/// not enough: the selection itself must be non-empty and hold exactly
/// `per_band` questions in every band. `pool_sizes` only lets the error
/// message report how many questions the topic actually has.
fn validate_selection(
    selected: &[(u8, Uuid, crate::models::TemplateMode)],
    per_band: usize,
    pool_sizes: &HashMap<u8, usize>,
) -> Result<(), DbError> {
    if selected.is_empty() {
        return Err(DbError::Validation(
            "Nepodařilo se sestavit test: nebyly vybrány žádné otázky".into(),
        ));
    }

    let mut selected_per_band: HashMap<u8, usize> = HashMap::new();
    for (band, _, _) in selected {
        *selected_per_band.entry(*band).or_insert(0) += 1;
    }

    for band in TEST_POINT_VALUE_BANDS {
        let count = selected_per_band.get(&band).copied().unwrap_or(0);
        if count == per_band {
            continue;
        }
        let available = pool_sizes.get(&band).copied().unwrap_or(0);
        return Err(DbError::Validation(if available < per_band {
            format!(
                "Test potřebuje alespoň {per_band} otázky za {band} bodů, téma jich má jen {available}"
            )
        } else {
            format!(
                "Nepodařilo se sestavit úplný test: v pásmu {band} bodů je vybráno {count} otázek místo {per_band}."
            )
        }));
    }

    Ok(())
}

/// Sample `payload.kind.questions_per_band()` templates at each of
/// `TEST_POINT_VALUE_BANDS` from the topic's whole pool (every set at that
/// point value, open or closed), then shuffle the combined 15 (úvodní) or
/// 12 (průběžný) so the bands are interleaved rather than served as three
/// consecutive blocks.
///
/// A template that fails to generate (its constraints are unsatisfiable for
/// the sampled values) is replaced from the same band's spares rather than
/// silently shrinking the test — one bad template must never read as "this
/// whole test is broken," and a student must never sit a shorter test than
/// the kind promises. When a band runs out of spares the whole start fails
/// with an explicit error: `do_list_test_topics` only offers topics whose
/// bands are all full for that kind, so a student reaching this means the
/// teacher emptied a band in the meantime.
///
/// The assembled selection is validated before the transaction opens: it
/// must be non-empty and hold exactly `questions_per_band()` entries for
/// every band. A topic can be listed while full and depleted before the
/// start request arrives; that must be a validation error, never a short
/// test.
///
/// The session row, every question attempt, and the clock all land inside
/// one transaction: a failure midway rolls the whole session back instead
/// of leaving orphan rows behind, and `started_at` is stamped only once the
/// questions exist, so generation time is not taken off the student's
/// clock (the deadline the server enforces uses the same stamp).
pub fn do_start_test(
    conn: &Connection,
    user_id: &Uuid,
    payload: &StartTestPayload,
) -> Result<TestSessionView, DbError> {
    let topic = TopicRepo::get_by_id(conn, &payload.topic_id)?;
    if !topic.is_test {
        return Err(DbError::Validation(
            "Toto téma není označeno jako test".into(),
        ));
    }
    if !topic.test_kind.offers(payload.kind) {
        return Err(DbError::Validation(
            "Toto téma nenabízí tento typ testu".into(),
        ));
    }
    let per_band = payload.kind.questions_per_band();

    let mut rng = StdRng::seed_from_u64(entropy_seed());
    let mut selected: Vec<(u8, Uuid, crate::models::TemplateMode)> = Vec::new();
    let mut spares: HashMap<u8, Vec<(Uuid, crate::models::TemplateMode)>> = HashMap::new();
    let mut pool_sizes: HashMap<u8, usize> = HashMap::new();
    for band in TEST_POINT_VALUE_BANDS {
        let pool = dedupe_templates(PracticeRepo::list_template_ids(
            conn,
            &payload.topic_id,
            band,
            None,
        )?);
        pool_sizes.insert(band, pool.len());
        let mut band_pool = pool;
        band_pool.shuffle(&mut rng);
        let mut band_pool = band_pool.into_iter();
        selected.extend(
            band_pool
                .by_ref()
                .take(per_band)
                .map(|(template_id, mode)| (band, template_id, mode)),
        );
        // The rest of the band is a fallback pool: a template that cannot
        // generate must not silently shrink the test.
        spares.insert(band, band_pool.collect());
    }
    selected.shuffle(&mut rng);

    // The listing that offered this topic may be stale by now. Validate the
    // selection itself, before opening the transaction, so a depleted band
    // can never commit an empty or short test.
    validate_selection(&selected, per_band, &pool_sizes)?;

    let tx = conn.unchecked_transaction()?;
    let session = TestSessionRecord {
        id: Uuid::new_v4(),
        user_id: *user_id,
        topic_id: payload.topic_id,
        kind: payload.kind,
        // Sentinel: a test spans all three point-value bands, and each
        // question's real point value lives on its own practice_attempt.
        point_value: 0,
        time_limit_seconds: payload.time_limit_seconds,
        // Provisional stamp so the attempt rows' foreign key has a session
        // to point at; corrected to the real start below, after generation.
        started_at: Utc::now(),
        finished_at: None,
    };
    TestSessionRepo::insert(&tx, &session)?;

    let mut questions = Vec::with_capacity(selected.len());
    for (position, (band, template_id, mode)) in selected.into_iter().enumerate() {
        questions.push(build_question_with_spares(
            &tx,
            user_id,
            &payload.topic_id,
            session.id,
            position as i64,
            band,
            Some((template_id, mode)),
            spares
                .get_mut(&band)
                .expect("every band was seeded into spares"),
            &mut rng,
        )?);
    }

    // The clock starts when the questions exist, not when the row was
    // inserted: generating 12–15 variants must not eat into the student's
    // time (the deadline the server enforces reads this same stamp).
    let started_at = Utc::now();
    tx.execute(
        "UPDATE test_sessions SET started_at = ?1 WHERE id = ?2",
        rusqlite::params![started_at.to_rfc3339(), session.id],
    )?;
    tx.commit()?;

    Ok(TestSessionView {
        session_id: session.id,
        time_limit_seconds: session.time_limit_seconds,
        started_at,
        server_now: Utc::now(),
        questions,
    })
}

/// Build one position's question from the band's chosen template, falling
/// back through the band's spares while templates keep failing to generate.
/// An attempt row is only written for a question that actually built (see
/// `build_question`), so a consumed spare leaves no orphan behind. An
/// exhausted spare list fails the whole start — callers surface it as an
/// explicit "incomplete test" error instead of a silently shorter test.
fn build_question_with_spares(
    conn: &Connection,
    user_id: &Uuid,
    topic_id: &Uuid,
    session_id: Uuid,
    position: i64,
    band: u8,
    first: Option<(Uuid, crate::models::TemplateMode)>,
    spares: &mut Vec<(Uuid, crate::models::TemplateMode)>,
    rng: &mut StdRng,
) -> Result<PracticeQuestion, DbError> {
    let mut candidate = first;
    while let Some((template_id, mode)) = candidate {
        if let Ok(question) = build_question(
            conn,
            user_id,
            topic_id,
            &template_id,
            mode,
            rng,
            Some(session_id),
            Some(position),
            None,
        ) {
            return Ok(question);
        }
        candidate = (!spares.is_empty()).then(|| spares.remove(0));
    }
    Err(DbError::Validation(format!(
        "Nepodařilo se sestavit úplný test: v pásmu {band} bodů chybí použitelná otázka. Zkuste to znovu nebo kontaktujte vyučujícího."
    )))
}

/// Mark a session finished and return its score summary. Idempotent: only
/// the first call records `finished_at`, so `elapsed_seconds` freezes at the
/// real finish moment even if a reloaded results page calls this again.
/// Ownership-checked: a session belongs to exactly the user who started it.
pub fn do_finish_test(
    conn: &Connection,
    user_id: &Uuid,
    payload: &FinishTestPayload,
) -> Result<TestResults, DbError> {
    let session = TestSessionRepo::get_owned(conn, &payload.session_id, user_id)?
        .ok_or_else(|| DbError::NotFound("Test nenalezen".into()))?;

    let finished_at = TestSessionRepo::mark_finished(conn, &session.id)?;
    let summary = TestSessionRepo::summarize(conn, &session.id)?;

    Ok(TestResults {
        total_questions: summary.total_questions,
        answered_count: summary.answered_count,
        correct_count: summary.correct_count,
        points: summary.points,
        elapsed_seconds: (finished_at - session.started_at).num_seconds().max(0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::practice::{do_list_test_topics, do_submit_answer, SubmitAnswerPayload};
    use crate::db::repos::{CategoryRepo, SetRepo, TemplateRepo, TopicRepo, UserRecord, UserRepo};
    use crate::models::{
        ConstraintType, ResultConstraint, Role, Set, Template, TemplateMode, TemplateVariable,
        TestOffer, Topic, Variable,
    };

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
            sections: crate::models::SectionAccess::Calculations,
            preferred_section: None,
            invite_code: None,
        };
        UserRepo::insert(conn, &user).expect("insert user");
        user.id
    }

    /// A refused start must be invisible in storage: no session row and no
    /// attempt rows, not even ones a later rollback would have orphaned.
    fn assert_no_session_or_attempt_rows(conn: &Connection) {
        let sessions: i64 = conn
            .query_row("SELECT COUNT(*) FROM test_sessions", [], |row| row.get(0))
            .expect("count sessions");
        let attempts: i64 = conn
            .query_row("SELECT COUNT(*) FROM practice_attempts", [], |row| {
                row.get(0)
            })
            .expect("count attempts");
        assert_eq!(sessions, 0, "the failed start left a session behind");
        assert_eq!(attempts, 0, "the failed start left attempts behind");
    }

    /// Seed `count` distinct "double X" questions at one point value,
    /// spread round-robin across the category's closed sets, and return
    /// those sets so a test can add more templates to them.
    fn seed_band(
        conn: &Connection,
        name: &str,
        topic_id: Uuid,
        point_value: u8,
        count: usize,
    ) -> Vec<Set> {
        let (_, sets) = CategoryRepo::create(conn, topic_id, point_value).expect("create category");

        for i in 0..count {
            let variable = Variable::new(
                format!("Hmotnost {point_value}-{i}"),
                "X".into(),
                1.0,
                10.0,
                1.0,
                "g".into(),
                0,
            );
            crate::db::repos::VariableRepo::insert_raw(conn, &variable).expect("insert variable");

            let template = Template::new(
                format!("{name} {point_value}-{i}: kolik je dvojnásobek [[X]] g? [Y]"),
                "Y = X * 2".into(),
                "Y = X × 2".into(),
                None,
                "g".into(),
                point_value,
            );
            let constraint = ResultConstraint::new(
                template.id,
                Some(0.0),
                Some(100.0),
                None,
                None,
                ConstraintType::Range,
            );
            let tv = TemplateVariable {
                template_id: template.id,
                variable_id: variable.id,
                placeholder: "X".into(),
                greater_than_variable_id: None,
                less_than_variable_id: None,
            };
            TemplateRepo::insert(conn, &template, &[tv], &[], Some(&constraint), &[])
                .expect("insert template");
            // Spread across the 3 closed sets round-robin, just to
            // exercise more than one set feeding the same band.
            SetRepo::add_template(conn, &sets[i % 3].id, &template.id).expect("add to set");
        }

        sets
    }

    /// A template that can never generate: its formula is empty, so the
    /// formula parser rejects it before a variant is produced. It still
    /// links into a closed set, so the band sampler can draw it like any
    /// other question.
    fn insert_broken_template(
        conn: &Connection,
        name: &str,
        point_value: u8,
        index: usize,
        sets: &[Set],
    ) -> Uuid {
        let template = Template::new(
            format!("{name} {point_value}-{index}: rozbitá otázka [[X]] [Y]"),
            String::new(),
            "Y = X".into(),
            None,
            "g".into(),
            point_value,
        );
        TemplateRepo::insert(conn, &template, &[], &[], None, &[]).expect("insert broken template");
        let closed_set = sets
            .iter()
            .find(|s| s.mode == TemplateMode::Closed)
            .expect("closed set");
        SetRepo::add_template(conn, &closed_set.id, &template.id).expect("add broken template");
        template.id
    }

    fn seed_broken_band(
        conn: &Connection,
        name: &str,
        topic_id: Uuid,
        point_value: u8,
        count: usize,
    ) -> Vec<Set> {
        let (_, sets) = CategoryRepo::create(conn, topic_id, point_value).expect("create category");
        for i in 0..count {
            insert_broken_template(conn, name, point_value, i, &sets);
        }
        sets
    }

    /// A test-flagged topic with the given number of distinct questions at
    /// each of the given point values, all served closed (answerable by
    /// option index), following the same wiring `commands::practice`'s own
    /// tests use.
    fn seed_test_topic(conn: &Connection, name: &str, bands: &[(u8, usize)]) -> Uuid {
        seed_test_topic_offering(conn, name, TestOffer::Both, bands)
    }

    fn seed_test_topic_offering(
        conn: &Connection,
        name: &str,
        offer: TestOffer,
        bands: &[(u8, usize)],
    ) -> Uuid {
        let mut topic = Topic::new(name.to_string());
        topic.is_test = true;
        topic.test_kind = offer;
        TopicRepo::insert(conn, &topic).expect("insert topic");

        for &(point_value, count) in bands {
            seed_band(conn, name, topic.id, point_value, count);
        }

        topic.id
    }

    /// A full 12-question test topic: 5/6/4 templates at 2/3/4 points, so
    /// every band is over the 4-question minimum (and two of them are over
    /// it, exercising the random draw actually picking a subset).
    fn seed_full_test_topic(conn: &Connection, name: &str) -> Uuid {
        seed_test_topic(conn, name, &[(2, 5), (3, 6), (4, 4)])
    }

    /// A browser running a cached bundle from before the split sends no
    /// kind. It must keep getting the 12-question test it always got — this
    /// is the regression that took the student test down in production once.
    #[test]
    fn a_payload_without_a_kind_is_the_prubezny_test() {
        let payload: StartTestPayload = serde_json::from_str(
            r#"{"topicId":"a69662ad-66b6-4d57-a441-a98180c76722","timeLimitSeconds":3000}"#,
        )
        .expect("a pre-split payload must still parse");
        assert_eq!(payload.kind, TestKind::Prubezny);

        // The oldest shape of all carried filters that no longer exist;
        // serde ignores them, so it parses too rather than 400-ing.
        let ancient: StartTestPayload = serde_json::from_str(
            r#"{"topicId":"a69662ad-66b6-4d57-a441-a98180c76722","pointValue":2,
                "timeLimitSeconds":1200,"mode":"closed","setId":null}"#,
        )
        .expect("an even older payload must still parse");
        assert_eq!(ancient.kind, TestKind::Prubezny);
    }

    /// The úvodní test is the průběžný one plus a question in every band:
    /// 5 x 3 = 15 rather than 4 x 3 = 12.
    #[test]
    fn uvodni_test_draws_five_questions_per_band() {
        let conn = setup_conn();
        let topic_id = seed_test_topic(&conn, "Roztoky", &[(2, 6), (3, 6), (4, 6)]);
        let student = insert_student(&conn, "student");

        let view = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Uvodni,
                time_limit_seconds: Some(1200),
            },
        )
        .expect("start test");

        assert_eq!(view.questions.len(), 15);
        let mut per_band = std::collections::HashMap::new();
        for question in &view.questions {
            *per_band.entry(question.point_value).or_insert(0usize) += 1;
        }
        assert_eq!(per_band.get(&2), Some(&5));
        assert_eq!(per_band.get(&3), Some(&5));
        assert_eq!(per_band.get(&4), Some(&5));
    }

    /// A topic offers one kind, or both. Sitting a kind it does not offer is
    /// refused: it would silently be a differently-sized test.
    #[test]
    fn start_test_refuses_a_kind_the_topic_does_not_offer() {
        let conn = setup_conn();
        let prubezny_only = seed_test_topic_offering(
            &conn,
            "Jen průběžný",
            TestOffer::Prubezny,
            &[(2, 6), (3, 6), (4, 6)],
        );
        let uvodni_only = seed_test_topic_offering(
            &conn,
            "Jen úvodní",
            TestOffer::Uvodni,
            &[(2, 6), (3, 6), (4, 6)],
        );
        let student = insert_student(&conn, "student");

        let start = |topic_id, kind| {
            do_start_test(
                &conn,
                &student,
                &StartTestPayload {
                    topic_id,
                    kind,
                    time_limit_seconds: None,
                },
            )
        };

        assert!(matches!(
            start(prubezny_only, TestKind::Uvodni),
            Err(DbError::Validation(_))
        ));
        assert!(matches!(
            start(uvodni_only, TestKind::Prubezny),
            Err(DbError::Validation(_))
        ));

        // The kind each one does offer still works.
        assert_eq!(
            start(prubezny_only, TestKind::Prubezny)
                .expect("průběžný")
                .questions
                .len(),
            12
        );
        assert_eq!(
            start(uvodni_only, TestKind::Uvodni)
                .expect("úvodní")
                .questions
                .len(),
            15
        );
    }

    /// A band big enough for the průběžný test can still be too small for the
    /// úvodní one, which wants a fifth question from it.
    #[test]
    fn a_band_of_four_serves_prubezny_but_not_uvodni() {
        let conn = setup_conn();
        let topic_id = seed_test_topic(&conn, "Roztoky", &[(2, 4), (3, 6), (4, 6)]);
        let student = insert_student(&conn, "student");

        let start = |kind| {
            do_start_test(
                &conn,
                &student,
                &StartTestPayload {
                    topic_id,
                    kind,
                    time_limit_seconds: None,
                },
            )
        };

        assert_eq!(
            start(TestKind::Prubezny).expect("průběžný").questions.len(),
            12
        );
        assert!(matches!(
            start(TestKind::Uvodni),
            Err(DbError::Validation(_))
        ));
    }

    #[test]
    fn start_test_draws_four_questions_per_band_shuffled() {
        let conn = setup_conn();
        let topic_id = seed_full_test_topic(&conn, "Roztoky");
        let student = insert_student(&conn, "student");

        let view = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: Some(1200),
            },
        )
        .expect("start test");

        assert_eq!(view.questions.len(), 12);
        assert_eq!(view.time_limit_seconds, Some(1200));

        let mut per_band = std::collections::HashMap::new();
        for question in &view.questions {
            *per_band.entry(question.point_value).or_insert(0usize) += 1;
        }
        assert_eq!(per_band.get(&2), Some(&4));
        assert_eq!(per_band.get(&3), Some(&4));
        assert_eq!(per_band.get(&4), Some(&4));

        // Every question landed in the same session with distinct positions.
        let positions: std::collections::HashSet<i64> = {
            let mut stmt = conn
                .prepare("SELECT position FROM practice_attempts WHERE test_session_id = ?1")
                .expect("prepare");
            stmt.query_map(rusqlite::params![view.session_id], |row| row.get(0))
                .expect("query")
                .collect::<rusqlite::Result<_>>()
                .expect("collect")
        };
        assert_eq!(positions, (0..12i64).collect());
    }

    /// A template that fails to generate is replaced from the same band's
    /// spares: the helper must return the spare's question, write exactly
    /// one attempt row for the position, and never the broken template's.
    #[test]
    fn a_broken_template_is_replaced_by_a_same_band_spare() {
        let conn = setup_conn();
        let mut topic = Topic::new("Náhradní otázky".into());
        topic.is_test = true;
        topic.test_kind = TestOffer::Both;
        TopicRepo::insert(&conn, &topic).expect("insert topic");
        let sets = seed_band(&conn, "Náhradní otázky", topic.id, 2, 4);
        let student = insert_student(&conn, "student");

        let broken_id = insert_broken_template(&conn, "Rozbitá", 2, 0, &sets);
        let good_id = PracticeRepo::list_template_ids(&conn, &topic.id, 2, None)
            .expect("band templates")
            .into_iter()
            .map(|(id, _)| id)
            .find(|id| *id != broken_id)
            .expect("a good template from the seeded band");

        let session = TestSessionRecord {
            id: Uuid::new_v4(),
            user_id: student,
            topic_id: topic.id,
            kind: TestKind::Prubezny,
            point_value: 0,
            time_limit_seconds: None,
            started_at: Utc::now(),
            finished_at: None,
        };
        TestSessionRepo::insert(&conn, &session).expect("insert session");

        let mut spares = vec![(good_id, TemplateMode::Closed)];
        let mut rng = StdRng::seed_from_u64(42);
        let question = build_question_with_spares(
            &conn,
            &student,
            &topic.id,
            session.id,
            7,
            2,
            Some((broken_id, TemplateMode::Closed)),
            &mut spares,
            &mut rng,
        )
        .expect("spare must replace the broken template");

        assert_eq!(question.point_value, 2);
        assert!(
            !question.question_text.contains("rozbitá"),
            "the broken template's text must not be served"
        );
        assert!(spares.is_empty(), "the spare was consumed");

        // Exactly one attempt row, on the requested position, and it belongs
        // to the replacement template.
        let mut stmt = conn
            .prepare(
                "SELECT template_id, position FROM practice_attempts WHERE test_session_id = ?1",
            )
            .expect("prepare");
        let rows: Vec<(Uuid, i64)> = stmt
            .query_map(rusqlite::params![session.id], |row| {
                Ok((row.get::<_, Uuid>(0)?, row.get::<_, i64>(1)?))
            })
            .expect("query")
            .collect::<rusqlite::Result<_>>()
            .expect("collect");
        assert_eq!(rows.len(), 1, "the failed candidate left no orphan attempt");
        assert_eq!(rows[0].0, good_id);
        assert_eq!(rows[0].1, 7);
    }

    /// A full test must keep its promised size even when a band has broken
    /// templates in it. The 2-point band holds exactly as many good
    /// templates as the draw needs plus broken ones; whatever the shuffle
    /// picks, every broken draw has a good spare to fall back to, so the
    /// test still has 12 (or 15) questions on distinct positions.
    #[test]
    fn start_test_backfills_broken_templates_without_shrinking_the_test() {
        for (kind, good_per_band, expected) in [
            (TestKind::Prubezny, 4usize, 12usize),
            (TestKind::Uvodni, 5, 15),
        ] {
            let conn = setup_conn();
            let mut topic = Topic::new(format!("Záplata {expected}"));
            topic.is_test = true;
            topic.test_kind = TestOffer::Both;
            TopicRepo::insert(&conn, &topic).expect("insert topic");
            let sets = seed_band(
                &conn,
                &format!("Záplata {expected}"),
                topic.id,
                2,
                good_per_band,
            );
            for i in 0..good_per_band {
                insert_broken_template(&conn, "Rozbitá", 2, i, &sets);
            }
            seed_band(
                &conn,
                &format!("Záplata {expected}"),
                topic.id,
                3,
                good_per_band,
            );
            seed_band(
                &conn,
                &format!("Záplata {expected}"),
                topic.id,
                4,
                good_per_band,
            );
            let student = insert_student(&conn, &format!("student{expected}"));

            let view = do_start_test(
                &conn,
                &student,
                &StartTestPayload {
                    topic_id: topic.id,
                    kind,
                    time_limit_seconds: Some(1200),
                },
            )
            .expect("backfilled test must start");

            assert_eq!(view.questions.len(), expected);
            let mut per_band = std::collections::HashMap::new();
            for question in &view.questions {
                *per_band.entry(question.point_value).or_insert(0usize) += 1;
                assert!(
                    !question.question_text.contains("rozbitá"),
                    "a broken template was served"
                );
            }
            assert_eq!(per_band.get(&2), Some(&good_per_band));
            assert_eq!(per_band.get(&3), Some(&good_per_band));
            assert_eq!(per_band.get(&4), Some(&good_per_band));

            let attempts: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM practice_attempts WHERE test_session_id = ?1",
                    rusqlite::params![view.session_id],
                    |row| row.get(0),
                )
                .expect("count attempts");
            assert_eq!(attempts, expected as i64);
            let positions: std::collections::HashSet<i64> = {
                let mut stmt = conn
                    .prepare("SELECT position FROM practice_attempts WHERE test_session_id = ?1")
                    .expect("prepare");
                stmt.query_map(rusqlite::params![view.session_id], |row| row.get(0))
                    .expect("query")
                    .collect::<rusqlite::Result<_>>()
                    .expect("collect")
            };
            assert_eq!(positions, (0..expected as i64).collect());
        }
    }

    /// When every template of a band is broken there is nothing to fall back
    /// to. The whole start must fail and leave no session and no orphan
    /// attempts behind — a half-built test is worse than a clear error.
    #[test]
    fn a_wholly_broken_band_fails_the_start_and_rolls_back_everything() {
        let conn = setup_conn();
        let mut topic = Topic::new("Rozbité pásmo".into());
        topic.is_test = true;
        topic.test_kind = TestOffer::Both;
        TopicRepo::insert(&conn, &topic).expect("insert topic");
        seed_broken_band(&conn, "Rozbité", topic.id, 2, 4);
        seed_band(&conn, "Rozbité pásmo", topic.id, 3, 4);
        seed_band(&conn, "Rozbité pásmo", topic.id, 4, 4);
        let student = insert_student(&conn, "student");

        let result = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id: topic.id,
                kind: TestKind::Prubezny,
                time_limit_seconds: None,
            },
        );
        assert!(
            matches!(result, Err(DbError::Validation(_))),
            "an exhausted band must surface as an error"
        );

        let sessions: i64 = conn
            .query_row("SELECT COUNT(*) FROM test_sessions", [], |row| row.get(0))
            .expect("count sessions");
        let attempts: i64 = conn
            .query_row("SELECT COUNT(*) FROM practice_attempts", [], |row| {
                row.get(0)
            })
            .expect("count attempts");
        assert_eq!(sessions, 0, "the failed start left a session behind");
        assert_eq!(attempts, 0, "the failed start left attempts behind");
    }

    /// The session's clock starts when its questions exist, so the server
    /// stamp and the client's offset reference are never before the
    /// deadline's own start.
    #[test]
    fn start_test_clock_is_stamped_after_the_questions_exist() {
        let conn = setup_conn();
        let topic_id = seed_full_test_topic(&conn, "Roztoky");
        let student = insert_student(&conn, "student");

        let view = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: Some(60),
            },
        )
        .expect("start test");

        assert!(view.server_now >= view.started_at);
        let stored: String = conn
            .query_row(
                "SELECT started_at FROM test_sessions WHERE id = ?1",
                rusqlite::params![view.session_id],
                |row| row.get(0),
            )
            .expect("stored started_at");
        let stored = DateTime::parse_from_rfc3339(&stored)
            .expect("rfc3339")
            .with_timezone(&Utc);
        assert_eq!(
            stored, view.started_at,
            "the enforced deadline must use the stamp the client was shown"
        );
    }

    #[test]
    fn start_test_on_an_unknown_topic_is_not_found() {
        let conn = setup_conn();
        let student = insert_student(&conn, "student");

        let result = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id: Uuid::new_v4(),
                kind: TestKind::Prubezny,
                time_limit_seconds: None,
            },
        );
        assert!(matches!(result, Err(DbError::NotFound(_))));
    }

    #[test]
    fn start_test_refuses_a_topic_not_flagged_as_test() {
        let conn = setup_conn();
        let topic_id = seed_full_test_topic(&conn, "Roztoky");
        let student = insert_student(&conn, "student");

        // Unflag the topic without touching its questions.
        let mut topic = TopicRepo::get_by_id(&conn, &topic_id).expect("get topic");
        topic.is_test = false;
        TopicRepo::update(&conn, &topic).expect("update topic");

        let result = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: None,
            },
        );
        assert!(matches!(result, Err(DbError::Validation(_))));
    }

    #[test]
    fn start_test_refuses_an_underfilled_band() {
        let conn = setup_conn();
        let topic_id = seed_test_topic(&conn, "Roztoky", &[(2, 5), (3, 6), (4, 3)]);
        let student = insert_student(&conn, "student");

        let result = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: None,
            },
        );
        assert!(
            matches!(result, Err(DbError::Validation(_))),
            "a band with only 3 questions cannot fill a 4-question slot"
        );
        assert_no_session_or_attempt_rows(&conn);
    }

    /// A topic can have its categories and sets but no questions at all. The
    /// start must be refused as an empty selection, before the transaction,
    /// so neither a session nor any attempt rows are left behind.
    #[test]
    fn start_test_with_an_empty_selection_leaves_no_rows() {
        let conn = setup_conn();
        let topic_id = seed_test_topic(&conn, "Prázdný test", &[(2, 0), (3, 0), (4, 0)]);
        let student = insert_student(&conn, "student");

        let result = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: None,
            },
        );

        assert!(
            matches!(result, Err(DbError::Validation(_))),
            "an empty selection must be refused"
        );
        assert_no_session_or_attempt_rows(&conn);
    }

    /// `do_list_test_topics` can offer a topic a moment before the teacher
    /// removes questions from one of its bands. The start must revalidate
    /// the actual selection and refuse the short test without leaving a
    /// session or attempts behind.
    #[test]
    fn start_test_with_a_band_depleted_after_listing_leaves_no_rows() {
        for (kind, per_band) in [(TestKind::Prubezny, 4usize), (TestKind::Uvodni, 5)] {
            for depleted_band in TEST_POINT_VALUE_BANDS {
                let conn = setup_conn();
                let topic_id = seed_test_topic(
                    &conn,
                    "Mizící otázky",
                    &[(2, per_band), (3, per_band), (4, per_band)],
                );
                let student = insert_student(&conn, "student");

                let listed = do_list_test_topics(&conn, kind).expect("list test topics");
                assert!(
                    listed.iter().any(|topic| topic.id == topic_id),
                    "{kind:?} must list the topic while every band is full"
                );

                // Remove all but one question from the chosen band, as if
                // the teacher emptied it after the listing was rendered.
                let removed: Vec<Uuid> =
                    PracticeRepo::list_template_ids(&conn, &topic_id, depleted_band, None)
                        .expect("band templates")
                        .into_iter()
                        .map(|(id, _)| id)
                        .take(per_band - 1)
                        .collect();
                for template_id in removed {
                    conn.execute(
                        "DELETE FROM set_templates WHERE template_id = ?1",
                        rusqlite::params![template_id],
                    )
                    .expect("unlink template");
                }

                let result = do_start_test(
                    &conn,
                    &student,
                    &StartTestPayload {
                        topic_id,
                        kind,
                        time_limit_seconds: None,
                    },
                );

                assert!(
                    matches!(result, Err(DbError::Validation(_))),
                    "{kind:?}: depleted band {depleted_band} must refuse the start"
                );
                assert_no_session_or_attempt_rows(&conn);
            }
        }
    }

    /// The selection check is independent of the pool check: even a full
    /// pool must not let a short selection through.
    #[test]
    fn validate_selection_rejects_empty_and_short_selections() {
        let per_band = TestKind::Prubezny.questions_per_band();
        let pool_sizes: std::collections::HashMap<u8, usize> = TEST_POINT_VALUE_BANDS
            .iter()
            .map(|band| (*band, per_band))
            .collect();
        let mut selected = Vec::new();
        for band in TEST_POINT_VALUE_BANDS {
            for _ in 0..per_band {
                selected.push((band, Uuid::new_v4(), TemplateMode::Closed));
            }
        }
        assert!(validate_selection(&selected, per_band, &pool_sizes).is_ok());

        let short = selected
            .iter()
            .position(|(band, _, _)| *band == 4)
            .expect("a 4-point pick");
        selected.remove(short);
        assert!(matches!(
            validate_selection(&selected, per_band, &pool_sizes),
            Err(DbError::Validation(_))
        ));

        assert!(matches!(
            validate_selection(&[], per_band, &pool_sizes),
            Err(DbError::Validation(_))
        ));
    }

    /// A template linked into both a closed and an open set is one question:
    /// it must be drawn once (in one of its modes), never twice.
    #[test]
    fn start_test_counts_a_dual_mode_template_only_once() {
        let conn = setup_conn();
        let mut topic = Topic::new("Roztoky".into());
        topic.is_test = true;
        TopicRepo::insert(&conn, &topic).expect("insert topic");

        // 3 plain closed templates + 1 dual-mode template at 2 points (the
        // dual one links into both a closed and the open set), full bands
        // at 3 and 4 points.
        let two_point_sets = seed_band(&conn, "Roztoky", topic.id, 2, 3);
        seed_band(&conn, "Roztoky", topic.id, 3, 4);
        seed_band(&conn, "Roztoky", topic.id, 4, 4);
        let student = insert_student(&conn, "student");

        let variable = Variable::new(
            "Hmotnost dual".into(),
            "X".into(),
            1.0,
            10.0,
            1.0,
            "g".into(),
            0,
        );
        crate::db::repos::VariableRepo::insert_raw(&conn, &variable).expect("insert variable");
        let template = Template::new(
            "Dual-mode: kolik je dvojnásobek [[X]] g? [Y]".into(),
            "Y = X * 2".into(),
            "Y = X × 2".into(),
            None,
            "g".into(),
            2,
        );
        let constraint = ResultConstraint::new(
            template.id,
            Some(0.0),
            Some(100.0),
            None,
            None,
            ConstraintType::Range,
        );
        let tv = TemplateVariable {
            template_id: template.id,
            variable_id: variable.id,
            placeholder: "X".into(),
            greater_than_variable_id: None,
            less_than_variable_id: None,
        };
        TemplateRepo::insert(&conn, &template, &[tv], &[], Some(&constraint), &[])
            .expect("insert template");
        let closed_set = two_point_sets
            .iter()
            .find(|s| s.mode == TemplateMode::Closed)
            .expect("closed set");
        let open_set = two_point_sets
            .iter()
            .find(|s| s.mode == TemplateMode::Open)
            .expect("open set");
        SetRepo::add_template(&conn, &closed_set.id, &template.id).expect("add to closed set");
        SetRepo::add_template(&conn, &open_set.id, &template.id).expect("add to open set");

        let view = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id: topic.id,
                kind: TestKind::Prubezny,
                time_limit_seconds: None,
            },
        )
        .expect("start test");

        let two_point_texts: Vec<&str> = view
            .questions
            .iter()
            .filter(|q| q.point_value == 2)
            .map(|q| q.question_text.as_str())
            .collect();
        assert_eq!(two_point_texts.len(), 4);
        assert_eq!(
            two_point_texts
                .iter()
                .filter(|t| t.contains("Dual-mode"))
                .count(),
            1,
            "the dual-mode template must appear at most once"
        );
    }

    /// The full loop: start a test, answer every question (mixing correct and
    /// wrong), finish it, and check the summary matches.
    #[test]
    fn finish_test_summarizes_answers_and_freezes_on_a_second_call() {
        let conn = setup_conn();
        let topic_id = seed_full_test_topic(&conn, "Roztoky");
        let student = insert_student(&conn, "student");

        let view = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: None,
            },
        )
        .expect("start test");
        assert_eq!(view.questions.len(), 12);

        // Every seeded template lives in a closed set (see
        // `seed_test_topic`), so every served question is closed
        // mode: answer by option index rather than a free-form value.
        let mut expected_points = 0i64;
        for (i, question) in view.questions.iter().enumerate() {
            assert_eq!(question.mode, TemplateMode::Closed);
            let expected = question.assigned_values["X"] * 2.0;
            let options = question.answer_slots[0]
                .numeric_options
                .clone()
                .expect("closed question carries options");
            let want_correct = i % 2 == 0;
            if want_correct {
                expected_points += question.point_value as i64;
            }
            let position = options
                .iter()
                .position(|o| ((*o - expected).abs() < 1e-9) == want_correct)
                .expect("an option matching the desired correctness exists")
                as u8;
            let payload = SubmitAnswerPayload {
                attempt_id: question.attempt_id,
                selected_option: Some(position + 1),
                answers: None,
            };
            do_submit_answer(&conn, &student, &payload).expect("grade");
        }

        let results = do_finish_test(
            &conn,
            &student,
            &FinishTestPayload {
                session_id: view.session_id,
            },
        )
        .expect("finish");

        assert_eq!(results.total_questions, 12);
        assert_eq!(results.answered_count, 12);
        assert_eq!(
            results.correct_count, 6,
            "every other question answered correctly"
        );
        assert_eq!(results.points, expected_points);

        let again = do_finish_test(
            &conn,
            &student,
            &FinishTestPayload {
                session_id: view.session_id,
            },
        )
        .expect("finish again");
        assert_eq!(
            again.elapsed_seconds, results.elapsed_seconds,
            "a second finish call must not move the elapsed time"
        );
    }

    /// Once a session is finished, its questions must stop accepting new
    /// grading, even if the client somehow still holds a pending attempt.
    #[test]
    fn submit_answer_is_refused_once_the_session_is_finished() {
        let conn = setup_conn();
        let topic_id = seed_full_test_topic(&conn, "Roztoky");
        let student = insert_student(&conn, "student");

        let view = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: None,
            },
        )
        .expect("start test");

        do_finish_test(
            &conn,
            &student,
            &FinishTestPayload {
                session_id: view.session_id,
            },
        )
        .expect("finish");

        let payload = SubmitAnswerPayload {
            attempt_id: view.questions[0].attempt_id,
            selected_option: Some(1),
            answers: None,
        };
        let result = do_submit_answer(&conn, &student, &payload);
        assert!(
            matches!(result, Err(DbError::Validation(_))),
            "grading a question from an already-finished session must be refused"
        );
    }

    /// A timed session's deadline is enforced server-side: once
    /// `started_at + time_limit_seconds` has passed, no further answer for
    /// that session may be graded, regardless of what the client believes.
    #[test]
    fn submit_answer_is_refused_after_the_timed_deadline_passes() {
        let conn = setup_conn();
        let topic_id = seed_full_test_topic(&conn, "Roztoky");
        let student = insert_student(&conn, "student");

        let view = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: Some(60),
            },
        )
        .expect("start test");

        // Simulate the deadline and the whole grace window having already
        // passed, without depending on real wall-clock time in the test.
        conn.execute(
            "UPDATE test_sessions SET started_at = ?1 WHERE id = ?2",
            rusqlite::params![
                (Utc::now() - chrono::Duration::seconds(180)).to_rfc3339(),
                view.session_id,
            ],
        )
        .expect("backdate session");

        let payload = SubmitAnswerPayload {
            attempt_id: view.questions[0].attempt_id,
            selected_option: Some(1),
            answers: None,
        };
        let result = do_submit_answer(&conn, &student, &payload);
        assert!(
            matches!(result, Err(DbError::Validation(_))),
            "grading after a timed session's deadline must be refused"
        );
    }

    /// The client auto-submits 30 s before the deadline so a slow network
    /// still lands inside the server's 60 s grace window. That contract
    /// only holds if an answer submitted at deadline + 30 s is accepted.
    #[test]
    fn submit_answer_inside_the_grace_window_is_still_accepted() {
        let conn = setup_conn();
        let topic_id = seed_full_test_topic(&conn, "Roztoky");
        let student = insert_student(&conn, "student");

        let view = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: Some(60),
            },
        )
        .expect("start test");

        // started_at + 60 s deadline = 30 s ago, i.e. 30 s into the grace.
        conn.execute(
            "UPDATE test_sessions SET started_at = ?1 WHERE id = ?2",
            rusqlite::params![
                (Utc::now() - chrono::Duration::seconds(90)).to_rfc3339(),
                view.session_id,
            ],
        )
        .expect("backdate session");

        let payload = SubmitAnswerPayload {
            attempt_id: view.questions[0].attempt_id,
            selected_option: Some(1),
            answers: None,
        };
        let result = do_submit_answer(&conn, &student, &payload);
        assert!(
            result.is_ok(),
            "deadline + 30 s is inside the 60 s grace and must grade"
        );
    }

    /// Just past deadline + 60 s the answer is rejected again; the grace is
    /// a wire-delay allowance, not an extension of the test.
    #[test]
    fn submit_answer_past_the_grace_window_is_refused() {
        let conn = setup_conn();
        let topic_id = seed_full_test_topic(&conn, "Roztoky");
        let student = insert_student(&conn, "student");

        let view = do_start_test(
            &conn,
            &student,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: Some(60),
            },
        )
        .expect("start test");

        // Deadline was 61 s ago: one second beyond the grace.
        conn.execute(
            "UPDATE test_sessions SET started_at = ?1 WHERE id = ?2",
            rusqlite::params![
                (Utc::now() - chrono::Duration::seconds(121)).to_rfc3339(),
                view.session_id,
            ],
        )
        .expect("backdate session");

        let payload = SubmitAnswerPayload {
            attempt_id: view.questions[0].attempt_id,
            selected_option: Some(1),
            answers: None,
        };
        let result = do_submit_answer(&conn, &student, &payload);
        assert!(matches!(result, Err(DbError::Validation(_))));
    }

    #[test]
    fn finish_test_refuses_a_session_belonging_to_someone_else() {
        let conn = setup_conn();
        let topic_id = seed_full_test_topic(&conn, "Roztoky");
        let owner = insert_student(&conn, "owner");
        let other = insert_student(&conn, "other");

        let view = do_start_test(
            &conn,
            &owner,
            &StartTestPayload {
                topic_id,
                kind: TestKind::Prubezny,
                time_limit_seconds: None,
            },
        )
        .expect("start test");

        let result = do_finish_test(
            &conn,
            &other,
            &FinishTestPayload {
                session_id: view.session_id,
            },
        );
        assert!(matches!(result, Err(DbError::NotFound(_))));
    }
}

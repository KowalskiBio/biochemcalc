//! Student mastery queue: cross-session spaced-repetition state for both
//! learning sections.
//!
//! The acting user always comes from the session (the HTTP layer passes
//! `CurrentUser`), never from the payload. Both sections are accepted for
//! now; a later product decision may restrict writes to one of them.

use crate::db::repos::LearningRepo;
use crate::db::DbError;
use chrono::Utc;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

pub use crate::db::repos::{LearningReviewItem, LearningReviewSummary};

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ListReviewItemsPayload {
    /// Limit to `calculations` or `biomolecules`; omit for both.
    pub section: Option<String>,
    /// Only items whose `due_at` is at or before the server's current time.
    pub due_only: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordReviewAnswerPayload {
    pub section: String,
    pub item_key: String,
    #[serde(default = "empty_context")]
    pub context: Value,
    pub correct: bool,
}

fn empty_context() -> Value {
    Value::Object(serde_json::Map::new())
}

pub fn do_list_review_items(
    conn: &Connection,
    user_id: &Uuid,
    payload: &ListReviewItemsPayload,
) -> Result<Vec<LearningReviewItem>, DbError> {
    let now = Utc::now().to_rfc3339();
    LearningRepo::list_for_user(
        conn,
        user_id,
        payload.section.as_deref(),
        payload.due_only,
        &now,
    )
}

pub fn do_review_summary(
    conn: &Connection,
    user_id: &Uuid,
) -> Result<Vec<LearningReviewSummary>, DbError> {
    let now = Utc::now().to_rfc3339();
    LearningRepo::summary_for_user(conn, user_id, &now)
}

pub fn do_record_review_answer(
    conn: &Connection,
    user_id: &Uuid,
    payload: &RecordReviewAnswerPayload,
) -> Result<LearningReviewItem, DbError> {
    let now = Utc::now().to_rfc3339();
    LearningRepo::record_answer(
        conn,
        user_id,
        &payload.section,
        &payload.item_key,
        &payload.context,
        payload.correct,
        &now,
    )
}

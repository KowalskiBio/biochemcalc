//! Teacher analytics over graded calculation attempts (`practice_attempts`).

use crate::db::repos::practice_stats_repo::attempt_stats;
pub use crate::db::repos::practice_stats_repo::AttemptStats;
use crate::db::DbError;
use rusqlite::Connection;
use serde::Deserialize;
use uuid::Uuid;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AttemptStatsPayload {
    /// Narrow every grouping to one topic; omitted aggregates everything.
    pub topic_id: Option<Uuid>,
    /// Only answers graded within the last N days; omitted means all time.
    pub days: Option<u32>,
}

pub fn do_attempt_stats(
    conn: &Connection,
    payload: &AttemptStatsPayload,
) -> Result<AttemptStats, DbError> {
    attempt_stats(conn, payload.topic_id.as_ref(), payload.days)
}

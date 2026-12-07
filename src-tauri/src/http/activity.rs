//! Activity log: one JSON line per API request, saying who (account and real
//! IP) did what (method, path, status). It lets the server's owner see which
//! account is behind an IP, readers included, without guessing from nginx.
//!
//! Never logged: request bodies, query strings, cookies, passwords, tokens.
//! The file (`<data dir>/logs/activity.jsonl`) is the owner's only (0600) and
//! rotates at [`MAX_BYTES`], keeping one previous file.

use crate::db::repos::{SessionRepo, UserRepo};
use crate::db::AppState;
use crate::http::middleware::{extract_session_token, SESSION_COOKIE_NAME};
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap};
use axum::middleware::Next;
use axum::response::Response;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const MAX_BYTES: u64 = 20 * 1024 * 1024;

pub struct ActivityLog {
    path: PathBuf,
    file: Mutex<Option<(File, u64)>>,
}

impl ActivityLog {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            file: Mutex::new(None),
        }
    }

    pub fn in_data_dir(data_dir: &Path) -> Self {
        Self::new(data_dir.join("logs").join("activity.jsonl"))
    }

    fn open(&self) -> std::io::Result<(File, u64)> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(&self.path)?;
        let size = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok((file, size))
    }

    /// Best effort: the log must never break a request.
    pub fn write(&self, entry: &serde_json::Value) {
        let mut guard = self.file.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = self.open().ok();
        }
        let Some((file, size)) = guard.as_mut() else {
            return;
        };
        let line = format!("{entry}\n");
        if file.write_all(line.as_bytes()).is_err() {
            *guard = None;
            return;
        }
        *size += line.len() as u64;
        if *size > MAX_BYTES {
            *guard = None;
            let mut rotated = self.path.clone().into_os_string();
            rotated.push(".1");
            let _ = std::fs::rename(&self.path, rotated);
        }
    }
}

/// The client's address: nginx's `X-Real-IP` when the request came through it
/// (a loopback peer), else the peer itself. Port 8080 is also reachable
/// directly, so the header is not trusted from anyone else.
pub fn client_ip(peer: Option<SocketAddr>, headers: &HeaderMap) -> String {
    let Some(peer) = peer else {
        return String::new();
    };
    let ip = match peer.ip() {
        IpAddr::V6(v6) => v6
            .to_ipv4_mapped()
            .map(IpAddr::V4)
            .unwrap_or(IpAddr::V6(v6)),
        v4 => v4,
    };
    if ip.is_loopback() {
        if let Some(real) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
            let real = real.trim();
            if !real.is_empty() {
                return real.to_string();
            }
        }
    }
    ip.to_string()
}

/// Account id and name for a session token, without sliding its expiry.
fn who(state: &AppState, token: &str) -> Option<(String, String)> {
    let conn = crate::util::lock_db(&state.db);
    let session = SessionRepo::find_valid(&conn, token).ok().flatten()?;
    let user = UserRepo::get_by_id(&conn, &session.user_id).ok()?;
    Some((user.id.to_string(), user.username))
}

/// The session a response just created (a sign-in), from its `Set-Cookie`.
fn new_session(response: &Response) -> Option<String> {
    let prefix = format!("{SESSION_COOKIE_NAME}=");
    response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find_map(|c| {
            let value = c.strip_prefix(&prefix)?.split(';').next()?;
            (!value.is_empty()).then(|| value.to_string())
        })
}

pub async fn log_activity(
    State((state, log)): State<(Arc<AppState>, Arc<ActivityLog>)>,
    request: Request,
    next: Next,
) -> Response {
    let started = Instant::now();
    let method = request.method().to_string();
    // nested under /api, so the router has stripped the prefix: put it back
    let path: String = format!("/api{}", request.uri().path())
        .chars()
        .take(300)
        .collect();
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0);
    let ip = client_ip(peer, request.headers());
    let ua: Option<String> = request
        .headers()
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.chars().take(200).collect());
    // before the handler, so sign-out still knows who signed out
    let before = extract_session_token(request.headers()).and_then(|t| who(&state, &t));

    let response = next.run(request).await;

    let user = before.or_else(|| new_session(&response).and_then(|t| who(&state, &t)));
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);
    let (uid, name) = match user {
        Some((uid, name)) => (Some(uid), Some(name)),
        None => (None, None),
    };
    let entry = serde_json::json!({
        "t": now,
        "ip": ip,
        "uid": uid,
        "user": name,
        "m": method,
        "p": path,
        "s": response.status().as_u16(),
        "ms": started.elapsed().as_millis() as u64,
        "ua": ua,
    });
    tokio::task::spawn_blocking(move || log.write(&entry));
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn trusts_x_real_ip_only_from_loopback() {
        let mut headers = HeaderMap::new();
        headers.insert("x-real-ip", HeaderValue::from_static("203.0.113.7"));
        let nginx: SocketAddr = "127.0.0.1:5000".parse().unwrap();
        let direct: SocketAddr = "198.51.100.9:5000".parse().unwrap();
        let mapped: SocketAddr = "[::ffff:198.51.100.9]:5000".parse().unwrap();
        assert_eq!(client_ip(Some(nginx), &headers), "203.0.113.7");
        assert_eq!(client_ip(Some(direct), &headers), "198.51.100.9");
        assert_eq!(client_ip(Some(mapped), &HeaderMap::new()), "198.51.100.9");
        assert_eq!(client_ip(Some(nginx), &HeaderMap::new()), "127.0.0.1");
    }

    #[test]
    fn writes_private_lines_and_rotates() {
        let dir = std::env::temp_dir().join(format!("biocal-activity-{}", uuid::Uuid::new_v4()));
        let log = ActivityLog::in_data_dir(&dir);
        log.write(&serde_json::json!({"m": "GET", "p": "/api/auth/me"}));
        let path = dir.join("logs").join("activity.jsonl");
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text, "{\"m\":\"GET\",\"p\":\"/api/auth/me\"}\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o077,
                0
            );
        }
        let big = "x".repeat(1024 * 1024);
        for _ in 0..21 {
            log.write(&serde_json::json!({ "pad": big }));
        }
        assert!(dir.join("logs").join("activity.jsonl.1").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

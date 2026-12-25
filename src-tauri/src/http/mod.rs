//! HTTP server for the web deployment — the same functionality as the Tauri
//! desktop app's IPC commands, reachable over plain HTTP instead. See
//! `src/bin/server.rs` for the process entrypoint and env-var configuration.

pub mod activity;
pub mod error;
pub mod middleware;
pub mod routes;

use crate::db::repos::ConstantRepo;
use crate::db::{open_and_migrate, AppState};
use crate::email::{Mailer, SmtpConfig};
use axum::extract::Request;
use axum::http::header::CACHE_CONTROL;
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::{from_fn, from_fn_with_state, Next};
use axum::response::Response;
use axum::Router;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tower_http::services::{ServeDir, ServeFile};

pub struct ServerConfig {
    pub bind_addr: SocketAddr,
    pub data_dir: PathBuf,
    pub dist_dir: PathBuf,
    /// First-run only: if the `users` table is empty, seed one teacher
    /// account from these so invite-code issuance has somewhere to start.
    pub admin_username: Option<String>,
    pub admin_password: Option<String>,
    /// SMTP config for password-reset emails; `None` means reset links are
    /// logged instead of sent (see `src/email.rs`).
    pub smtp: Option<SmtpConfig>,
    /// Externally-reachable origin used to build password-reset links, e.g.
    /// `http://147.251.22.180:8080`. Wrong the moment this sits behind a
    /// reverse proxy or gets a real domain — see deploy notes.
    pub public_base_url: String,
}

pub async fn run_server(config: ServerConfig) -> Result<(), Box<dyn std::error::Error>> {
    let conn = open_and_migrate(&config.data_dir)?;

    // Same first-launch seeding the Tauri desktop build does in `lib.rs`.
    ConstantRepo::seed_builtins_if_empty(&conn)?;
    ConstantRepo::seed_atomic_weights_if_missing(&conn)?;

    if let (Some(username), Some(password)) = (&config.admin_username, &config.admin_password) {
        match crate::commands::auth::do_bootstrap_admin_if_empty(&conn, username, password) {
            Ok(Some(user)) => {
                log::info!("bootstrapped initial teacher account: {}", user.username)
            }
            Ok(None) => {}
            Err(e) => log::error!("admin bootstrap failed: {e}"),
        }
    }

    let mailer = Mailer::from_config(config.smtp);
    let state = Arc::new(AppState {
        db: Mutex::new(conn),
        data_dir: config.data_dir.clone(),
        mailer,
        public_base_url: config.public_base_url.clone(),
    });

    let auth_router = routes::auth::public_router()
        .merge(
            routes::auth::authenticated_router()
                .layer(from_fn_with_state(state.clone(), middleware::require_auth)),
        )
        .merge(
            routes::auth::teacher_router()
                .layer(from_fn(middleware::require_teacher))
                .layer(from_fn_with_state(state.clone(), middleware::require_auth)),
        )
        .merge(
            routes::auth::admin_router()
                .layer(from_fn(middleware::require_admin))
                .layer(from_fn_with_state(state.clone(), middleware::require_auth)),
        );

    // The whole `/cmd` surface is the calculations question bank, so a
    // Biomolekuly-only teacher gets none of it — not even reads.
    let cmd_router = routes::cmd::router()
        .layer(from_fn(middleware::require_calculations))
        .layer(from_fn(middleware::require_teacher))
        .layer(from_fn_with_state(state.clone(), middleware::require_auth));

    // Any logged-in account — this is the surface a student has, and a
    // teacher may equally want to try their own questions. Practice, tests
    // and streaks additionally need calculations access; leaderboards and
    // the cross-section review queue don't.
    let student_router = routes::student::router()
        .layer(from_fn(middleware::require_calculations))
        .merge(routes::student::leaderboard_router())
        .merge(routes::student::review_router())
        .layer(from_fn_with_state(state.clone(), middleware::require_auth));

    let biomolecules_router = routes::biomolecules::router()
        .merge(routes::biomolecules::quiz_router().layer(from_fn(middleware::require_biomolecules)))
        .merge(
            routes::biomolecules::teacher_router()
                .layer(from_fn(middleware::require_biomolecules))
                .layer(from_fn(middleware::require_teacher)),
        )
        .layer(from_fn_with_state(state.clone(), middleware::require_auth));

    let api_router = Router::new()
        .nest("/auth", auth_router)
        .nest("/biomolecules", biomolecules_router)
        .nest("/cmd", cmd_router)
        .nest("/student", student_router);

    // Static files and the SPA shell are separate services: hashed assets must
    // stay plain `ServeDir` so misses are real 404s, while every other miss is
    // a client-side route answered by `ServeFile` (which also preserves its
    // legitimate conditional-request 304s).
    let static_service = build_static_service(&config.dist_dir);

    // who did what, one line per API request (see `activity.rs`); outermost,
    // so it sees every request and the final status
    let activity = Arc::new(activity::ActivityLog::in_data_dir(&config.data_dir));
    let api_router = api_router.layer(from_fn_with_state(
        (state.clone(), activity),
        activity::log_activity,
    ));

    let app = Router::new()
        .nest("/api", api_router)
        .fallback_service(static_service)
        .with_state(state);

    log::info!("biochemcalc-server listening on {}", config.bind_addr);
    let listener = tokio::net::TcpListener::bind(config.bind_addr).await?;
    // with the peer address, for the activity log's client IP
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;
    Ok(())
}

/// Builds the static side of the server. `/assets` is a dedicated plain
/// `ServeDir`, so a missing hashed bundle stays a 404 and real files are
/// immutable. Everything else falls back to `index.html` via
/// `ServeDir::fallback`, whose response status is preserved — unlike
/// `not_found_service`, which would force a valid conditional 304 back to 404.
fn build_static_service(dist_dir: &Path) -> Router {
    let assets_service = Router::new()
        .fallback_service(ServeDir::new(dist_dir.join("assets")))
        .layer(from_fn(cache_hashed_asset));

    let spa_service = Router::new()
        .fallback_service(
            ServeDir::new(dist_dir).fallback(ServeFile::new(dist_dir.join("index.html"))),
        )
        .layer(from_fn(no_cache_spa_shell));

    Router::new()
        .nest_service("/assets", assets_service)
        .fallback_service(spa_service)
}

/// Vite content-hashes `/assets/*`, so each real file may be cached forever.
/// A miss is not rewritten and gets no immutable header: the browser must see
/// a plain 404 rather than HTML where it expects JavaScript.
async fn cache_hashed_asset(req: Request, next: Next) -> Response {
    let mut response = next.run(req).await;
    if response.status() != StatusCode::NOT_FOUND {
        response.headers_mut().insert(
            CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    response
}

/// The SPA shell (and any non-hashed static file) must revalidate on every
/// visit, so a deploy can never leave a browser asking for a replaced bundle.
/// The status is left untouched: `ServeFile` answers 200 or a legitimate 304.
async fn no_cache_spa_shell(req: Request, next: Next) -> Response {
    let mut response = next.run(req).await;
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use uuid::Uuid;

    /// A throwaway `dist` tree with one SPA shell and one hashed bundle.
    struct DistFixture {
        root: PathBuf,
    }

    impl DistFixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("biochemcalc-http-static-{}", Uuid::new_v4()));
            std::fs::create_dir_all(root.join("assets")).expect("fixture dirs");
            std::fs::write(
                root.join("index.html"),
                "<!doctype html><html><body>spa shell</body></html>",
            )
            .expect("index fixture");
            std::fs::write(root.join("assets/app-abc123.js"), "console.log('fixture');")
                .expect("asset fixture");
            Self { root }
        }
    }

    impl Drop for DistFixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    struct TestResponse {
        status: u16,
        headers: HashMap<String, String>,
        body: Vec<u8>,
    }

    async fn serve_fixture(dist_dir: &Path) -> SocketAddr {
        let app = build_static_service(dist_dir);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind ephemeral port");
        let addr = listener.local_addr().expect("local addr");
        tokio::spawn(async move {
            axum::serve(listener, app).await.expect("serve fixture");
        });
        addr
    }

    /// Minimal HTTP/1.1 GET over a real socket, so the test exercises the same
    /// ServeDir/ServeFile stack the browser hits (no extra test dependency).
    async fn get(addr: SocketAddr, path: &str, extra_headers: &[(&str, &str)]) -> TestResponse {
        let mut stream = tokio::net::TcpStream::connect(addr).await.expect("connect");
        let mut request =
            format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n");
        for (name, value) in extra_headers {
            request.push_str(&format!("{name}: {value}\r\n"));
        }
        request.push_str("\r\n");
        stream
            .write_all(request.as_bytes())
            .await
            .expect("write request");
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).await.expect("read response");
        parse_response(&raw)
    }

    fn parse_response(raw: &[u8]) -> TestResponse {
        let split = raw
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .expect("header terminator");
        let head = std::str::from_utf8(&raw[..split]).expect("utf8 headers");
        let body = raw[split + 4..].to_vec();
        let mut lines = head.split("\r\n");
        let status = lines
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .and_then(|code| code.parse().ok())
            .expect("status code");
        let mut headers = HashMap::new();
        for line in lines {
            if let Some((name, value)) = line.split_once(':') {
                headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
            }
        }
        TestResponse {
            status,
            headers,
            body,
        }
    }

    #[tokio::test]
    async fn spa_deep_route_keeps_304_and_hashed_assets_keep_their_cache_contract() {
        let fixture = DistFixture::new();
        let addr = serve_fixture(&fixture.root).await;
        let deep_route = "/biomolekuly/peptidovka/test/zadane/abc/pisat";

        // Ordinary navigation gets the shell with revalidation required.
        let first = get(addr, deep_route, &[]).await;
        assert_eq!(first.status, 200);
        assert_eq!(
            first.headers.get("cache-control").map(String::as_str),
            Some("no-cache")
        );
        assert!(String::from_utf8_lossy(&first.body).contains("spa shell"));
        let last_modified = first
            .headers
            .get("last-modified")
            .cloned()
            .expect("shell last-modified");
        let etag = first.headers.get("etag").cloned();

        // A normal browser refresh sends the validators back. The fallback
        // must preserve ServeFile's 304 instead of forcing 404/200.
        let mut validators = vec![("If-Modified-Since", last_modified.as_str())];
        if let Some(etag) = etag.as_deref() {
            validators.push(("If-None-Match", etag));
        }
        let refreshed = get(addr, deep_route, &validators).await;
        assert_eq!(refreshed.status, 304, "ordinary refresh must stay 304");
        assert_eq!(
            refreshed.headers.get("cache-control").map(String::as_str),
            Some("no-cache")
        );

        // Real hashed assets are immutable; missing hashes are plain 404s.
        let asset = get(addr, "/assets/app-abc123.js", &[]).await;
        assert_eq!(asset.status, 200);
        assert_eq!(
            asset.headers.get("cache-control").map(String::as_str),
            Some("public, max-age=31536000, immutable")
        );
        assert!(String::from_utf8_lossy(&asset.body).contains("fixture"));

        let missing = get(addr, "/assets/app-deadbeef.js", &[]).await;
        assert_eq!(missing.status, 404);
        assert_ne!(
            missing.headers.get("cache-control").map(String::as_str),
            Some("public, max-age=31536000, immutable")
        );
    }
}

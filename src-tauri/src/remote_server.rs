use crate::ai::{ai_complete, provider_requires_explicit_key, resolve_api_key, AiRequest};
use crate::backup::{create_local_snapshot, list_local_snapshots};
use crate::git_ops::git_workspace_status;
use crate::local_tools::{augmented_path_env, is_executable_file};
use crate::publish::{
    publish_to_ghost, publish_to_github, publish_to_google_docs, publish_to_wordpress,
};
use crate::workspace::{
    atomic_write_bytes, create_folder, delete_entry, list_trash, list_workspace_files,
    read_document, read_workspace_asset, rename_entry, resolve_safe_path, restore_trashed_entry,
    save_workspace_asset, write_document, write_sidecar_meta,
};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::header::{CONTENT_TYPE, COOKIE, HOST, ORIGIN, SET_COOKIE, USER_AGENT};
use axum::http::{HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Duration, Utc};
use rand::RngCore;
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::net::{SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::Instant;
use subtle::ConstantTimeEq;
use tauri::{AppHandle, Emitter};
use tokio::sync::{broadcast, oneshot};

#[derive(Embed)]
#[folder = "../dist/"]
struct EmbeddedFrontend;

const SESSION_COOKIE_NAME: &str = "cadence_session";
const MAX_PAIR_ATTEMPTS: usize = 5;
const PAIR_LOCKOUT_SECS: i64 = 300; // 5 minutes
const SESSION_FLUSH_INTERVAL_SECS: u64 = 60;

#[derive(Debug, Clone)]
struct WsBroadcastItem {
    sender_id: u64, // 0 = server/desktop, >0 = specific WS client ID
    payload: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevice {
    pub id: String,
    pub label: String,
    pub user_agent: String,
    pub created_at: String,
    pub last_seen_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSession {
    id: String,
    token_hash: String,
    label: String,
    user_agent: String,
    created_at: String,
    last_seen_at: String,
}

#[derive(Debug, Clone)]
struct PairingTicket {
    code: String,
    token: String,
    expires_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Default)]
struct PairRateBucket {
    failed_attempts: Vec<DateTime<Utc>>,
    locked_until: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct DesktopAiBridge {
    pub provider: String,
    pub model: String,
    pub api_key: String,
    pub temperature: f32,
    pub cli_path: Option<String>,
    pub base_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServerStatus {
    pub running: bool,
    pub bind_mode: String,
    pub port: u16,
    pub local_url: String,
    pub lan_url: Option<String>,
    pub tailscale_url: Option<String>,
    pub tailscale_active: bool,
    pub tailscale_command: String,
    pub pairing_code: Option<String>,
    pub pairing_token: Option<String>,
    pub pairing_expires_at: Option<String>,
    pub connected_clients: usize,
    pub devices: Vec<PairedDevice>,
}

struct ServerInner {
    running: bool,
    bind_mode: String,
    port: u16,
    root_path: String,
    shutdown_tx: Option<oneshot::Sender<()>>,
    pairing: Option<PairingTicket>,
    pair_limits: HashMap<String, PairRateBucket>,
    sessions: Vec<StoredSession>,
    last_sessions_flush: Instant,
    ai_bridge: Option<DesktopAiBridge>,
    app_handle: Option<AppHandle>,
}

#[derive(Clone)]
pub struct RemoteServerManager {
    inner: Arc<RwLock<ServerInner>>,
    ws_tx: broadcast::Sender<WsBroadcastItem>,
    connected_clients: Arc<AtomicUsize>,
    next_client_id: Arc<AtomicU64>,
}

impl RemoteServerManager {
    pub fn new() -> Self {
        let (ws_tx, _) = broadcast::channel(128);
        Self {
            inner: Arc::new(RwLock::new(ServerInner {
                running: false,
                bind_mode: "lan".to_string(),
                port: 4789,
                root_path: String::new(),
                shutdown_tx: None,
                pairing: None,
                pair_limits: HashMap::new(),
                sessions: Vec::new(),
                last_sessions_flush: Instant::now(),
                ai_bridge: None,
                app_handle: None,
            })),
            ws_tx,
            connected_clients: Arc::new(AtomicUsize::new(0)),
            next_client_id: Arc::new(AtomicU64::new(1)),
        }
    }

    fn read_inner(&self) -> RwLockReadGuard<'_, ServerInner> {
        self.inner.read().unwrap_or_else(|e| e.into_inner())
    }

    fn write_inner(&self) -> RwLockWriteGuard<'_, ServerInner> {
        self.inner.write().unwrap_or_else(|e| e.into_inner())
    }

    /// Broadcasts a server/desktop-originated JSON event to all connected WS clients.
    pub fn broadcast_ws_event(&self, payload: String) {
        let _ = self.ws_tx.send(WsBroadcastItem {
            sender_id: 0,
            payload,
        });
    }

    fn emit_desktop_event(&self, event_name: &str, payload: Value) {
        let app_opt = self.read_inner().app_handle.clone();
        if let Some(app) = app_opt {
            let _ = app.emit(event_name, payload);
        }
    }

    pub fn snapshot_status(&self) -> RemoteServerStatus {
        let guard = self.read_inner();
        let port = guard.port;
        let bind_mode = guard.bind_mode.clone();
        let local_url = format!("http://127.0.0.1:{}", port);
        let lan_url = if bind_mode == "lan" {
            detect_lan_ip().map(|ip| format!("http://{}:{}", ip, port))
        } else {
            None
        };
        let (tailscale_url, tailscale_active) = detect_tailscale_status(port);
        let tailscale_command = format!("tailscale serve --bg {}", port);

        let now = Utc::now();
        let valid_pairing = guard.pairing.as_ref().filter(|t| t.expires_at > now);

        let devices = guard
            .sessions
            .iter()
            .map(|s| PairedDevice {
                id: s.id.clone(),
                label: s.label.clone(),
                user_agent: s.user_agent.clone(),
                created_at: s.created_at.clone(),
                last_seen_at: s.last_seen_at.clone(),
            })
            .collect();

        RemoteServerStatus {
            running: guard.running,
            bind_mode,
            port,
            local_url,
            lan_url,
            tailscale_url,
            tailscale_active,
            tailscale_command,
            pairing_code: valid_pairing.map(|t| t.code.clone()),
            pairing_token: valid_pairing.map(|t| t.token.clone()),
            pairing_expires_at: valid_pairing.map(|t| t.expires_at.to_rfc3339()),
            connected_clients: self.connected_clients.load(Ordering::Relaxed),
            devices,
        }
    }

    pub fn build_router(&self) -> Router {
        Router::new()
            .route("/api/health", get(api_health))
            .route("/api/auth/session", get(api_auth_session))
            .route("/api/auth/pair", post(api_auth_pair))
            .route("/api/auth/logout", post(api_auth_logout))
            .route("/api/workspace", get(api_get_workspace))
            .route("/api/workspace/doc", get(api_get_doc).put(api_put_doc))
            .route("/api/workspace/folder", post(api_create_folder))
            .route("/api/workspace/entry", delete(api_delete_entry))
            .route("/api/workspace/rename", post(api_rename_entry).put(api_rename_entry))
            .route("/api/workspace/asset", get(api_get_asset).post(api_save_asset))
            .route("/api/workspace/meta", put(api_put_meta))
            .route("/api/trash", get(api_list_trash))
            .route("/api/trash/restore", post(api_restore_trash))
            .route("/api/git/status", get(api_git_status))
            .route("/api/capture", post(api_quick_capture))
            .route("/api/snapshots", get(api_list_snapshots).post(api_create_snapshot))
            .route("/api/ai/complete", post(api_ai_complete))
            .route("/api/publish", post(api_publish))
            .route("/api/ws", get(api_ws))
            .fallback(serve_embedded_spa)
            .with_state(self.clone())
    }
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    ab.ct_eq(bb).into()
}

pub fn content_rev(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    let digest = hasher.finalize();
    digest.iter().take(8).map(|b| format!("{:02x}", b)).collect()
}

fn hash_token(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

fn generate_random_token(bytes_len: usize) -> String {
    let mut bytes = vec![0u8; bytes_len];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn generate_pairing_ticket() -> PairingTicket {
    let mut num_bytes = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut num_bytes);
    let num = u32::from_le_bytes(num_bytes) % 1_000_000;
    let code = format!("{:06}", num);
    PairingTicket {
        code,
        token: generate_random_token(24),
        expires_at: Utc::now() + Duration::minutes(10),
    }
}

fn sessions_file_path(root: &str) -> PathBuf {
    Path::new(root).join(".cadence").join("remote-sessions.json")
}

fn load_sessions(root: &str) -> Vec<StoredSession> {
    if root.is_empty() {
        return Vec::new();
    }
    let path = sessions_file_path(root);
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<StoredSession>>(&s).ok())
        .unwrap_or_default()
}

fn persist_sessions(root: &str, sessions: &[StoredSession]) {
    if root.is_empty() {
        return;
    }
    if let Ok(json) = serde_json::to_string_pretty(sessions) {
        let _ = atomic_write_bytes(&sessions_file_path(root), json.as_bytes());
    }
}

fn detect_lan_ip() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    let addr = socket.local_addr().ok()?;
    let ip = addr.ip();
    if ip.is_loopback() {
        None
    } else {
        Some(ip.to_string())
    }
}

fn find_tailscale_binary() -> Option<PathBuf> {
    let mac_app_bin = PathBuf::from("/Applications/Tailscale.app/Contents/MacOS/Tailscale");
    if is_executable_file(&mac_app_bin) {
        return Some(mac_app_bin);
    }
    let path_env = augmented_path_env();
    for dir in std::env::split_paths(&path_env) {
        #[cfg(windows)]
        let cand = dir.join("tailscale.exe");
        #[cfg(not(windows))]
        let cand = dir.join("tailscale");
        if is_executable_file(&cand) {
            return Some(cand);
        }
    }
    None
}

fn detect_tailscale_status(port: u16) -> (Option<String>, bool) {
    let Some(bin) = find_tailscale_binary() else {
        return (None, false);
    };

    let out = Command::new(&bin)
        .args(["status", "--json"])
        .env("PATH", augmented_path_env())
        .output();
    let Ok(out) = out else {
        return (None, false);
    };
    if !out.status.success() {
        return (None, false);
    }
    let Ok(val) = serde_json::from_slice::<Value>(&out.stdout) else {
        return (None, false);
    };
    let dns = val["Self"]["DNSName"]
        .as_str()
        .map(|s| s.trim().trim_end_matches('.'))
        .unwrap_or("");
    if dns.is_empty() {
        return (None, false);
    }

    let url = format!("https://{}", dns);

    // Verify whether `tailscale serve status` actually maps `port` before advertising `tailscaleActive: true`
    let port_needle = format!(":{}", port);
    let active = Command::new(&bin)
        .args(["serve", "status", "--json"])
        .env("PATH", augmented_path_env())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| {
            let text = String::from_utf8_lossy(&o.stdout);
            text.contains(&port_needle)
        })
        .unwrap_or_else(|| {
            Command::new(&bin)
                .args(["serve", "status"])
                .env("PATH", augmented_path_env())
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).contains(&port_needle))
                .unwrap_or(false)
        });

    (Some(url), active)
}

fn extract_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name && !v.trim().is_empty() {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

fn is_forwarded_https(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .map(|p| p.trim().eq_ignore_ascii_case("https"))
        .unwrap_or(false)
}

fn client_rate_key(headers: &HeaderMap) -> String {
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xff.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
            return format!("ip:{}", first);
        }
    }
    if let Some(real_ip) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let ip = real_ip.trim();
        if !ip.is_empty() {
            return format!("ip:{}", ip);
        }
    }
    "ip:direct".to_string()
}

fn origin_matches_host(origin: &str, host: &str) -> bool {
    let stripped = origin
        .trim()
        .strip_prefix("https://")
        .or_else(|| origin.trim().strip_prefix("http://"))
        .unwrap_or(origin.trim());
    let origin_authority = stripped.split('/').next().unwrap_or("").trim();
    if origin_authority.is_empty() || host.trim().is_empty() {
        return false;
    }
    if origin_authority.eq_ignore_ascii_case(host.trim()) {
        return true;
    }
    // Allow matching when default port (:80 / :443) is omitted on one side
    fn normalize(a: &str) -> &str {
        a.strip_suffix(":80")
            .or_else(|| a.strip_suffix(":443"))
            .unwrap_or(a)
    }
    normalize(origin_authority).eq_ignore_ascii_case(normalize(host.trim()))
}

fn authenticate_request(
    mgr: &RemoteServerManager,
    headers: &HeaderMap,
) -> Result<(String, PairedDevice), (StatusCode, Json<Value>)> {
    let token = extract_cookie(headers, SESSION_COOKIE_NAME).ok_or_else(|| {
        (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Pairing required", "code": "UNAUTHORIZED" })),
        )
    })?;

    let token_hash = hash_token(&token);
    let mut guard = mgr.write_inner();
    let root = guard.root_path.clone();

    let found_idx = guard
        .sessions
        .iter()
        .position(|s| constant_time_eq(&s.token_hash, &token_hash));

    if let Some(idx) = found_idx {
        let now_str = Utc::now().to_rfc3339();
        guard.sessions[idx].last_seen_at = now_str.clone();
        let session = &guard.sessions[idx];
        let device = PairedDevice {
            id: session.id.clone(),
            label: session.label.clone(),
            user_agent: session.user_agent.clone(),
            created_at: session.created_at.clone(),
            last_seen_at: now_str,
        };

        // Avoid synchronous disk I/O on every request: flush at most once every 60s
        if guard.last_sessions_flush.elapsed().as_secs() >= SESSION_FLUSH_INTERVAL_SECS {
            persist_sessions(&root, &guard.sessions);
            guard.last_sessions_flush = Instant::now();
        }
        Ok((root, device))
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Session expired or revoked", "code": "UNAUTHORIZED" })),
        ))
    }
}

// ================= HTTP HANDLERS =================

async fn api_health() -> Json<Value> {
    Json(json!({
        "ok": true,
        "app": "Cadence",
        "version": env!("CARGO_PKG_VERSION"),
        "mode": "remote-companion"
    }))
}

async fn api_auth_session(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
) -> Json<Value> {
    match authenticate_request(&mgr, &headers) {
        Ok((_, device)) => Json(json!({ "authenticated": true, "device": device })),
        Err(_) => Json(json!({ "authenticated": false })),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairRequest {
    code: Option<String>,
    token: Option<String>,
    device_label: Option<String>,
}

fn check_rate_limit(bucket: &mut PairRateBucket, now: DateTime<Utc>) -> Option<i64> {
    if let Some(until) = bucket.locked_until {
        if until > now {
            return Some((until - now).num_seconds().max(1));
        }
        bucket.locked_until = None;
        bucket.failed_attempts.clear();
    }
    let window_start = now - Duration::seconds(PAIR_LOCKOUT_SECS);
    bucket.failed_attempts.retain(|t| *t > window_start);
    None
}

fn record_failed_pair(bucket: &mut PairRateBucket, now: DateTime<Utc>) -> Option<i64> {
    let window_start = now - Duration::seconds(PAIR_LOCKOUT_SECS);
    bucket.failed_attempts.retain(|t| *t > window_start);
    bucket.failed_attempts.push(now);
    if bucket.failed_attempts.len() >= MAX_PAIR_ATTEMPTS {
        let until = now + Duration::seconds(PAIR_LOCKOUT_SECS);
        bucket.locked_until = Some(until);
        return Some(PAIR_LOCKOUT_SECS);
    }
    None
}

async fn api_auth_pair(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(req): Json<PairRequest>,
) -> Response {
    let mut guard = mgr.write_inner();
    let now = Utc::now();
    let ip_key = client_rate_key(&headers);
    let global_key = "global".to_string();

    // Enforce lockout on both per-IP and global bucket
    for key in [&ip_key, &global_key] {
        let bucket = guard.pair_limits.entry(key.clone()).or_default();
        if let Some(retry_after) = check_rate_limit(bucket, now) {
            let mut resp = (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({
                    "error": format!("Too many failed pairing attempts. Locked out for {}s.", retry_after),
                    "code": "RATE_LIMITED",
                    "retryAfterSeconds": retry_after
                })),
            )
                .into_response();
            if let Ok(hv) = HeaderValue::from_str(&retry_after.to_string()) {
                resp.headers_mut().insert("retry-after", hv);
            }
            return resp;
        }
    }

    let ticket_ok = match guard.pairing.as_ref() {
        Some(ticket) if ticket.expires_at > now => {
            let code_match = req
                .code
                .as_deref()
                .map(|c| {
                    let clean = c.replace(['-', ' '], "");
                    constant_time_eq(&clean, &ticket.code)
                })
                .unwrap_or(false);
            let token_match = req
                .token
                .as_deref()
                .map(|t| constant_time_eq(t.trim(), &ticket.token))
                .unwrap_or(false);
            code_match || token_match
        }
        _ => false,
    };

    if !ticket_ok {
        let mut lockout_secs: Option<i64> = None;
        for key in [&ip_key, &global_key] {
            let bucket = guard.pair_limits.entry(key.clone()).or_default();
            if let Some(s) = record_failed_pair(bucket, now) {
                lockout_secs = Some(s);
            }
        }
        if let Some(retry_after) = lockout_secs {
            let mut resp = (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({
                    "error": "Too many failed pairing attempts. Try again in 5 minutes or regenerate the code on desktop.",
                    "code": "RATE_LIMITED",
                    "retryAfterSeconds": retry_after
                })),
            )
                .into_response();
            if let Ok(hv) = HeaderValue::from_str(&retry_after.to_string()) {
                resp.headers_mut().insert("retry-after", hv);
            }
            return resp;
        }
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Invalid or expired pairing code. Generate a fresh code on your desktop." })),
        )
            .into_response();
    }

    // Clear rate-limit counters on successful pairing
    guard.pair_limits.clear();

    let raw_session_token = generate_random_token(32);
    let ua = headers
        .get(USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("Remote Browser")
        .to_string();

    let default_label = infer_device_label(&ua);
    let label = req
        .device_label
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(default_label);

    let now_str = now.to_rfc3339();
    let session = StoredSession {
        id: format!("dev-{}", &generate_random_token(6)),
        token_hash: hash_token(&raw_session_token),
        label: label.clone(),
        user_agent: ua.chars().take(120).collect(),
        created_at: now_str.clone(),
        last_seen_at: now_str.clone(),
    };

    let device = PairedDevice {
        id: session.id.clone(),
        label: session.label.clone(),
        user_agent: session.user_agent.clone(),
        created_at: session.created_at.clone(),
        last_seen_at: session.last_seen_at.clone(),
    };

    guard.sessions.push(session);
    // Rotate one-time pairing ticket immediately after successful pair
    guard.pairing = Some(generate_pairing_ticket());
    let root = guard.root_path.clone();
    persist_sessions(&root, &guard.sessions);
    guard.last_sessions_flush = Instant::now();
    let app_opt = guard.app_handle.clone();
    drop(guard);

    if let Some(app) = app_opt {
        let _ = app.emit("cadence://remote-status-changed", json!({ "paired": true }));
    }

    let secure_attr = if is_forwarded_https(&headers) {
        "; Secure"
    } else {
        ""
    };
    let cookie_value = format!(
        "{}={}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000{}",
        SESSION_COOKIE_NAME, raw_session_token, secure_attr
    );

    let mut resp = Json(json!({
        "authenticated": true,
        "device": device
    }))
    .into_response();

    if let Ok(hv) = HeaderValue::from_str(&cookie_value) {
        resp.headers_mut().insert(SET_COOKIE, hv);
    }
    resp
}

async fn api_auth_logout(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
) -> Response {
    if let Some(token) = extract_cookie(&headers, SESSION_COOKIE_NAME) {
        let token_hash = hash_token(&token);
        let mut guard = mgr.write_inner();
        guard
            .sessions
            .retain(|s| !constant_time_eq(&s.token_hash, &token_hash));
        let root = guard.root_path.clone();
        persist_sessions(&root, &guard.sessions);
        guard.last_sessions_flush = Instant::now();
    }

    let secure_attr = if is_forwarded_https(&headers) {
        "; Secure"
    } else {
        ""
    };
    let mut resp = Json(json!({ "ok": true })).into_response();
    if let Ok(hv) = HeaderValue::from_str(&format!(
        "{}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0{}",
        SESSION_COOKIE_NAME, secure_attr
    )) {
        resp.headers_mut().insert(SET_COOKIE, hv);
    }
    resp
}

fn infer_device_label(ua: &str) -> String {
    let lower = ua.to_lowercase();
    if lower.contains("iphone") {
        "iPhone".into()
    } else if lower.contains("ipad") {
        "iPad".into()
    } else if lower.contains("android") {
        "Android Phone".into()
    } else if lower.contains("macintosh") || lower.contains("mac os") {
        "Mac Browser".into()
    } else if lower.contains("windows") {
        "Windows Browser".into()
    } else if lower.contains("linux") {
        "Linux Browser".into()
    } else {
        "Companion Browser".into()
    }
}

async fn api_get_workspace(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, _) = authenticate_request(&mgr, &headers)?;
    let snapshot = list_workspace_files(root.clone()).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;

    let mut folders = Vec::new();
    let mut documents = Vec::new();

    for entry in snapshot.entries {
        if entry.is_dir {
            folders.push(entry.path);
        } else {
            let content = read_document(root.clone(), entry.path.clone()).unwrap_or_default();
            let rev = content_rev(&content);
            documents.push(json!({
                "path": entry.path,
                "name": entry.name,
                "updatedAt": entry.updated_at,
                "content": content,
                "rev": rev
            }));
        }
    }

    Ok(Json(json!({
        "root": snapshot.root,
        "folders": folders,
        "documents": documents,
        "sidecarMeta": snapshot.sidecar_meta
    })))
}

#[derive(Deserialize)]
struct DocQuery {
    path: String,
}

async fn api_get_doc(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Query(query): Query<DocQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, _) = authenticate_request(&mgr, &headers)?;
    let content = read_document(root, query.path.clone()).map_err(|e| {
        (StatusCode::NOT_FOUND, Json(json!({ "error": e })))
    })?;
    let rev = content_rev(&content);
    Ok(Json(json!({
        "path": query.path,
        "content": content,
        "rev": rev
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PutDocBody {
    path: String,
    content: String,
    base_rev: Option<String>,
    #[serde(default)]
    force: bool,
}

async fn api_put_doc(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<PutDocBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, device) = authenticate_request(&mgr, &headers)?;

    let target_path = resolve_safe_path(Path::new(&root), &body.path).map_err(|e| {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": e })))
    })?;

    // Conflict-safe optimistic revision check: enforce baseRev whenever overwriting an existing file
    if target_path.exists() && !body.force {
        if let Ok(current_disk) = fs::read_to_string(&target_path) {
            let disk_rev = content_rev(&current_disk);
            let rev_matches = body
                .base_rev
                .as_deref()
                .map(|expected| constant_time_eq(expected.trim(), &disk_rev))
                .unwrap_or(false);

            if !rev_matches && current_disk != body.content {
                let _ = create_local_snapshot(
                    root.clone(),
                    body.path.clone(),
                    format!("Conflict Safety Copy ({})", device.label),
                    body.content.clone(),
                );
                return Err((
                    StatusCode::CONFLICT,
                    Json(json!({
                        "error": "conflict",
                        "message": "Document was updated on desktop or another device. Your version was saved to Draft History.",
                        "code": "CONFLICT",
                        "serverContent": current_disk,
                        "serverRev": disk_rev
                    })),
                ));
            }
        }
    }

    write_document(root, body.path.clone(), body.content.clone()).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;

    let new_rev = content_rev(&body.content);
    let event = json!({
        "type": "doc-updated",
        "path": body.path,
        "rev": new_rev,
        "source": device.label
    })
    .to_string();
    mgr.broadcast_ws_event(event);

    mgr.emit_desktop_event(
        "cadence://remote-change",
        json!({ "path": body.path, "kind": "doc", "source": device.label }),
    );

    Ok(Json(json!({ "ok": true, "rev": new_rev })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PathBody {
    path: String,
}

async fn api_create_folder(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<PathBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, device) = authenticate_request(&mgr, &headers)?;
    create_folder(root, body.path.clone()).map_err(|e| {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": e })))
    })?;
    mgr.broadcast_ws_event(
        json!({
            "type": "workspace-changed",
            "path": body.path,
            "kind": "folder",
            "source": device.label
        })
        .to_string(),
    );
    mgr.emit_desktop_event(
        "cadence://remote-change",
        json!({
            "path": body.path,
            "kind": "folder",
            "action": "create",
            "source": device.label
        }),
    );
    Ok(Json(json!({ "ok": true })))
}

async fn api_delete_entry(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<PathBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, device) = authenticate_request(&mgr, &headers)?;
    let trashed = delete_entry(root, body.path.clone()).map_err(|e| {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": e })))
    })?;
    mgr.broadcast_ws_event(
        json!({
            "type": "workspace-changed",
            "path": body.path,
            "kind": "delete",
            "source": device.label
        })
        .to_string(),
    );
    mgr.emit_desktop_event(
        "cadence://remote-change",
        json!({
            "path": body.path,
            "kind": "entry",
            "action": "delete",
            "source": device.label
        }),
    );
    Ok(Json(json!({ "ok": true, "trashed": trashed })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenameBody {
    #[serde(alias = "oldRel")]
    old_path: String,
    #[serde(alias = "newRel")]
    new_path: String,
}

async fn api_rename_entry(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<RenameBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, device) = authenticate_request(&mgr, &headers)?;
    rename_entry(root, body.old_path.clone(), body.new_path.clone()).map_err(|e| {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": e })))
    })?;
    mgr.broadcast_ws_event(
        json!({
            "type": "workspace-changed",
            "oldPath": body.old_path,
            "path": body.new_path,
            "kind": "rename",
            "source": device.label
        })
        .to_string(),
    );
    mgr.emit_desktop_event(
        "cadence://remote-change",
        json!({
            "oldPath": body.old_path,
            "path": body.new_path,
            "kind": "entry",
            "action": "rename",
            "source": device.label
        }),
    );
    Ok(Json(json!({ "ok": true, "path": body.new_path })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveAssetBody {
    #[serde(alias = "filename", alias = "path")]
    rel_path: String,
    data_base64: String,
}

async fn api_save_asset(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<SaveAssetBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, device) = authenticate_request(&mgr, &headers)?;
    let saved = save_workspace_asset(root, body.rel_path, body.data_base64).map_err(|e| {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": e })))
    })?;
    mgr.broadcast_ws_event(
        json!({
            "type": "workspace-changed",
            "path": saved.rel_path,
            "kind": "asset",
            "source": device.label
        })
        .to_string(),
    );
    mgr.emit_desktop_event(
        "cadence://remote-change",
        json!({
            "path": saved.rel_path,
            "kind": "asset",
            "source": device.label
        }),
    );
    Ok(Json(json!({ "ok": true, "asset": saved })))
}

#[derive(Deserialize)]
struct AssetQuery {
    path: String,
    #[serde(default)]
    raw: Option<String>,
}

async fn api_get_asset(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Query(query): Query<AssetQuery>,
) -> Response {
    let (root, _) = match authenticate_request(&mgr, &headers) {
        Ok(v) => v,
        Err(err_resp) => return err_resp.into_response(),
    };
    let asset = match read_workspace_asset(root, query.path) {
        Ok(a) => a,
        Err(e) => {
            return (StatusCode::NOT_FOUND, Json(json!({ "error": e }))).into_response();
        }
    };

    if matches!(query.raw.as_deref(), Some("1") | Some("true")) {
        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&asset.data_base64) {
            return (
                StatusCode::OK,
                [(CONTENT_TYPE, asset.mime_type)],
                bytes,
            )
                .into_response();
        }
    }

    Json(json!(asset)).into_response()
}

async fn api_list_trash(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, _) = authenticate_request(&mgr, &headers)?;
    let entries = list_trash(root).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;
    Ok(Json(json!({ "entries": entries })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestoreTrashBody {
    trash_id: String,
    target_rel_path: Option<String>,
}

async fn api_restore_trash(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<RestoreTrashBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, device) = authenticate_request(&mgr, &headers)?;
    let restored = restore_trashed_entry(root, body.trash_id, body.target_rel_path).map_err(|e| {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": e })))
    })?;
    mgr.broadcast_ws_event(
        json!({
            "type": "workspace-changed",
            "path": restored,
            "kind": "restore",
            "source": device.label
        })
        .to_string(),
    );
    mgr.emit_desktop_event(
        "cadence://remote-change",
        json!({
            "path": restored,
            "kind": "entry",
            "action": "restore",
            "source": device.label
        }),
    );
    Ok(Json(json!({ "ok": true, "path": restored })))
}

async fn api_git_status(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, _) = authenticate_request(&mgr, &headers)?;
    let status = git_workspace_status(root).await.map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;
    Ok(Json(json!(status)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QuickCaptureBody {
    text: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    target_path: Option<String>,
    #[serde(default)]
    tags: Option<Vec<String>>,
}

async fn api_quick_capture(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<QuickCaptureBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, device) = authenticate_request(&mgr, &headers)?;
    let trimmed = body.text.trim();
    if trimmed.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Capture text must not be empty." })),
        ));
    }

    let rel_path = body
        .target_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Notes/Inbox.md")
        .to_string();

    let target = resolve_safe_path(Path::new(&root), &rel_path).map_err(|e| {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": e })))
    })?;

    let existing = fs::read_to_string(&target)
        .unwrap_or_else(|_| "# Inbox\n\nQuick captures from mobile and desktop.\n".to_string());

    let stamp = Utc::now().format("%Y-%m-%d %H:%M UTC");
    let heading = match body.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(t) => format!("### {} — {}", stamp, t),
        None => format!("### {} ({})", stamp, device.label),
    };
    let tag_line = body
        .tags
        .as_ref()
        .map(|list| {
            list.iter()
                .map(|t| t.trim().trim_start_matches('#'))
                .filter(|t| !t.is_empty())
                .map(|t| format!("#{}", t))
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|s| !s.is_empty())
        .map(|s| format!("\n\n{}", s))
        .unwrap_or_default();

    let mut next_content = existing.trim_end().to_string();
    next_content.push_str(&format!("\n\n{}\n\n{}{}\n", heading, trimmed, tag_line));

    write_document(root, rel_path.clone(), next_content.clone()).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;

    let new_rev = content_rev(&next_content);
    mgr.broadcast_ws_event(
        json!({
            "type": "doc-updated",
            "path": rel_path,
            "rev": new_rev,
            "source": device.label
        })
        .to_string(),
    );
    mgr.emit_desktop_event(
        "cadence://remote-change",
        json!({
            "path": rel_path,
            "kind": "capture",
            "source": device.label
        }),
    );

    Ok(Json(json!({
        "ok": true,
        "path": rel_path,
        "rev": new_rev
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MetaBody {
    json_content: String,
    base_rev: Option<String>,
}

async fn api_put_meta(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<MetaBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, device) = authenticate_request(&mgr, &headers)?;

    if let Some(expected_rev) = body.base_rev.as_deref() {
        let meta_path = Path::new(&root).join(".cadence").join("meta.json");
        if let Ok(current_meta) = fs::read_to_string(&meta_path) {
            let disk_rev = content_rev(&current_meta);
            if !constant_time_eq(expected_rev.trim(), &disk_rev) && current_meta != body.json_content
            {
                return Err((
                    StatusCode::CONFLICT,
                    Json(json!({
                        "error": "conflict",
                        "code": "CONFLICT",
                        "serverContent": current_meta,
                        "serverRev": disk_rev
                    })),
                ));
            }
        }
    }

    let new_rev = content_rev(&body.json_content);
    write_sidecar_meta(root, body.json_content).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;
    mgr.broadcast_ws_event(
        json!({
            "type": "meta-updated",
            "rev": new_rev,
            "source": device.label
        })
        .to_string(),
    );
    mgr.emit_desktop_event(
        "cadence://remote-change",
        json!({
            "path": ".cadence/meta.json",
            "kind": "meta",
            "source": device.label
        }),
    );
    Ok(Json(json!({ "ok": true, "rev": new_rev })))
}

#[derive(Deserialize)]
struct SnapshotsQuery {
    path: String,
}

async fn api_list_snapshots(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Query(query): Query<SnapshotsQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, _) = authenticate_request(&mgr, &headers)?;
    let list = list_local_snapshots(root, query.path).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;
    Ok(Json(json!({ "snapshots": list })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateSnapshotBody {
    path: String,
    label: String,
    content: String,
}

async fn api_create_snapshot(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<CreateSnapshotBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, _) = authenticate_request(&mgr, &headers)?;
    let snap = create_local_snapshot(root, body.path, body.label, body.content).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;
    Ok(Json(json!(snap)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteAiBody {
    system_prompt: String,
    user_prompt: String,
    temperature: Option<f32>,
    max_tokens: Option<u32>,
}

async fn api_ai_complete(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<RemoteAiBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (_, _) = authenticate_request(&mgr, &headers)?;

    let bridge = mgr
        .read_inner()
        .ai_bridge
        .clone()
        .filter(|b| {
            if !provider_requires_explicit_key(&b.provider) {
                return true;
            }
            resolve_api_key(&b.provider, &b.api_key)
                .ok()
                .flatten()
                .is_some()
        })
        .ok_or_else(|| {
            (
                StatusCode::PRECONDITION_FAILED,
                Json(json!({
                    "error": "No AI provider configured on your desktop Cadence app. Select a detected CLI, OpenRouter, Ollama, or API key in desktop Settings."
                })),
            )
        })?;

    let res = ai_complete(AiRequest {
        provider: bridge.provider,
        api_key: bridge.api_key,
        model: bridge.model,
        system_prompt: body.system_prompt,
        user_prompt: body.user_prompt,
        temperature: body.temperature.or(Some(bridge.temperature)),
        max_tokens: body.max_tokens,
        cli_path: bridge.cli_path,
        base_url: bridge.base_url,
    })
    .await
    .map_err(|e| (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))))?;

    Ok(Json(json!(res)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemotePublishBody {
    provider: String,
    title: String,
    html: Option<String>,
    content: Option<String>,
    site_url: Option<String>,
    username: Option<String>,
    repo: Option<String>,
    branch: Option<String>,
    file_path: Option<String>,
    commit_message: Option<String>,
    open_pr: Option<bool>,
    folder_name: Option<String>,
    tags: Option<Vec<String>>,
    status: Option<String>,
    existing_id: Option<String>,
}

async fn api_publish(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<RemotePublishBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (_, _) = authenticate_request(&mgr, &headers)?;
    let status = body.status.unwrap_or_else(|| "draft".to_string());

    let res = match body.provider.as_str() {
        "ghost" => {
            publish_to_ghost(
                body.site_url.unwrap_or_default(),
                None,
                body.title,
                body.html.unwrap_or_default(),
                body.tags.unwrap_or_default(),
                status,
                body.existing_id,
            )
            .await
        }
        "github" => {
            publish_to_github(
                body.repo.unwrap_or_default(),
                body.branch.unwrap_or_else(|| "main".into()),
                body.file_path.unwrap_or_default(),
                body.content.unwrap_or_default(),
                body.commit_message
                    .unwrap_or_else(|| format!("Publish {}", body.title)),
                body.open_pr.unwrap_or(false),
                None,
                body.existing_id,
            )
            .await
        }
        "google" => {
            publish_to_google_docs(
                body.title,
                body.html.unwrap_or_default(),
                body.folder_name,
                body.existing_id,
            )
            .await
        }
        "wordpress" => {
            publish_to_wordpress(
                body.site_url.unwrap_or_default(),
                body.username.unwrap_or_default(),
                None,
                body.title,
                body.html.unwrap_or_default(),
                status,
                body.existing_id,
                body.tags,
            )
            .await
        }
        other => Err(format!("Unsupported publish provider: {}", other)),
    }
    .map_err(|e| (StatusCode::BAD_GATEWAY, Json(json!({ "error": e }))))?;

    Ok(Json(json!(res)))
}

async fn api_ws(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    // Validate Origin matches Host when Origin header is present (prevents CSWSH)
    if let Some(origin_val) = headers.get(ORIGIN).and_then(|v| v.to_str().ok()) {
        let host_val = headers
            .get("x-forwarded-host")
            .or_else(|| headers.get(HOST))
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if !origin_matches_host(origin_val, host_val) {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "WebSocket Origin mismatch." })),
            )
                .into_response();
        }
    }

    let (_, device) = match authenticate_request(&mgr, &headers) {
        Ok(v) => v,
        Err(_) => return StatusCode::UNAUTHORIZED.into_response(),
    };
    ws.on_upgrade(move |socket| handle_ws_socket(mgr, device, socket))
}

async fn handle_ws_socket(mgr: RemoteServerManager, device: PairedDevice, mut socket: WebSocket) {
    let client_id = mgr.next_client_id.fetch_add(1, Ordering::Relaxed);
    mgr.connected_clients.fetch_add(1, Ordering::Relaxed);
    mgr.emit_desktop_event(
        "cadence://remote-status-changed",
        json!({ "connectedClients": mgr.connected_clients.load(Ordering::Relaxed) }),
    );

    let mut rx = mgr.ws_tx.subscribe();

    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Ok(item) => {
                        // Do not echo a client's own frame back to itself
                        if item.sender_id == client_id {
                            continue;
                        }
                        if socket.send(Message::Text(item.payload.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(val) = serde_json::from_str::<Value>(&text) {
                            match val["type"].as_str() {
                                Some("teleprompter-sync") => {
                                    let state = val.get("state").cloned().unwrap_or(Value::Null);
                                    let outbound = json!({
                                        "type": "teleprompter-sync",
                                        "state": state,
                                        "source": device.label
                                    });
                                    let _ = mgr.ws_tx.send(WsBroadcastItem {
                                        sender_id: client_id,
                                        payload: outbound.to_string(),
                                    });
                                    mgr.emit_desktop_event("cadence://teleprompter-sync", outbound);
                                }
                                Some("ping") => {
                                    let pong = json!({
                                        "type": "pong",
                                        "ts": Utc::now().timestamp_millis()
                                    })
                                    .to_string();
                                    let _ = socket.send(Message::Text(pong.into())).await;
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(Message::Ping(p))) => {
                        let _ = socket.send(Message::Pong(p)).await;
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }

    mgr.connected_clients.fetch_sub(1, Ordering::Relaxed);
    mgr.emit_desktop_event(
        "cadence://remote-status-changed",
        json!({ "connectedClients": mgr.connected_clients.load(Ordering::Relaxed) }),
    );
}

async fn serve_embedded_spa(uri: Uri) -> Response {
    let raw_path = uri.path().trim_start_matches('/');
    let path = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };

    if let Some(asset) = EmbeddedFrontend::get(path) {
        let mime = mime_guess::from_path(path).first_or_octet_stream();
        return (
            StatusCode::OK,
            [(CONTENT_TYPE, mime.as_ref().to_string())],
            asset.data.into_owned(),
        )
            .into_response();
    }

    if let Some(index) = EmbeddedFrontend::get("index.html") {
        return (
            StatusCode::OK,
            [(CONTENT_TYPE, "text/html; charset=utf-8".to_string())],
            index.data.into_owned(),
        )
            .into_response();
    }

    (
        StatusCode::NOT_FOUND,
        "Cadence web assets not built yet. Run `npm run build` first.",
    )
        .into_response()
}

// ================= TAURI DESKTOP COMMANDS =================

#[tauri::command]
pub async fn remote_start_server(
    app: AppHandle,
    state: tauri::State<'_, RemoteServerManager>,
    root: String,
    bind_mode: String,
    port: u16,
) -> Result<RemoteServerStatus, String> {
    let mgr = state.inner().clone();
    let mode = if bind_mode == "loopback" {
        "loopback"
    } else {
        "lan"
    };
    let bind_ip = if mode == "loopback" {
        "127.0.0.1"
    } else {
        "0.0.0.0"
    };
    let addr_str = format!("{}:{}", bind_ip, port);
    let addr: SocketAddr = addr_str
        .parse()
        .map_err(|e| format!("Invalid bind address {}: {}", addr_str, e))?;

    {
        let mut guard = mgr.write_inner();
        if let Some(tx) = guard.shutdown_tx.take() {
            let _ = tx.send(());
        }
        guard.running = false;
    }

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Could not bind port {}: {}", port, e))?;

    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    let sessions = load_sessions(&root);

    {
        let mut guard = mgr.write_inner();
        guard.running = true;
        guard.bind_mode = mode.to_string();
        guard.port = port;
        guard.root_path = root;
        guard.shutdown_tx = Some(shutdown_tx);
        guard.sessions = sessions;
        guard.last_sessions_flush = Instant::now();
        guard.app_handle = Some(app);
        if guard.pairing.is_none() {
            guard.pairing = Some(generate_pairing_ticket());
        }
    }

    let router = mgr.build_router();
    let mgr_for_task = mgr.clone();

    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = shutdown_rx.await;
            })
            .await;
        let mut guard = mgr_for_task.write_inner();
        guard.running = false;
    });

    Ok(mgr.snapshot_status())
}

#[tauri::command]
pub async fn remote_stop_server(
    state: tauri::State<'_, RemoteServerManager>,
) -> Result<RemoteServerStatus, String> {
    let mgr = state.inner();
    {
        let mut guard = mgr.write_inner();
        if let Some(tx) = guard.shutdown_tx.take() {
            let _ = tx.send(());
        }
        guard.running = false;
    }
    Ok(mgr.snapshot_status())
}

#[tauri::command]
pub fn remote_get_status(
    state: tauri::State<'_, RemoteServerManager>,
) -> Result<RemoteServerStatus, String> {
    Ok(state.inner().snapshot_status())
}

#[tauri::command]
pub fn remote_regenerate_pairing(
    state: tauri::State<'_, RemoteServerManager>,
) -> Result<RemoteServerStatus, String> {
    {
        let mut guard = state.inner().write_inner();
        guard.pairing = Some(generate_pairing_ticket());
        guard.pair_limits.clear();
    }
    Ok(state.inner().snapshot_status())
}

#[tauri::command]
pub fn remote_revoke_device(
    state: tauri::State<'_, RemoteServerManager>,
    device_id: String,
) -> Result<RemoteServerStatus, String> {
    {
        let mut guard = state.inner().write_inner();
        guard.sessions.retain(|s| s.id != device_id);
        let root = guard.root_path.clone();
        persist_sessions(&root, &guard.sessions);
        guard.last_sessions_flush = Instant::now();
    }
    Ok(state.inner().snapshot_status())
}

#[tauri::command]
pub fn remote_revoke_all_devices(
    state: tauri::State<'_, RemoteServerManager>,
) -> Result<RemoteServerStatus, String> {
    {
        let mut guard = state.inner().write_inner();
        guard.sessions.clear();
        let root = guard.root_path.clone();
        persist_sessions(&root, &guard.sessions);
        guard.last_sessions_flush = Instant::now();
    }
    Ok(state.inner().snapshot_status())
}

#[tauri::command]
pub fn remote_sync_ai_bridge(
    state: tauri::State<'_, RemoteServerManager>,
    provider: String,
    model: String,
    api_key: String,
    temperature: f32,
    cli_path: Option<String>,
    base_url: Option<String>,
) -> Result<(), String> {
    let mut guard = state.inner().write_inner();
    guard.ai_bridge = Some(DesktopAiBridge {
        provider,
        model,
        api_key,
        temperature,
        cli_path,
        base_url,
    });
    Ok(())
}

#[tauri::command]
pub fn remote_notify_desktop_save(
    state: tauri::State<'_, RemoteServerManager>,
    path: String,
    content: String,
) -> Result<(), String> {
    let rev = content_rev(&content);
    state.inner().broadcast_ws_event(
        json!({
            "type": "doc-updated",
            "path": path,
            "rev": rev,
            "source": "Desktop"
        })
        .to_string(),
    );
    Ok(())
}

#[tauri::command]
pub fn broadcast_teleprompter_state(
    state: tauri::State<'_, RemoteServerManager>,
    teleprompter_state: Value,
) -> Result<(), String> {
    state.inner().broadcast_ws_event(
        json!({
            "type": "teleprompter-sync",
            "state": teleprompter_state,
            "source": "Desktop"
        })
        .to_string(),
    );
    Ok(())
}

#[tauri::command]
pub fn set_window_content_protected(
    window: tauri::WebviewWindow,
    protected: bool,
) -> Result<(), String> {
    window
        .set_content_protected(protected)
        .map_err(|e| format!("Failed to set window content protection: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[tokio::test]
    async fn companion_server_auth_pairing_rate_limit_and_conflict_safety() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis();
        let tmp_root = std::env::temp_dir().join(format!("cadence-remote-test-{}", ts));
        fs::create_dir_all(tmp_root.join("Essays")).unwrap();
        fs::write(
            tmp_root.join("Essays").join("Note.md"),
            "# Hello\n\nInitial line.",
        )
        .unwrap();

        let mgr = RemoteServerManager::new();
        let code = {
            let mut guard = mgr.write_inner();
            guard.root_path = tmp_root.to_string_lossy().to_string();
            let ticket = generate_pairing_ticket();
            let c = ticket.code.clone();
            guard.pairing = Some(ticket);
            c
        };

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let router = mgr.build_router();
        let (tx, rx) = oneshot::channel::<()>();

        let server_task = tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async {
                    let _ = rx.await;
                })
                .await;
        });

        let base = format!("http://127.0.0.1:{}", port);
        let client = reqwest::Client::new();

        // 1. Health reports real Cargo package version
        let health: Value = client
            .get(format!("{}/api/health", base))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(health["version"].as_str(), Some(env!("CARGO_PKG_VERSION")));

        // 2. Unauthenticated workspace access is rejected
        let unauth = client
            .get(format!("{}/api/workspace", base))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

        // 3. Wrong pairing code fails
        let bad_pair = client
            .post(format!("{}/api/auth/pair", base))
            .json(&json!({ "code": "000000" }))
            .send()
            .await
            .unwrap();
        assert_eq!(bad_pair.status(), reqwest::StatusCode::UNAUTHORIZED);

        // 4. Valid pairing code returns HttpOnly session cookie (and Secure when X-Forwarded-Proto: https)
        let pair_res = client
            .post(format!("{}/api/auth/pair", base))
            .header("x-forwarded-proto", "https")
            .json(&json!({ "code": code, "deviceLabel": "Test iPhone" }))
            .send()
            .await
            .unwrap();
        assert_eq!(pair_res.status(), reqwest::StatusCode::OK);
        let set_cookie = pair_res
            .headers()
            .get(SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("Secure"));
        let cookie_pair = set_cookie.split(';').next().unwrap().to_string();

        // 5. Authenticated GET /api/workspace succeeds and exposes rev
        let ws_res = client
            .get(format!("{}/api/workspace", base))
            .header(COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap();
        assert_eq!(ws_res.status(), reqwest::StatusCode::OK);
        let ws_json: Value = ws_res.json().await.unwrap();
        let doc = &ws_json["documents"][0];
        let rev1 = doc["rev"].as_str().unwrap().to_string();

        // 6. PUT with matching baseRev succeeds
        let put_ok = client
            .put(format!("{}/api/workspace/doc", base))
            .header(COOKIE, &cookie_pair)
            .json(&json!({
                "path": "Essays/Note.md",
                "content": "# Hello\n\nEdited from phone.",
                "baseRev": rev1
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(put_ok.status(), reqwest::StatusCode::OK);

        // 7. PUT with stale baseRev returns 409 Conflict and auto-snapshots
        let put_conflict = client
            .put(format!("{}/api/workspace/doc", base))
            .header(COOKIE, &cookie_pair)
            .json(&json!({
                "path": "Essays/Note.md",
                "content": "# Hello\n\nStale overwrite attempt.",
                "baseRev": rev1
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(put_conflict.status(), reqwest::StatusCode::CONFLICT);
        let conflict_json: Value = put_conflict.json().await.unwrap();
        assert_eq!(conflict_json["error"].as_str(), Some("conflict"));
        assert!(conflict_json["serverRev"].as_str().is_some());

        let snaps = list_local_snapshots(
            tmp_root.to_string_lossy().to_string(),
            "Essays/Note.md".into(),
        )
        .unwrap();
        assert_eq!(snaps.len(), 1);

        // 8. Quick capture appends to Notes/Inbox.md
        let cap_res = client
            .post(format!("{}/api/capture", base))
            .header(COOKIE, &cookie_pair)
            .json(&json!({ "text": "Great line of dialogue for Act 2." }))
            .send()
            .await
            .unwrap();
        assert_eq!(cap_res.status(), reqwest::StatusCode::OK);
        let inbox_text = fs::read_to_string(tmp_root.join("Notes/Inbox.md")).unwrap();
        assert!(inbox_text.contains("Great line of dialogue for Act 2."));

        // 9. 5 failed pairing attempts trigger 429 lockout
        for i in 0..5 {
            let r = client
                .post(format!("{}/api/auth/pair", base))
                .json(&json!({ "code": "999999" }))
                .send()
                .await
                .unwrap();
            if i < 4 {
                assert_eq!(r.status(), reqwest::StatusCode::UNAUTHORIZED);
            } else {
                assert_eq!(r.status(), reqwest::StatusCode::TOO_MANY_REQUESTS);
            }
        }

        // 10. Revoking session invalidates cookie immediately
        {
            let mut guard = mgr.write_inner();
            guard.sessions.clear();
        }
        let after_revoke = client
            .get(format!("{}/api/workspace", base))
            .header(COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap();
        assert_eq!(after_revoke.status(), reqwest::StatusCode::UNAUTHORIZED);

        let _ = tx.send(());
        let _ = server_task.await;
        let _ = fs::remove_dir_all(tmp_root);
    }

    #[test]
    fn validates_websocket_origin_against_host() {
        assert!(origin_matches_host("http://127.0.0.1:4789", "127.0.0.1:4789"));
        assert!(origin_matches_host("https://my-mac.ts.net", "my-mac.ts.net"));
        assert!(!origin_matches_host("https://evil.example.com", "127.0.0.1:4789"));
    }
}

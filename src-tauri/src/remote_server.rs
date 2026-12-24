use crate::ai::{ai_complete, provider_requires_explicit_key, AiRequest};
use crate::backup::{create_local_snapshot, list_local_snapshots};
use crate::publish::{
    publish_to_ghost, publish_to_github, publish_to_google_docs, publish_to_wordpress,
};
use crate::workspace::{
    create_folder, delete_entry, list_workspace_files, read_document, resolve_safe_path,
    write_document, write_sidecar_meta,
};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::header::{CONTENT_TYPE, COOKIE, SET_COOKIE, USER_AGENT};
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
use std::fs;
use std::net::{SocketAddr, UdpSocket};
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use tauri::{AppHandle, Emitter};
use tokio::sync::{broadcast, oneshot};

#[derive(Embed)]
#[folder = "../dist/"]
struct EmbeddedFrontend;

const SESSION_COOKIE_NAME: &str = "cadence_session";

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
    sessions: Vec<StoredSession>,
    ai_bridge: Option<DesktopAiBridge>,
    app_handle: Option<AppHandle>,
}

#[derive(Clone)]
pub struct RemoteServerManager {
    inner: Arc<RwLock<ServerInner>>,
    ws_tx: broadcast::Sender<String>,
    connected_clients: Arc<AtomicUsize>,
}

impl RemoteServerManager {
    pub fn new() -> Self {
        let (ws_tx, _) = broadcast::channel(64);
        Self {
            inner: Arc::new(RwLock::new(ServerInner {
                running: false,
                bind_mode: "lan".to_string(),
                port: 4789,
                root_path: String::new(),
                shutdown_tx: None,
                pairing: None,
                sessions: Vec::new(),
                ai_bridge: None,
                app_handle: None,
            })),
            ws_tx,
            connected_clients: Arc::new(AtomicUsize::new(0)),
        }
    }

    pub fn snapshot_status(&self) -> RemoteServerStatus {
        let guard = self.inner.read().expect("remote server state poisoned");
        let port = guard.port;
        let bind_mode = guard.bind_mode.clone();
        let local_url = format!("http://127.0.0.1:{}", port);
        let lan_url = if bind_mode == "lan" {
            detect_lan_ip().map(|ip| format!("http://{}:{}", ip, port))
        } else {
            None
        };
        let tailscale_url = detect_tailscale_https_url();
        let tailscale_command = format!("tailscale serve --bg {}", port);

        let now = Utc::now();
        let valid_pairing = guard
            .pairing
            .as_ref()
            .filter(|t| t.expires_at > now);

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
            .route("/api/workspace/doc", put(api_put_doc))
            .route("/api/workspace/folder", post(api_create_folder))
            .route("/api/workspace/entry", delete(api_delete_entry))
            .route("/api/workspace/meta", put(api_put_meta))
            .route("/api/snapshots", get(api_list_snapshots).post(api_create_snapshot))
            .route("/api/ai/complete", post(api_ai_complete))
            .route("/api/publish", post(api_publish))
            .route("/api/ws", get(api_ws))
            .fallback(serve_embedded_spa)
            .with_state(self.clone())
    }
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

fn sessions_file_path(root: &str) -> std::path::PathBuf {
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
    let dir = Path::new(root).join(".cadence");
    let _ = fs::create_dir_all(&dir);
    if let Ok(json) = serde_json::to_string_pretty(sessions) {
        let _ = fs::write(sessions_file_path(root), json);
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

fn detect_tailscale_https_url() -> Option<String> {
    let out = Command::new("tailscale")
        .args(["status", "--json"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let val: Value = serde_json::from_slice(&out.stdout).ok()?;
    let dns = val["Self"]["DNSName"].as_str()?.trim().trim_end_matches('.');
    if dns.is_empty() {
        None
    } else {
        Some(format!("https://{}", dns))
    }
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
    let mut guard = mgr.inner.write().expect("remote server lock poisoned");
    let root = guard.root_path.clone();

    if let Some(session) = guard.sessions.iter_mut().find(|s| s.token_hash == token_hash) {
        session.last_seen_at = Utc::now().to_rfc3339();
        let device = PairedDevice {
            id: session.id.clone(),
            label: session.label.clone(),
            user_agent: session.user_agent.clone(),
            created_at: session.created_at.clone(),
            last_seen_at: session.last_seen_at.clone(),
        };
        persist_sessions(&root, &guard.sessions);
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
        "version": "1.1.0",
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

async fn api_auth_pair(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(req): Json<PairRequest>,
) -> Response {
    let mut guard = mgr.inner.write().expect("remote server lock poisoned");
    let now = Utc::now();

    let ticket_ok = match guard.pairing.as_ref() {
        Some(ticket) if ticket.expires_at > now => {
            let code_match = req
                .code
                .as_deref()
                .map(|c| c.replace(['-', ' '], "") == ticket.code)
                .unwrap_or(false);
            let token_match = req
                .token
                .as_deref()
                .map(|t| t.trim() == ticket.token)
                .unwrap_or(false);
            code_match || token_match
        }
        _ => false,
    };

    if !ticket_ok {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Invalid or expired pairing code. Generate a fresh code on your desktop." })),
        )
            .into_response();
    }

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

    let cookie_value = format!(
        "{}={}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000",
        SESSION_COOKIE_NAME, raw_session_token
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
        let mut guard = mgr.inner.write().expect("remote server lock poisoned");
        guard.sessions.retain(|s| s.token_hash != token_hash);
        let root = guard.root_path.clone();
        persist_sessions(&root, &guard.sessions);
    }

    let mut resp = Json(json!({ "ok": true })).into_response();
    if let Ok(hv) = HeaderValue::from_str(&format!(
        "{}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
        SESSION_COOKIE_NAME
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
#[serde(rename_all = "camelCase")]
struct PutDocBody {
    path: String,
    content: String,
    base_rev: Option<String>,
}

async fn api_put_doc(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<PutDocBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, device) = authenticate_request(&mgr, &headers)?;

    // Conflict-safe optimistic revision check
    let target_path = resolve_safe_path(Path::new(&root), &body.path).map_err(|e| {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": e })))
    })?;

    if target_path.exists() {
        if let Some(expected_rev) = body.base_rev.as_deref() {
            if let Ok(current_disk) = fs::read_to_string(&target_path) {
                let disk_rev = content_rev(&current_disk);
                if disk_rev != expected_rev && current_disk != body.content {
                    // Auto-preserve incoming remote draft in local snapshots before rejecting
                    let _ = create_local_snapshot(
                        root.clone(),
                        body.path.clone(),
                        format!("Conflict Safety Copy ({})", device.label),
                        body.content.clone(),
                    );
                    return Err((
                        StatusCode::CONFLICT,
                        Json(json!({
                            "error": "Document was updated on desktop or another device. Your version was saved to Draft History.",
                            "code": "CONFLICT",
                            "serverContent": current_disk,
                            "serverRev": disk_rev
                        })),
                    ));
                }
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
    let _ = mgr.ws_tx.send(event);

    if let Some(app) = mgr.inner.read().ok().and_then(|g| g.app_handle.clone()) {
        let _ = app.emit(
            "cadence://remote-change",
            json!({ "path": body.path, "source": device.label }),
        );
    }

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
    let (root, _) = authenticate_request(&mgr, &headers)?;
    create_folder(root, body.path.clone()).map_err(|e| {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": e })))
    })?;
    let _ = mgr
        .ws_tx
        .send(json!({ "type": "workspace-changed" }).to_string());
    Ok(Json(json!({ "ok": true })))
}

async fn api_delete_entry(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<PathBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, _) = authenticate_request(&mgr, &headers)?;
    delete_entry(root, body.path.clone()).map_err(|e| {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": e })))
    })?;
    let _ = mgr
        .ws_tx
        .send(json!({ "type": "workspace-changed" }).to_string());
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MetaBody {
    json_content: String,
}

async fn api_put_meta(
    State(mgr): State<RemoteServerManager>,
    headers: HeaderMap,
    Json(body): Json<MetaBody>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (root, _) = authenticate_request(&mgr, &headers)?;
    write_sidecar_meta(root, body.json_content).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
    })?;
    let _ = mgr.ws_tx.send(json!({ "type": "meta-updated" }).to_string());
    Ok(Json(json!({ "ok": true })))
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
        .inner
        .read()
        .ok()
        .and_then(|g| g.ai_bridge.clone())
        .filter(|b| {
            !provider_requires_explicit_key(&b.provider) || !b.api_key.trim().is_empty()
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
    if authenticate_request(&mgr, &headers).is_err() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    ws.on_upgrade(move |socket| handle_ws_socket(mgr, socket))
}

async fn handle_ws_socket(mgr: RemoteServerManager, mut socket: WebSocket) {
    mgr.connected_clients.fetch_add(1, Ordering::Relaxed);
    let mut rx = mgr.ws_tx.subscribe();

    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Ok(payload) => {
                        if socket.send(Message::Text(payload.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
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

    // SPA fallback to index.html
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

    // Stop any previous running server cleanly
    {
        let mut guard = mgr.inner.write().expect("remote server lock poisoned");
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
        let mut guard = mgr.inner.write().expect("remote server lock poisoned");
        guard.running = true;
        guard.bind_mode = mode.to_string();
        guard.port = port;
        guard.root_path = root;
        guard.shutdown_tx = Some(shutdown_tx);
        guard.sessions = sessions;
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
        if let Ok(mut guard) = mgr_for_task.inner.write() {
            guard.running = false;
        }
    });

    Ok(mgr.snapshot_status())
}

#[tauri::command]
pub async fn remote_stop_server(
    state: tauri::State<'_, RemoteServerManager>,
) -> Result<RemoteServerStatus, String> {
    let mgr = state.inner();
    {
        let mut guard = mgr.inner.write().expect("remote server lock poisoned");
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
        let mut guard = state.inner().inner.write().expect("remote server lock poisoned");
        guard.pairing = Some(generate_pairing_ticket());
    }
    Ok(state.inner().snapshot_status())
}

#[tauri::command]
pub fn remote_revoke_device(
    state: tauri::State<'_, RemoteServerManager>,
    device_id: String,
) -> Result<RemoteServerStatus, String> {
    {
        let mut guard = state.inner().inner.write().expect("remote server lock poisoned");
        guard.sessions.retain(|s| s.id != device_id);
        let root = guard.root_path.clone();
        persist_sessions(&root, &guard.sessions);
    }
    Ok(state.inner().snapshot_status())
}

#[tauri::command]
pub fn remote_revoke_all_devices(
    state: tauri::State<'_, RemoteServerManager>,
) -> Result<RemoteServerStatus, String> {
    {
        let mut guard = state.inner().inner.write().expect("remote server lock poisoned");
        guard.sessions.clear();
        let root = guard.root_path.clone();
        persist_sessions(&root, &guard.sessions);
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
    let mut guard = state.inner().inner.write().expect("remote server lock poisoned");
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
    let _ = state.inner().ws_tx.send(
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[tokio::test]
    async fn companion_server_auth_pairing_and_conflict_safety() {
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
            let mut guard = mgr.inner.write().unwrap();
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

        // 1. Unauthenticated workspace access is rejected
        let unauth = client
            .get(format!("{}/api/workspace", base))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

        // 2. Wrong pairing code fails
        let bad_pair = client
            .post(format!("{}/api/auth/pair", base))
            .json(&json!({ "code": "000000" }))
            .send()
            .await
            .unwrap();
        assert_eq!(bad_pair.status(), reqwest::StatusCode::UNAUTHORIZED);

        // 3. Valid pairing code returns HttpOnly session cookie
        let pair_res = client
            .post(format!("{}/api/auth/pair", base))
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
        let cookie_pair = set_cookie.split(';').next().unwrap().to_string();

        // 4. Authenticated GET /api/workspace succeeds and exposes rev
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

        // 5. PUT with matching baseRev succeeds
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

        // 6. PUT with stale baseRev returns 409 Conflict and auto-snapshots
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
        let snaps = list_local_snapshots(
            tmp_root.to_string_lossy().to_string(),
            "Essays/Note.md".into(),
        )
        .unwrap();
        assert_eq!(snaps.len(), 1);

        // 7. Revoking session invalidates cookie immediately
        {
            let mut guard = mgr.inner.write().unwrap();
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
}

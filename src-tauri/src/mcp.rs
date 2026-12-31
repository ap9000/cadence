use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use chrono::Utc;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use subtle::ConstantTimeEq;
use tauri::{AppHandle, Emitter};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use crate::{backup, export, secrets, workspace};

const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
const MCP_TOKEN_SECRET_KEY: &str = "cadence_mcp_token";
const DEFAULT_MCP_PORT: u16 = 18422;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum McpSafetyMode {
    ProposeOnly,
    DirectWithSnapshots,
}

impl Default for McpSafetyMode {
    fn default() -> Self {
        Self::ProposeOnly
    }
}

impl McpSafetyMode {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_lowercase().as_str() {
            "direct" | "direct_with_snapshots" | "write" => Self::DirectWithSnapshots,
            _ => Self::ProposeOnly,
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::ProposeOnly => "propose_only",
            Self::DirectWithSnapshots => "direct_with_snapshots",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveEditorContext {
    pub active_path: String,
    pub selected_text: String,
    pub cursor_line: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub token: String,
    pub safety_mode: String,
    pub workspace_root: String,
    pub binary_path: String,
    pub request_count: u64,
    pub last_activity_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestReleaseInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub notes: String,
    pub published_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct McpRuntimeDiscovery {
    port: u16,
    workspace: String,
    pid: u32,
    updated_at: String,
}

struct McpInner {
    running: bool,
    port: u16,
    token: String,
    safety_mode: McpSafetyMode,
    workspace_root: String,
    request_count: u64,
    last_activity_at: Option<String>,
    active_ctx: ActiveEditorContext,
    app_handle: Option<AppHandle>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

#[derive(Clone)]
pub struct McpServerManager {
    inner: Arc<Mutex<McpInner>>,
}

fn generate_hex_token(byte_len: usize) -> String {
    let mut buf = vec![0u8; byte_len];
    rand::thread_rng().fill_bytes(&mut buf);
    buf.iter().map(|b| format!("{:02x}", b)).collect()
}

fn load_or_create_mcp_token() -> String {
    if let Ok(Some(existing)) = secrets::load_secret(MCP_TOKEN_SECRET_KEY) {
        let trimmed = existing.trim().to_string();
        if trimmed.len() >= 16 {
            return trimmed;
        }
    }
    let fresh = format!("cad_{}", generate_hex_token(24));
    let _ = secrets::store_secret(MCP_TOKEN_SECRET_KEY, &fresh);
    fresh
}

fn constant_time_eq_str(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    bool::from(ab.ct_eq(bb))
}

fn current_binary_path() -> String {
    std::env::current_exe()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "cadence".to_string())
}

fn discovery_file_path(root: &str) -> PathBuf {
    Path::new(root).join(".cadence").join("mcp-runtime.json")
}

fn write_discovery_file(root: &str, port: u16) {
    if root.trim().is_empty() {
        return;
    }
    let path = discovery_file_path(root);
    let info = McpRuntimeDiscovery {
        port,
        workspace: root.to_string(),
        pid: std::process::id(),
        updated_at: Utc::now().to_rfc3339(),
    };
    if let Ok(json_bytes) = serde_json::to_vec_pretty(&info) {
        let _ = workspace::atomic_write_bytes(&path, &json_bytes);
    }
}

fn remove_discovery_file(root: &str) {
    if root.trim().is_empty() {
        return;
    }
    let _ = std::fs::remove_file(discovery_file_path(root));
}

impl McpServerManager {
    pub fn new() -> Self {
        let token = load_or_create_mcp_token();
        Self {
            inner: Arc::new(Mutex::new(McpInner {
                running: false,
                port: DEFAULT_MCP_PORT,
                token,
                safety_mode: McpSafetyMode::ProposeOnly,
                workspace_root: String::new(),
                request_count: 0,
                last_activity_at: None,
                active_ctx: ActiveEditorContext::default(),
                app_handle: None,
                shutdown_tx: None,
            })),
        }
    }

    pub fn snapshot_status(&self) -> McpServerStatus {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        McpServerStatus {
            running: guard.running,
            port: guard.port,
            url: format!("http://127.0.0.1:{}/mcp", guard.port),
            token: guard.token.clone(),
            safety_mode: guard.safety_mode.as_str().to_string(),
            workspace_root: guard.workspace_root.clone(),
            binary_path: current_binary_path(),
            request_count: guard.request_count,
            last_activity_at: guard.last_activity_at.clone(),
        }
    }

    pub fn record_activity(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.request_count = guard.request_count.saturating_add(1);
        guard.last_activity_at = Some(Utc::now().to_rfc3339());
    }

    pub fn verify_bearer(&self, headers: &HeaderMap) -> bool {
        let auth = match headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
            Some(v) => v.trim(),
            None => return false,
        };
        let provided = match auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")) {
            Some(t) => t.trim(),
            None => return false,
        };
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        !guard.token.is_empty() && constant_time_eq_str(&guard.token, provided)
    }

    pub fn build_router(&self) -> Router {
        Router::new()
            .route(
                "/mcp",
                post(handle_mcp_post)
                    .get(handle_mcp_get)
                    .delete(handle_mcp_delete),
            )
            .with_state(self.clone())
    }
}

// ── Axum Streamable HTTP Handlers ────────────────────────────────────────────

async fn handle_mcp_get(
    State(mgr): State<McpServerManager>,
    headers: HeaderMap,
) -> Response {
    if !mgr.verify_bearer(&headers) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Missing or invalid Bearer token." })),
        )
            .into_response();
    }
    let status = mgr.snapshot_status();
    (
        StatusCode::OK,
        Json(json!({
            "name": "cadence-mcp",
            "version": env!("CARGO_PKG_VERSION"),
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "transport": "streamable-http",
            "safetyMode": status.safety_mode,
            "workspaceRoot": status.workspace_root,
        })),
    )
        .into_response()
}

async fn handle_mcp_delete(
    State(mgr): State<McpServerManager>,
    headers: HeaderMap,
) -> Response {
    if !mgr.verify_bearer(&headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    StatusCode::NO_CONTENT.into_response()
}

async fn handle_mcp_post(
    State(mgr): State<McpServerManager>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> Response {
    if !mgr.verify_bearer(&headers) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({
                "jsonrpc": "2.0",
                "id": payload.get("id").cloned().unwrap_or(Value::Null),
                "error": { "code": -32001, "message": "Unauthorized: invalid MCP Bearer token." }
            })),
        )
            .into_response();
    }

    mgr.record_activity();

    let (root, safety_mode, active_ctx, app_handle) = {
        let guard = mgr.inner.lock().unwrap_or_else(|e| e.into_inner());
        (
            guard.workspace_root.clone(),
            guard.safety_mode.clone(),
            guard.active_ctx.clone(),
            guard.app_handle.clone(),
        )
    };

    match dispatch_jsonrpc(payload, &root, &safety_mode, Some(&active_ctx), app_handle.as_ref()).await {
        Some(resp) => (StatusCode::OK, Json(resp)).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}

// ── Core MCP JSON-RPC 2.0 Dispatcher ─────────────────────────────────────────

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn jsonrpc_err(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        }
    })
}

fn tool_text_result(text: String, is_error: bool) -> Value {
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": is_error,
    })
}

fn tool_json_result(data: Value) -> Value {
    let pretty = serde_json::to_string_pretty(&data).unwrap_or_else(|_| data.to_string());
    tool_text_result(pretty, false)
}

pub async fn dispatch_jsonrpc(
    req: Value,
    workspace_root: &str,
    safety_mode: &McpSafetyMode,
    active_ctx: Option<&ActiveEditorContext>,
    app_handle: Option<&AppHandle>,
) -> Option<Value> {
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let id = req.get("id").cloned();
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    // Notifications (no id) return None
    if id.is_none() || method.starts_with("notifications/") {
        return None;
    }
    let id = id.unwrap_or(Value::Null);

    match method {
        "initialize" => {
            let client_proto = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or(MCP_PROTOCOL_VERSION);
            let negotiated = if client_proto == "2025-03-26" || client_proto == "2024-11-05" {
                client_proto
            } else {
                MCP_PROTOCOL_VERSION
            };
            Some(jsonrpc_ok(
                id,
                json!({
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "resources": { "subscribe": false, "listChanged": false },
                        "tools": { "listChanged": false },
                        "prompts": { "listChanged": false },
                    },
                    "serverInfo": {
                        "name": "cadence",
                        "version": env!("CARGO_PKG_VERSION"),
                    },
                    "instructions": "Cadence Writing Studio MCP Server. Prefer non-destructive tools (propose_edit, add_margin_comment, stash_to_shelf) when collaborating on active drafts. Direct write tools automatically create safety snapshots and use Trash instead of permanent deletion.",
                }),
            ))
        }
        "ping" => Some(jsonrpc_ok(id, json!({}))),
        "resources/list" => Some(jsonrpc_ok(id, list_resources_result(workspace_root))),
        "resources/templates/list" => Some(jsonrpc_ok(
            id,
            json!({
                "resourceTemplates": [
                    {
                        "uriTemplate": "cadence://doc/{path}",
                        "name": "Workspace Document",
                        "description": "Read any Markdown (.md), Fountain screenplay (.fountain), or AV script (.av.md) document in the Cadence workspace.",
                        "mimeType": "text/markdown"
                    }
                ]
            }),
        )),
        "resources/read" => {
            let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
            match read_resource_uri(uri, workspace_root, active_ctx) {
                Ok(val) => Some(jsonrpc_ok(id, val)),
                Err(msg) => Some(jsonrpc_err(id, -32602, msg)),
            }
        }
        "tools/list" => Some(jsonrpc_ok(id, list_tools_result(safety_mode))),
        "tools/call" => {
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let res = call_tool(name, &args, workspace_root, safety_mode, active_ctx, app_handle).await;
            Some(jsonrpc_ok(id, res))
        }
        "prompts/list" => Some(jsonrpc_ok(id, list_prompts_result())),
        "prompts/get" => {
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match get_prompt_result(name, &args, workspace_root) {
                Ok(val) => Some(jsonrpc_ok(id, val)),
                Err(msg) => Some(jsonrpc_err(id, -32602, msg)),
            }
        }
        _ => Some(jsonrpc_err(id, -32601, format!("Method not found: {}", method))),
    }
}

// ── Resources ────────────────────────────────────────────────────────────────

fn read_meta_json(root: &str) -> Value {
    let path = Path::new(root).join(".cadence").join("meta.json");
    if let Ok(raw) = std::fs::read_to_string(path) {
        if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
            return parsed;
        }
    }
    json!({ "version": 1, "docs": {}, "voices": [] })
}

fn write_meta_json(root: &str, meta: &Value) -> Result<(), String> {
    let pretty = serde_json::to_string_pretty(meta)
        .map_err(|e| format!("Failed to serialize sidecar meta: {}", e))?;
    workspace::write_sidecar_meta(root.to_string(), pretty)
}

fn detect_doc_kind(path: &str) -> &'static str {
    let lower = path.to_lowercase();
    if lower.ends_with(".fountain") {
        "fountain"
    } else if lower.ends_with(".av.md") {
        "av"
    } else {
        "markdown"
    }
}

fn count_words(text: &str) -> usize {
    text.split_whitespace().count()
}

fn list_resources_result(root: &str) -> Value {
    let mut resources = vec![
        json!({
            "uri": "cadence://workspace/index",
            "name": "Workspace Index",
            "description": "All folders, documents, kinds, word counts, tags, and favorites in this Cadence workspace.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "cadence://active",
            "name": "Active Document Context",
            "description": "Currently focused document path, cursor line, and text selection inside the running Cadence desktop app.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "cadence://voice-profiles",
            "name": "Voice Profiles",
            "description": "Saved Cadence Voice Profiles (tone, rhythm, POV, banned patterns, sample excerpts) for writing in the author's voice.",
            "mimeType": "application/json"
        }),
    ];

    if let Ok(snapshot) = workspace::list_workspace_files(root.to_string()) {
        for entry in snapshot.entries.into_iter().take(60) {
            if !entry.is_dir {
                resources.push(json!({
                    "uri": format!("cadence://doc/{}", entry.path),
                    "name": entry.name,
                    "description": format!("Cadence {} document ({})", detect_doc_kind(&entry.path), entry.path),
                    "mimeType": "text/markdown"
                }));
            }
        }
    }

    json!({ "resources": resources })
}

fn read_resource_uri(
    uri: &str,
    root: &str,
    active_ctx: Option<&ActiveEditorContext>,
) -> Result<Value, String> {
    if uri == "cadence://workspace/index" {
        let index = build_workspace_index(root)?;
        return Ok(json!({
            "contents": [{
                "uri": uri,
                "mimeType": "application/json",
                "text": serde_json::to_string_pretty(&index).unwrap_or_default()
            }]
        }));
    }

    if uri == "cadence://active" {
        let payload = match active_ctx {
            Some(ctx) if !ctx.active_path.is_empty() => {
                let content = workspace::read_document(root.to_string(), ctx.active_path.clone())
                    .unwrap_or_default();
                json!({
                    "liveDesktopConnected": true,
                    "activePath": ctx.active_path,
                    "kind": detect_doc_kind(&ctx.active_path),
                    "cursorLine": ctx.cursor_line,
                    "selectedText": ctx.selected_text,
                    "wordCount": count_words(&content),
                    "updatedAt": ctx.updated_at,
                })
            }
            _ => json!({
                "liveDesktopConnected": false,
                "activePath": null,
                "note": "No active document reported yet or running in headless stdio mode."
            }),
        };
        return Ok(json!({
            "contents": [{
                "uri": uri,
                "mimeType": "application/json",
                "text": serde_json::to_string_pretty(&payload).unwrap_or_default()
            }]
        }));
    }

    if uri == "cadence://voice-profiles" {
        let meta = read_meta_json(root);
        let voices = meta.get("voices").cloned().unwrap_or_else(|| json!([]));
        return Ok(json!({
            "contents": [{
                "uri": uri,
                "mimeType": "application/json",
                "text": serde_json::to_string_pretty(&voices).unwrap_or_default()
            }]
        }));
    }

    if let Some(rel) = uri.strip_prefix("cadence://doc/") {
        let decoded = urlencoding::decode(rel)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| rel.to_string());
        let content = workspace::read_document(root.to_string(), decoded.clone())?;
        return Ok(json!({
            "contents": [{
                "uri": uri,
                "mimeType": "text/markdown",
                "text": content
            }]
        }));
    }

    Err(format!("Unknown Cadence resource URI: {}", uri))
}

fn build_workspace_index(root: &str) -> Result<Value, String> {
    let snapshot = workspace::list_workspace_files(root.to_string())?;
    let meta = read_meta_json(root);
    let docs_meta = meta.get("docs").and_then(|v| v.as_object());

    let mut folders = Vec::new();
    let mut documents = Vec::new();

    for entry in snapshot.entries {
        if entry.is_dir {
            folders.push(entry.path);
            continue;
        }
        let content = workspace::read_document(root.to_string(), entry.path.clone()).unwrap_or_default();
        let dm = docs_meta.and_then(|m| m.get(&entry.path));
        documents.push(json!({
            "path": entry.path,
            "name": entry.name,
            "kind": detect_doc_kind(&entry.path),
            "wordCount": count_words(&content),
            "updatedAt": entry.updated_at,
            "favorite": dm.and_then(|d| d.get("favorite")).and_then(|v| v.as_bool()).unwrap_or(false),
            "material": dm.and_then(|d| d.get("material")).and_then(|v| v.as_bool()).unwrap_or(false),
            "pinnedContext": dm.and_then(|d| d.get("pinnedContext")).and_then(|v| v.as_bool()).unwrap_or(false),
            "tags": dm.and_then(|d| d.get("tags")).cloned().unwrap_or_else(|| json!([])),
        }));
    }

    Ok(json!({
        "workspaceRoot": snapshot.root,
        "folders": folders,
        "documentCount": documents.len(),
        "documents": documents,
    }))
}

// ── Tools ────────────────────────────────────────────────────────────────────

fn list_tools_result(safety_mode: &McpSafetyMode) -> Value {
    let direct_note = if *safety_mode == McpSafetyMode::DirectWithSnapshots {
        ""
    } else {
        " (Currently locked in Propose-Only mode; switch to Direct Writes with Auto-Snapshots in Cadence Settings → Agents to enable.)"
    };

    let mut tools: Vec<Value> = serde_json::from_value(json!([
            {
                "name": "list_documents",
                "description": "List all documents and folders in the Cadence workspace with kinds, word counts, tags, favorites, and Material flags.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "folder": { "type": "string", "description": "Optional folder prefix filter, e.g. 'Essays' or 'Scripts'." },
                        "kind": { "type": "string", "enum": ["markdown", "fountain", "av"], "description": "Optional document kind filter." }
                    }
                }
            },
            {
                "name": "read_document",
                "description": "Read the full plain-text content and metadata of a document in the Cadence workspace.",
                "inputSchema": {
                    "type": "object",
                    "required": ["path"],
                    "properties": {
                        "path": { "type": "string", "description": "Workspace-relative path, e.g. 'Essays/On Quiet Software.md'." }
                    }
                }
            },
            {
                "name": "search_workspace",
                "description": "Full-text, #tag, and [[WikiLink]] search across all documents in the Cadence workspace.",
                "inputSchema": {
                    "type": "object",
                    "required": ["query"],
                    "properties": {
                        "query": { "type": "string", "description": "Search term, #tag, or [[WikiLink]] target." },
                        "max_results": { "type": "integer", "description": "Max matching documents to return (default 15)." }
                    }
                }
            },
            {
                "name": "get_structure",
                "description": "Extract structural outline of a document: Markdown headings, Fountain scene headings/characters, or AV script beats and spoken timing.",
                "inputSchema": {
                    "type": "object",
                    "required": ["path"],
                    "properties": {
                        "path": { "type": "string", "description": "Workspace-relative document path." }
                    }
                }
            },
            {
                "name": "list_snapshots",
                "description": "List local revision snapshots saved in .cadence/snapshots for a document.",
                "inputSchema": {
                    "type": "object",
                    "required": ["path"],
                    "properties": {
                        "path": { "type": "string", "description": "Workspace-relative document path." }
                    }
                }
            },
            {
                "name": "propose_edit",
                "description": "Non-destructive editorial superpower: propose an updated draft for a document. Opens a live per-hunk Accept/Reject diff directly inside the Cadence editor so the writer stays in complete control.",
                "inputSchema": {
                    "type": "object",
                    "required": ["path", "proposed_content"],
                    "properties": {
                        "path": { "type": "string", "description": "Workspace-relative path to the document." },
                        "proposed_content": { "type": "string", "description": "Full proposed document text (or replacement for the active selection if scope='selection')." },
                        "summary": { "type": "string", "description": "Brief 1-sentence description of the editorial changes." },
                        "agent_name": { "type": "string", "description": "Optional name of the calling agent (e.g. 'Claude Code', 'Cursor')." }
                    }
                }
            },
            {
                "name": "add_margin_comment",
                "description": "Non-destructive editorial note: attach a threaded Margin Comment anchored to a quoted phrase in a document. Appears live in Cadence's Inspector.",
                "inputSchema": {
                    "type": "object",
                    "required": ["path", "quote", "comment"],
                    "properties": {
                        "path": { "type": "string", "description": "Workspace-relative document path." },
                        "quote": { "type": "string", "description": "Exact short phrase from the document to anchor the comment." },
                        "comment": { "type": "string", "description": "Editorial feedback or question." },
                        "check_name": { "type": "string", "description": "Optional label, e.g. 'Pacing', 'Clarity', 'Voice'." }
                    }
                }
            },
            {
                "name": "stash_to_shelf",
                "description": "Non-destructive scratchpad: save alternate lines, ideas, or cut passages to a document's Shelf without touching the draft.",
                "inputSchema": {
                    "type": "object",
                    "required": ["path", "text"],
                    "properties": {
                        "path": { "type": "string", "description": "Workspace-relative document path." },
                        "text": { "type": "string", "description": "Alternate passage or note to stash." },
                        "title": { "type": "string", "description": "Short label for the shelf card." }
                    }
                }
            },
            {
                "name": "create_document",
                "description": format!("Create a new Markdown (.md), Fountain (.fountain), or AV (.av.md) document in the workspace.{}", direct_note),
                "inputSchema": {
                    "type": "object",
                    "required": ["path", "content"],
                    "properties": {
                        "path": { "type": "string", "description": "Workspace-relative path including extension (.md, .fountain, or .av.md)." },
                        "content": { "type": "string", "description": "Initial document text." }
                    }
                }
            },
            {
                "name": "update_document",
                "description": format!("Directly update a document on disk after automatically saving a safety snapshot in .cadence/snapshots and recording an AI authorship mark.{}", direct_note),
                "inputSchema": {
                    "type": "object",
                    "required": ["path", "content"],
                    "properties": {
                        "path": { "type": "string", "description": "Workspace-relative document path." },
                        "content": { "type": "string", "description": "Complete new content for the document." },
                        "summary": { "type": "string", "description": "Short snapshot note describing this edit." }
                    }
                }
            },
            {
                "name": "create_folder",
                "description": format!("Create a folder (or nested subfolder) inside the workspace.{}", direct_note),
                "inputSchema": {
                    "type": "object",
                    "required": ["path"],
                    "properties": {
                        "path": { "type": "string", "description": "Relative folder path, e.g. 'Book/Chapters'." }
                    }
                }
            },
            {
                "name": "rename_entry",
                "description": format!("Rename or move a document or folder inside the workspace, preserving metadata and snapshots.{}", direct_note),
                "inputSchema": {
                    "type": "object",
                    "required": ["old_path", "new_path"],
                    "properties": {
                        "old_path": { "type": "string" },
                        "new_path": { "type": "string" }
                    }
                }
            },
            {
                "name": "move_to_trash",
                "description": format!("Safely move a document or folder to .cadence/trash (recoverable, never permanent deletion).{}", direct_note),
                "inputSchema": {
                    "type": "object",
                    "required": ["path"],
                    "properties": {
                        "path": { "type": "string" }
                    }
                }
            },
            {
                "name": "export_document",
                "description": "Export a Cadence document to .fdx (Final Draft), .docx, .epub, .html, or .srt on disk.",
                "inputSchema": {
                    "type": "object",
                    "required": ["path", "format", "output_path"],
                    "properties": {
                        "path": { "type": "string", "description": "Workspace-relative document path." },
                        "format": { "type": "string", "enum": ["fdx", "docx", "epub", "html", "srt", "pdf"] },
                        "output_path": { "type": "string", "description": "Absolute destination file path to write the export." }
                    }
                }
            },
            {
                "name": "get_voice_profiles",
                "description": "List saved Cadence Voice Profiles (tone, rhythm, banned patterns, sample excerpts) from the workspace.",
                "inputSchema": {
                    "type": "object",
                    "properties": {}
                }
            },
            {
                "name": "run_style_check",
                "description": "Run Cadence's deterministic local style engine on a document to flag filler words, clichés, passive voice, and overly long sentences with exact line numbers.",
                "inputSchema": {
                    "type": "object",
                    "required": ["path"],
                    "properties": {
                        "path": { "type": "string", "description": "Workspace-relative document path." }
                    }
                }
            }
        ]))
        .unwrap_or_default();

    let memory_tools: Vec<Value> = serde_json::from_value(json!([
            {
                "name": "memory_get_core",
                "description": "Load compact core memory blocks (Memory/core/*), linked GitHub repositories, and recent session handoff paths. Call this first at the start of an agent session for low-token grounding.",
                "inputSchema": {
                    "type": "object",
                    "properties": {}
                }
            },
            {
                "name": "memory_search",
                "description": "Fast Rust SQLite v2 4-strategy RRF retrieval (weighted section BM25 + entity/alias resolution + 2-hop typed knowledge graph + bi-temporal/confirmation/trust ranking) across Memory/, human notes, and linked repos. Automatically follows superseded notes to their active replacement, enforces visibility: private boundaries, and supports point-in-time as_of queries.",
                "inputSchema": {
                    "type": "object",
                    "required": ["query"],
                    "properties": {
                        "query": { "type": "string", "description": "Keywords, entity name, former alias, or question terms to search." },
                        "repo": { "type": "string", "description": "Optional repository filter (e.g. owner/repo or repo name)." },
                        "tier": { "type": "string", "enum": ["core", "knowledge", "repo", "episodic", "repo_doc", "human"] },
                        "scope": { "type": "string", "enum": ["all", "memory", "human", "repos"], "description": "Search scope (default: all)." },
                        "as_of": { "type": "string", "description": "Optional YYYY-MM-DD bi-temporal cutoff (returns only facts valid on that date with zero future leakage)." },
                        "since": { "type": "string", "description": "Optional YYYY-MM-DD lower date filter." },
                        "until": { "type": "string", "description": "Optional YYYY-MM-DD upper date filter." },
                        "include_superseded": { "type": "boolean", "description": "Include superseded memories directly instead of auto-following to replacements (default: false)." },
                        "include_private": { "type": "boolean", "description": "Include visibility: private memories (default: false)." },
                        "limit": { "type": "integer", "description": "Max hits to return (1-30, default 10)." }
                    }
                }
            },
            {
                "name": "memory_write",
                "description": "Persist a durable human-readable Markdown memory note in Cadence Agent Space (Memory/) with Compiled Truth + Timeline upsert, automatic cross-session deduplication/confirmation boosting, entity aliases, bi-temporal validity dates, and trust/visibility boundaries.",
                "inputSchema": {
                    "type": "object",
                    "required": ["tier", "title", "content"],
                    "properties": {
                        "tier": { "type": "string", "enum": ["core", "knowledge", "repo", "episodic"] },
                        "title": { "type": "string", "description": "Concise title for the memory note." },
                        "content": { "type": "string", "description": "Markdown body of the memory." },
                        "repo": { "type": "string", "description": "Optional owner/repo this memory belongs to." },
                        "tags": { "type": "array", "items": { "type": "string" } },
                        "aliases": { "type": "array", "items": { "type": "string" }, "description": "Former names, nicknames, or acronyms so renamed entities still resolve." },
                        "agent": { "type": "string", "description": "Agent name (e.g. claude-code, cursor, antigravity)." },
                        "supersedes": { "type": "string", "description": "Optional Memory/... path of an outdated note to bi-temporally retire and link." },
                        "confidence": { "type": "string", "enum": ["high", "medium", "low"] },
                        "visibility": { "type": "string", "enum": ["shared", "private"], "description": "Default: shared. Private notes are hidden from default search." },
                        "trust": { "type": "string", "enum": ["authored", "curated", "agent", "external", "untrusted"] },
                        "source_origin": { "type": "string", "description": "Provenance source (e.g. PR #42, meeting note, session ID)." },
                        "valid_from": { "type": "string", "description": "Optional YYYY-MM-DD when this fact became true." },
                        "valid_until": { "type": "string", "description": "Optional YYYY-MM-DD when this fact stopped being true." },
                        "mode": { "type": "string", "enum": ["upsert", "replace", "append_timeline"], "description": "Default upsert deduplicates/confirms identical facts or archives prior summary under ## Timeline." }
                    }
                }
            },
            {
                "name": "memory_handoff",
                "description": "Save a structured cross-agent session handoff note in Memory/handoffs/ (and link it under Memory/repos/<repo>/handoffs.md if repo is provided) so any agent or human can pick up cleanly next session.",
                "inputSchema": {
                    "type": "object",
                    "required": ["summary"],
                    "properties": {
                        "summary": { "type": "string", "description": "Concise summary of what was accomplished and current state." },
                        "repo": { "type": "string", "description": "Optional owner/repo." },
                        "agent": { "type": "string", "description": "Agent identifier." },
                        "next_steps": { "type": "array", "items": { "type": "string" } },
                        "open_questions": { "type": "array", "items": { "type": "string" } },
                        "files_touched": { "type": "array", "items": { "type": "string" } }
                    }
                }
            },
            {
                "name": "memory_supersede",
                "description": "Bi-temporally retire an older Memory/... file (sets status: superseded, valid_until: today, and links superseded_by) so current searches auto-follow to the correction while as_of historical queries and Git audit history stay intact.",
                "inputSchema": {
                    "type": "object",
                    "required": ["path", "superseded_by"],
                    "properties": {
                        "path": { "type": "string", "description": "Memory/... relative path to mark superseded." },
                        "superseded_by": { "type": "string", "description": "Title or path of the newer memory replacing it." },
                        "reason": { "type": "string", "description": "Optional brief reason." }
                    }
                }
            },
            {
                "name": "memory_trace",
                "description": "Inspect full provenance (trust, origin, confirm_count, valid_from/valid_until), supersession lineage (what it replaced and what replaced it), aliases, and incoming/outgoing typed knowledge graph edges for any memory path or entity name.",
                "inputSchema": {
                    "type": "object",
                    "required": ["target"],
                    "properties": {
                        "target": { "type": "string", "description": "Memory/... path, document title, or entity alias." }
                    }
                }
            },
            {
                "name": "repo_list",
                "description": "List all GitHub and local repositories linked to Cadence's Multi-Repo Memory Hub with branch, indexed doc count, and Memory/repos/<slug> path.",
                "inputSchema": {
                    "type": "object",
                    "properties": {}
                }
            },
            {
                "name": "repo_context",
                "description": "Load a compact context bundle for a specific linked repository: its Memory/repos/<slug>/* living notes (overview, decisions, handoffs) plus AGENTS.md, CLAUDE.md, and README.md excerpts.",
                "inputSchema": {
                    "type": "object",
                    "required": ["repo"],
                    "properties": {
                        "repo": { "type": "string", "description": "Repository slug, owner/repo, or name." }
                    }
                }
            }
        ]))
        .unwrap_or_default();

    tools.extend(memory_tools);
    json!({ "tools": tools })
}

async fn call_tool(
    name: &str,
    args: &Value,
    root: &str,
    safety_mode: &McpSafetyMode,
    _active_ctx: Option<&ActiveEditorContext>,
    app_handle: Option<&AppHandle>,
) -> Value {
    if root.trim().is_empty() {
        return tool_text_result("No Cadence workspace is currently loaded.".into(), true);
    }

    match name {
        "list_documents" => match build_workspace_index(root) {
            Ok(mut index) => {
                let folder_filter = args.get("folder").and_then(|v| v.as_str()).map(|s| s.trim().trim_matches('/').to_lowercase());
                let kind_filter = args.get("kind").and_then(|v| v.as_str()).map(|s| s.trim().to_lowercase());
                if let Some(docs) = index.get_mut("documents").and_then(|v| v.as_array_mut()) {
                    docs.retain(|d| {
                        let p = d.get("path").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                        let k = d.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                        let folder_ok = match &folder_filter {
                            Some(f) if !f.is_empty() => p.starts_with(&format!("{}/", f)),
                            _ => true,
                        };
                        let kind_ok = match &kind_filter {
                            Some(kf) if !kf.is_empty() => k == *kf,
                            _ => true,
                        };
                        folder_ok && kind_ok
                    });
                    let count = docs.len();
                    if let Some(obj) = index.as_object_mut() {
                        obj.insert("documentCount".into(), json!(count));
                    }
                }
                tool_json_result(index)
            }
            Err(e) => tool_text_result(e, true),
        },

        "read_document" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
            if path.is_empty() {
                return tool_text_result("Missing required argument 'path'.".into(), true);
            }
            match workspace::read_document(root.to_string(), path.to_string()) {
                Ok(content) => {
                    let meta = read_meta_json(root);
                    let doc_meta = meta.get("docs").and_then(|d| d.get(path)).cloned().unwrap_or_else(|| json!({}));
                    tool_json_result(json!({
                        "path": path,
                        "kind": detect_doc_kind(path),
                        "wordCount": count_words(&content),
                        "meta": doc_meta,
                        "content": content,
                    }))
                }
                Err(e) => tool_text_result(e, true),
            }
        }

        "search_workspace" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("").trim();
            let max_results = args.get("max_results").and_then(|v| v.as_u64()).unwrap_or(15) as usize;
            if query.is_empty() {
                return tool_text_result("Missing required argument 'query'.".into(), true);
            }
            let q_lower = query.to_lowercase();
            match workspace::list_workspace_files(root.to_string()) {
                Ok(snapshot) => {
                    let mut matches = Vec::new();
                    for entry in snapshot.entries {
                        if entry.is_dir {
                            continue;
                        }
                        let content = workspace::read_document(root.to_string(), entry.path.clone()).unwrap_or_default();
                        let path_hit = entry.path.to_lowercase().contains(&q_lower);
                        let mut line_hits = Vec::new();
                        for (idx, line) in content.lines().enumerate() {
                            if line.to_lowercase().contains(&q_lower) {
                                line_hits.push(json!({
                                    "line": idx + 1,
                                    "text": line.chars().take(180).collect::<String>(),
                                }));
                                if line_hits.len() >= 5 {
                                    break;
                                }
                            }
                        }
                        if path_hit || !line_hits.is_empty() {
                            matches.push(json!({
                                "path": entry.path,
                                "kind": detect_doc_kind(&entry.path),
                                "matchedPath": path_hit,
                                "matches": line_hits,
                            }));
                            if matches.len() >= max_results {
                                break;
                            }
                        }
                    }
                    tool_json_result(json!({ "query": query, "count": matches.len(), "results": matches }))
                }
                Err(e) => tool_text_result(e, true),
            }
        }

        "get_structure" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
            if path.is_empty() {
                return tool_text_result("Missing required argument 'path'.".into(), true);
            }
            match workspace::read_document(root.to_string(), path.to_string()) {
                Ok(content) => {
                    let kind = detect_doc_kind(path);
                    let structure = extract_structure(&content, kind);
                    tool_json_result(json!({
                        "path": path,
                        "kind": kind,
                        "wordCount": count_words(&content),
                        "structure": structure,
                    }))
                }
                Err(e) => tool_text_result(e, true),
            }
        }

        "list_snapshots" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
            if path.is_empty() {
                return tool_text_result("Missing required argument 'path'.".into(), true);
            }
            match backup::list_local_snapshots(root.to_string(), path.to_string()) {
                Ok(snaps) => tool_json_result(json!({ "path": path, "snapshots": snaps })),
                Err(e) => tool_text_result(e, true),
            }
        }

        "propose_edit" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
            let proposed = args.get("proposed_content").and_then(|v| v.as_str()).unwrap_or("");
            let summary = args
                .get("summary")
                .and_then(|v| v.as_str())
                .unwrap_or("External agent edit proposal");
            let agent_name = args
                .get("agent_name")
                .and_then(|v| v.as_str())
                .unwrap_or("MCP Agent");
            if path.is_empty() || proposed.is_empty() {
                return tool_text_result("Missing 'path' or 'proposed_content'.".into(), true);
            }
            let original = match workspace::read_document(root.to_string(), path.to_string()) {
                Ok(c) => c,
                Err(e) => return tool_text_result(e, true),
            };

            if let Some(handle) = app_handle {
                let payload = json!({
                    "path": path,
                    "original": original,
                    "proposed": proposed,
                    "summary": summary,
                    "agentName": agent_name,
                    "timestamp": Utc::now().to_rfc3339(),
                });
                let _ = handle.emit("cadence://mcp-propose-edit", payload);
                tool_json_result(json!({
                    "status": "proposed_in_live_editor",
                    "path": path,
                    "message": format!("Sent per-hunk diff proposal from {} directly to Cadence's open editor for writer review.", agent_name),
                }))
            } else {
                // Headless stdio mode fallback: save as a named draft snapshot so nothing is overwritten
                let label = format!("MCP Proposal ({}): {}", agent_name, summary);
                match backup::create_local_snapshot(
                    root.to_string(),
                    path.to_string(),
                    label,
                    proposed.to_string(),
                ) {
                    Ok(snap) => tool_json_result(json!({
                        "status": "saved_as_snapshot_proposal",
                        "path": path,
                        "snapshotId": snap.id,
                        "message": "Cadence desktop UI is not open; saved proposal safely as a local Draft History snapshot.",
                    })),
                    Err(e) => tool_text_result(e, true),
                }
            }
        }

        "add_margin_comment" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
            let quote = args.get("quote").and_then(|v| v.as_str()).unwrap_or("").trim();
            let comment = args.get("comment").and_then(|v| v.as_str()).unwrap_or("").trim();
            let check_name = args.get("check_name").and_then(|v| v.as_str()).unwrap_or("MCP Note");
            if path.is_empty() || comment.is_empty() {
                return tool_text_result("Missing 'path' or 'comment'.".into(), true);
            }
            let content = match workspace::read_document(root.to_string(), path.to_string()) {
                Ok(c) => c,
                Err(e) => return tool_text_result(e, true),
            };
            let line_hint = if !quote.is_empty() {
                content
                    .lines()
                    .enumerate()
                    .find(|(_, l)| l.to_lowercase().contains(&quote.to_lowercase()))
                    .map(|(i, _)| i + 1)
            } else {
                None
            };

            let comment_obj = json!({
                "id": format!("mcp-note-{}", Utc::now().timestamp_millis()),
                "quote": if quote.is_empty() { "(document note)" } else { quote },
                "lineHint": line_hint,
                "body": comment,
                "author": "ai",
                "resolved": false,
                "createdAt": Utc::now().timestamp_millis(),
                "checkName": check_name,
            });

            let mut meta = read_meta_json(root);
            if !meta.get("docs").map(|v| v.is_object()).unwrap_or(false) {
                meta["docs"] = json!({});
            }
            if !meta["docs"].get(path).map(|v| v.is_object()).unwrap_or(false) {
                meta["docs"][path] = json!({});
            }
            let existing = meta["docs"][path]
                .get("marginComments")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut next_comments = vec![comment_obj.clone()];
            next_comments.extend(existing);
            meta["docs"][path]["marginComments"] = Value::Array(next_comments);

            if let Err(e) = write_meta_json(root, &meta) {
                return tool_text_result(e, true);
            }
            if let Some(handle) = app_handle {
                let _ = handle.emit(
                    "cadence://mcp-margin-comment",
                    json!({ "path": path, "comment": comment_obj }),
                );
            }
            tool_json_result(json!({ "ok": true, "path": path, "comment": comment_obj }))
        }

        "stash_to_shelf" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
            let text = args.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("MCP Stash");
            if path.is_empty() || text.is_empty() {
                return tool_text_result("Missing 'path' or 'text'.".into(), true);
            }
            let item = json!({
                "id": format!("mcp-shelf-{}", Utc::now().timestamp_millis()),
                "title": title,
                "text": text,
                "createdAt": Utc::now().timestamp_millis(),
            });
            let mut meta = read_meta_json(root);
            if !meta.get("docs").map(|v| v.is_object()).unwrap_or(false) {
                meta["docs"] = json!({});
            }
            if !meta["docs"].get(path).map(|v| v.is_object()).unwrap_or(false) {
                meta["docs"][path] = json!({});
            }
            let existing = meta["docs"][path]
                .get("shelf")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut next_shelf = vec![item.clone()];
            next_shelf.extend(existing);
            meta["docs"][path]["shelf"] = Value::Array(next_shelf);

            if let Err(e) = write_meta_json(root, &meta) {
                return tool_text_result(e, true);
            }
            if let Some(handle) = app_handle {
                let _ = handle.emit(
                    "cadence://mcp-stash-shelf",
                    json!({ "path": path, "item": item }),
                );
            }
            tool_json_result(json!({ "ok": true, "path": path, "item": item }))
        }

        "create_document" | "update_document" | "create_folder" | "rename_entry" | "move_to_trash" => {
            if *safety_mode != McpSafetyMode::DirectWithSnapshots {
                return tool_text_result(
                    format!(
                        "Tool '{}' is blocked because Cadence MCP is in Propose-Only safety mode. Use 'propose_edit', 'add_margin_comment', or 'stash_to_shelf', or switch to 'Allow Direct Edits with Auto-Snapshots' in Cadence Settings → Agents (MCP).",
                        name
                    ),
                    true,
                );
            }

            let res = match name {
                "create_document" => {
                    let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
                    let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
                    if path.is_empty() {
                        Err("Missing 'path'.".to_string())
                    } else {
                        workspace::write_document(root.to_string(), path.to_string(), content.to_string())
                            .map(|_| json!({ "ok": true, "path": path, "action": "created" }))
                    }
                }
                "update_document" => {
                    let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
                    let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
                    let summary = args.get("summary").and_then(|v| v.as_str()).unwrap_or("Pre-MCP Edit Safety Snapshot");
                    if path.is_empty() {
                        Err("Missing 'path'.".to_string())
                    } else {
                        // Auto-snapshot previous version first!
                        if let Ok(prev) = workspace::read_document(root.to_string(), path.to_string()) {
                            let _ = backup::create_local_snapshot(
                                root.to_string(),
                                path.to_string(),
                                format!("Auto-Snapshot before MCP edit: {}", summary),
                                prev,
                            );
                        }
                        workspace::write_document(root.to_string(), path.to_string(), content.to_string())
                            .map(|_| json!({ "ok": true, "path": path, "action": "updated", "snapshotCreated": true }))
                    }
                }
                "create_folder" => {
                    let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
                    if path.is_empty() {
                        Err("Missing 'path'.".to_string())
                    } else {
                        workspace::create_folder(root.to_string(), path.to_string())
                            .map(|_| json!({ "ok": true, "path": path, "action": "folder_created" }))
                    }
                }
                "rename_entry" => {
                    let old_path = args.get("old_path").and_then(|v| v.as_str()).unwrap_or("").trim();
                    let new_path = args.get("new_path").and_then(|v| v.as_str()).unwrap_or("").trim();
                    if old_path.is_empty() || new_path.is_empty() {
                        Err("Missing 'old_path' or 'new_path'.".to_string())
                    } else {
                        workspace::rename_entry(root.to_string(), old_path.to_string(), new_path.to_string())
                            .map(|_| json!({ "ok": true, "oldPath": old_path, "newPath": new_path, "action": "renamed" }))
                    }
                }
                "move_to_trash" => {
                    let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
                    if path.is_empty() {
                        Err("Missing 'path'.".to_string())
                    } else {
                        workspace::delete_entry(root.to_string(), path.to_string())
                            .map(|trashed| json!({ "ok": true, "trashed": trashed }))
                    }
                }
                _ => unreachable!(),
            };

            match res {
                Ok(val) => {
                    if let Some(handle) = app_handle {
                        let _ = handle.emit(
                            "cadence://mcp-workspace-changed",
                            json!({ "tool": name, "result": val }),
                        );
                    }
                    tool_json_result(val)
                }
                Err(e) => tool_text_result(e, true),
            }
        }

        "export_document" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
            let format = args.get("format").and_then(|v| v.as_str()).unwrap_or("html").trim();
            let output_path = args.get("output_path").and_then(|v| v.as_str()).unwrap_or("").trim();
            if path.is_empty() || output_path.is_empty() {
                return tool_text_result("Missing 'path' or 'output_path'.".into(), true);
            }
            let content = match workspace::read_document(root.to_string(), path.to_string()) {
                Ok(c) => c,
                Err(e) => return tool_text_result(e, true),
            };
            let title = Path::new(path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Untitled")
                .to_string();
            let req = export::ExportDocumentRequest {
                title,
                content,
                format: format.to_string(),
                doc_kind: Some(detect_doc_kind(path).to_string()),
                html: None,
                author: None,
                fountain_json: None,
                fdx_xml: None,
                speaking_wpm: Some(145),
                output_path: Some(output_path.to_string()),
            };
            match export::export_document_file(req).await {
                Ok(res) => tool_json_result(serde_json::to_value(res).unwrap_or_else(|_| json!({ "ok": true }))),
                Err(e) => tool_text_result(e, true),
            }
        }

        "get_voice_profiles" => {
            let meta = read_meta_json(root);
            let voices = meta.get("voices").cloned().unwrap_or_else(|| json!([]));
            tool_json_result(json!({ "voices": voices }))
        }

        "run_style_check" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
            if path.is_empty() {
                return tool_text_result("Missing required argument 'path'.".into(), true);
            }
            match workspace::read_document(root.to_string(), path.to_string()) {
                Ok(content) => {
                    let issues = run_deterministic_style_check(&content);
                    tool_json_result(json!({
                        "path": path,
                        "issueCount": issues.len(),
                        "issues": issues
                    }))
                }
                Err(e) => tool_text_result(e, true),
            }
        }

        "memory_get_core" => match crate::memory_hub::get_core_memory(Path::new(root)) {
            Ok(bundle) => tool_json_result(serde_json::to_value(bundle).unwrap_or_else(|_| json!({}))),
            Err(e) => tool_text_result(e, true),
        },

        "memory_search" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("").trim();
            if query.is_empty() {
                return tool_text_result("Missing required parameter: query".into(), true);
            }
            let req = crate::memory_hub::MemorySearchQuery {
                query: query.to_string(),
                repo: args.get("repo").and_then(|v| v.as_str()).map(|s| s.to_string()),
                tier: args.get("tier").and_then(|v| v.as_str()).map(|s| s.to_string()),
                scope: args.get("scope").and_then(|v| v.as_str()).map(|s| s.to_string()),
                include_superseded: args
                    .get("include_superseded")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                include_private: args
                    .get("include_private")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                as_of: args.get("as_of").and_then(|v| v.as_str()).map(|s| s.to_string()),
                since: args.get("since").and_then(|v| v.as_str()).map(|s| s.to_string()),
                until: args.get("until").and_then(|v| v.as_str()).map(|s| s.to_string()),
                limit: args.get("limit").and_then(|v| v.as_u64()).map(|n| n as usize),
            };
            match crate::memory_hub::search_memory(Path::new(root), &req) {
                Ok(hits) => tool_json_result(json!({ "count": hits.len(), "hits": hits })),
                Err(e) => tool_text_result(e, true),
            }
        }

        "memory_write" => {
            let tier = args.get("tier").and_then(|v| v.as_str()).unwrap_or("knowledge");
            let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
            let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("").trim();
            if title.is_empty() || content.is_empty() {
                return tool_text_result("Missing required parameters: title and content".into(), true);
            }
            let str_list = |key: &str| -> Vec<String> {
                args.get(key)
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|item| item.as_str().map(|s| s.to_string()))
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let req = crate::memory_hub::MemoryWriteRequest {
                tier: tier.to_string(),
                title: title.to_string(),
                content: content.to_string(),
                repo: args.get("repo").and_then(|v| v.as_str()).map(|s| s.to_string()),
                tags: str_list("tags"),
                aliases: str_list("aliases"),
                agent: args.get("agent").and_then(|v| v.as_str()).map(|s| s.to_string()),
                supersedes: args.get("supersedes").and_then(|v| v.as_str()).map(|s| s.to_string()),
                confidence: args.get("confidence").and_then(|v| v.as_str()).map(|s| s.to_string()),
                visibility: args.get("visibility").and_then(|v| v.as_str()).map(|s| s.to_string()),
                trust: args.get("trust").and_then(|v| v.as_str()).map(|s| s.to_string()),
                source_origin: args
                    .get("source_origin")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                valid_from: args.get("valid_from").and_then(|v| v.as_str()).map(|s| s.to_string()),
                valid_until: args.get("valid_until").and_then(|v| v.as_str()).map(|s| s.to_string()),
                mode: args.get("mode").and_then(|v| v.as_str()).map(|s| s.to_string()),
            };
            match crate::memory_hub::write_memory_note(Path::new(root), &req) {
                Ok(rel_path) => {
                    let val = json!({ "ok": true, "path": rel_path });
                    if let Some(handle) = app_handle {
                        let _ = handle.emit(
                            "cadence://mcp-workspace-changed",
                            json!({ "tool": name, "result": &val }),
                        );
                    }
                    tool_json_result(val)
                }
                Err(e) => tool_text_result(e, true),
            }
        }

        "memory_handoff" => {
            let summary = args.get("summary").and_then(|v| v.as_str()).unwrap_or("").trim();
            if summary.is_empty() {
                return tool_text_result("Missing required parameter: summary".into(), true);
            }
            let str_list = |key: &str| -> Vec<String> {
                args.get(key)
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|item| item.as_str().map(|s| s.to_string()))
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let req = crate::memory_hub::MemoryHandoffRequest {
                summary: summary.to_string(),
                repo: args.get("repo").and_then(|v| v.as_str()).map(|s| s.to_string()),
                agent: args.get("agent").and_then(|v| v.as_str()).map(|s| s.to_string()),
                next_steps: str_list("next_steps"),
                open_questions: str_list("open_questions"),
                files_touched: str_list("files_touched"),
            };
            match crate::memory_hub::write_handoff(Path::new(root), &req) {
                Ok(rel_path) => {
                    let val = json!({ "ok": true, "path": rel_path });
                    if let Some(handle) = app_handle {
                        let _ = handle.emit(
                            "cadence://mcp-workspace-changed",
                            json!({ "tool": name, "result": &val }),
                        );
                    }
                    tool_json_result(val)
                }
                Err(e) => tool_text_result(e, true),
            }
        }

        "memory_supersede" => {
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
            let superseded_by = args
                .get("superseded_by")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if path.is_empty() || superseded_by.is_empty() {
                return tool_text_result(
                    "Missing required parameters: path and superseded_by".into(),
                    true,
                );
            }
            let reason = args.get("reason").and_then(|v| v.as_str());
            match crate::memory_hub::supersede_memory(Path::new(root), path, superseded_by, reason) {
                Ok(updated_path) => {
                    let val = json!({ "ok": true, "path": updated_path, "status": "superseded" });
                    if let Some(handle) = app_handle {
                        let _ = handle.emit(
                            "cadence://mcp-workspace-changed",
                            json!({ "tool": name, "result": &val }),
                        );
                    }
                    tool_json_result(val)
                }
                Err(e) => tool_text_result(e, true),
            }
        }

        "memory_trace" => {
            let target = args.get("target").and_then(|v| v.as_str()).unwrap_or("").trim();
            if target.is_empty() {
                return tool_text_result("Missing required parameter: target".into(), true);
            }
            match crate::memory_hub::trace_memory(Path::new(root), target) {
                Ok(bundle) => {
                    tool_json_result(serde_json::to_value(bundle).unwrap_or_else(|_| json!({})))
                }
                Err(e) => tool_text_result(e, true),
            }
        }

        "repo_list" => {
            let repos = crate::memory_hub::load_linked_repos(Path::new(root));
            tool_json_result(json!({ "count": repos.len(), "repos": repos }))
        }

        "repo_context" => {
            let repo = args.get("repo").and_then(|v| v.as_str()).unwrap_or("").trim();
            if repo.is_empty() {
                return tool_text_result("Missing required parameter: repo".into(), true);
            }
            match crate::memory_hub::get_repo_context(Path::new(root), repo) {
                Ok(bundle) => tool_json_result(serde_json::to_value(bundle).unwrap_or_else(|_| json!({}))),
                Err(e) => tool_text_result(e, true),
            }
        }

        _ => tool_text_result(format!("Unknown tool: {}", name), true),
    }
}

fn run_deterministic_style_check(content: &str) -> Vec<Value> {
    let fillers: &[(&str, &str)] = &[
        ("very ", "Weak intensifier — consider a stronger single word"),
        ("really ", "Weak intensifier — often removable"),
        ("just ", "Hedge word — test cutting it"),
        ("actually ", "Filler adverb — test cutting it"),
        ("basically ", "Hedge word — remove for sharper prose"),
        ("in order to ", "Wordy — replace with 'to'"),
        ("at the end of the day", "Cliché — state the concrete takeaway"),
        ("game-changer", "Cliché — describe the actual shift"),
        ("delve into", "AI-sounding cliché — use a sharper verb"),
        ("it is important to note", "Throat-clearing — state the point directly"),
    ];
    let mut issues = Vec::new();
    for (idx, line) in content.lines().enumerate() {
        let line_no = idx + 1;
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("```") {
            continue;
        }
        let lower = trimmed.to_lowercase();
        for (needle, hint) in fillers {
            if lower.contains(needle) {
                issues.push(json!({
                    "line": line_no,
                    "category": if needle.contains(' ') && needle.len() > 10 { "cliche" } else { "filler" },
                    "match": needle.trim(),
                    "suggestion": hint
                }));
            }
        }
        let word_count = trimmed.split_whitespace().count();
        if word_count >= 38 && !trimmed.starts_with('|') {
            issues.push(json!({
                "line": line_no,
                "category": "long-sentence",
                "match": format!("{} words on line {}", word_count, line_no),
                "suggestion": "Long dense block — consider splitting for rhythm and breath"
            }));
        }
        if issues.len() >= 60 {
            break;
        }
    }
    issues
}

fn extract_structure(content: &str, kind: &str) -> Value {
    let mut items = Vec::new();
    let mut characters: Vec<String> = Vec::new();

    for (idx, raw) in content.lines().enumerate() {
        let trimmed = raw.trim();
        let line_no = idx + 1;

        if kind == "fountain" {
            let upper = trimmed.to_uppercase();
            if upper.starts_with("INT.")
                || upper.starts_with("EXT.")
                || upper.starts_with("INT./EXT.")
                || upper.starts_with("I/E.")
                || (trimmed.starts_with('.') && trimmed.len() > 1 && !trimmed.starts_with(".."))
            {
                items.push(json!({ "type": "scene", "line": line_no, "label": trimmed.trim_start_matches('.') }));
            } else if trimmed.starts_with('#') {
                let level = trimmed.chars().take_while(|c| *c == '#').count();
                items.push(json!({ "type": "section", "level": level, "line": line_no, "label": trimmed.trim_start_matches('#').trim() }));
            } else if !trimmed.is_empty()
                && trimmed.len() <= 36
                && trimmed.chars().any(|c| c.is_alphabetic())
                && trimmed == upper
                && !trimmed.ends_with(':')
                && !trimmed.starts_with('(')
            {
                let clean_char = trimmed
                    .split('(')
                    .next()
                    .unwrap_or(trimmed)
                    .trim_end_matches('^')
                    .trim()
                    .to_string();
                if !clean_char.is_empty() && !characters.contains(&clean_char) {
                    characters.push(clean_char);
                }
            }
        } else if kind == "av" {
            if trimmed.starts_with("## ") || trimmed.starts_with("### ") || trimmed.starts_with("# ") {
                let level = trimmed.chars().take_while(|c| *c == '#').count();
                items.push(json!({ "type": "beat", "level": level, "line": line_no, "label": trimmed.trim_start_matches('#').trim() }));
            }
        } else if trimmed.starts_with('#') {
            let level = trimmed.chars().take_while(|c| *c == '#').count();
            if level >= 1 && level <= 6 {
                let label = trimmed[level..].trim();
                if !label.is_empty() {
                    items.push(json!({ "type": "heading", "level": level, "line": line_no, "label": label }));
                }
            }
        }
    }

    if kind == "fountain" {
        json!({ "items": items, "characters": characters })
    } else if kind == "av" {
        let words = count_words(content);
        let est_seconds = ((words as f64 / 145.0) * 60.0).round() as u64;
        json!({ "beats": items, "estimatedSpokenSeconds": est_seconds })
    } else {
        json!({ "headings": items })
    }
}

// ── Prompts ──────────────────────────────────────────────────────────────────

fn list_prompts_result() -> Value {
    json!({
        "prompts": [
            {
                "name": "edit_in_voice",
                "description": "Edit a Cadence document using the workspace's saved Voice Profile and style guardrails.",
                "arguments": [
                    { "name": "path", "description": "Workspace-relative path to the document", "required": true },
                    { "name": "goal", "description": "Editorial goal (e.g. tighten pacing, sharpen intro)", "required": false }
                ]
            },
            {
                "name": "script_coverage",
                "description": "Generate concise, professional screenplay coverage on a Fountain script.",
                "arguments": [
                    { "name": "path", "description": "Workspace-relative path to the .fountain script", "required": true }
                ]
            },
            {
                "name": "av_pacing_audit",
                "description": "Audit a spoken AV video script for hook strength, breath length, and visual cue cadence.",
                "arguments": [
                    { "name": "path", "description": "Workspace-relative path to the .av.md script", "required": true }
                ]
            }
        ]
    })
}

fn get_prompt_result(name: &str, args: &Value, root: &str) -> Result<Value, String> {
    let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
    if path.is_empty() {
        return Err("Missing required prompt argument 'path'.".to_string());
    }
    let content = workspace::read_document(root.to_string(), path.to_string())?;
    let meta = read_meta_json(root);

    match name {
        "edit_in_voice" => {
            let goal = args.get("goal").and_then(|v| v.as_str()).unwrap_or("Tighten clarity and flow without flattening the author's voice.");
            let voices = meta.get("voices").cloned().unwrap_or_else(|| json!([]));
            let prompt_text = format!(
                "You are editing the Cadence document `{}`.\nGoal: {}\n\nSaved Voice Profiles:\n{}\n\nWhen ready, use the `propose_edit` tool so the writer can review your changes hunk-by-hunk inside Cadence.\n\n--- DOCUMENT ---\n{}",
                path,
                goal,
                serde_json::to_string_pretty(&voices).unwrap_or_default(),
                content
            );
            Ok(json!({
                "description": format!("Edit {} in the author's Cadence Voice Profile", path),
                "messages": [{ "role": "user", "content": { "type": "text", "text": prompt_text } }]
            }))
        }
        "script_coverage" => {
            let prompt_text = format!(
                "Provide crisp, high-signal screenplay coverage for `{}`. Focus on scene turns, dialogue subtext, pacing, and structural drag. Attach specific line notes using `add_margin_comment`.\n\n--- SCREENPLAY ---\n{}",
                path, content
            );
            Ok(json!({
                "description": format!("Screenplay coverage for {}", path),
                "messages": [{ "role": "user", "content": { "type": "text", "text": prompt_text } }]
            }))
        }
        "av_pacing_audit" => {
            let prompt_text = format!(
                "Audit the spoken AV script `{}` for: (1) 0:00–0:30 hook strength, (2) sentences over 22 spoken words that are hard to deliver in one breath, and (3) visual droughts lacking [B-ROLL]/[VISUAL]/[GFX] cues. Attach notes via `add_margin_comment`.\n\n--- AV SCRIPT ---\n{}",
                path, content
            );
            Ok(json!({
                "description": format!("AV pacing audit for {}", path),
                "messages": [{ "role": "user", "content": { "type": "text", "text": prompt_text } }]
            }))
        }
        _ => Err(format!("Unknown prompt: {}", name)),
    }
}

// ── Stdio MCP CLI Runner (`cadence --mcp --workspace <dir>`) ─────────────────

pub fn run_stdio_cli(args: &[String]) {
    let mut workspace_arg: Option<String> = None;
    let mut safety_mode = McpSafetyMode::DirectWithSnapshots;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--workspace" | "-w" => {
                if i + 1 < args.len() {
                    workspace_arg = Some(args[i + 1].clone());
                    i += 1;
                }
            }
            "--propose-only" => {
                safety_mode = McpSafetyMode::ProposeOnly;
            }
            "--safety" => {
                if i + 1 < args.len() {
                    safety_mode = McpSafetyMode::from_str_lossy(&args[i + 1]);
                    i += 1;
                }
            }
            _ => {}
        }
        i += 1;
    }

    let root = workspace_arg
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("CADENCE_WORKSPACE").ok())
        .or_else(|| workspace::get_default_workspace_path().ok())
        .unwrap_or_else(|| ".".to_string());

    let rt = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("cadence-mcp: failed to start runtime: {}", e);
            std::process::exit(1);
        }
    };

    rt.block_on(async move {
        let http_client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .ok();
        let token = secrets::load_secret(MCP_TOKEN_SECRET_KEY)
            .ok()
            .flatten()
            .unwrap_or_default();

        let stdin = io::stdin();
        let mut stdout = io::stdout();

        for line_res in stdin.lock().lines() {
            let line = match line_res {
                Ok(l) => l,
                Err(_) => break,
            };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let req: Value = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(e) => {
                    let err = jsonrpc_err(Value::Null, -32700, format!("Parse error: {}", e));
                    let _ = writeln!(stdout, "{}", err);
                    let _ = stdout.flush();
                    continue;
                }
            };

            // If live desktop Cadence MCP HTTP server is running for this workspace, proxy to it!
            let mut proxied_response: Option<Option<Value>> = None;
            if !token.is_empty() {
                if let Some(client) = &http_client {
                    if let Ok(raw) = std::fs::read_to_string(discovery_file_path(&root)) {
                        if let Ok(disc) = serde_json::from_str::<McpRuntimeDiscovery>(&raw) {
                            let url = format!("http://127.0.0.1:{}/mcp", disc.port);
                            if let Ok(resp) = client
                                .post(&url)
                                .header(header::AUTHORIZATION, format!("Bearer {}", token))
                                .json(&req)
                                .send()
                                .await
                            {
                                if resp.status() == reqwest::StatusCode::ACCEPTED {
                                    proxied_response = Some(None);
                                } else if resp.status().is_success() {
                                    if let Ok(val) = resp.json::<Value>().await {
                                        proxied_response = Some(Some(val));
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let out_opt = match proxied_response {
                Some(v) => v,
                None => dispatch_jsonrpc(req, &root, &safety_mode, None, None).await,
            };

            if let Some(out) = out_opt {
                if let Ok(serialized) = serde_json::to_string(&out) {
                    let _ = writeln!(stdout, "{}", serialized);
                    let _ = stdout.flush();
                }
            }
        }
    });
}

// ── Tauri IPC Commands ───────────────────────────────────────────────────────

#[tauri::command]
pub fn mcp_get_status(manager: tauri::State<'_, McpServerManager>) -> McpServerStatus {
    manager.snapshot_status()
}

#[tauri::command]
pub async fn mcp_start_server(
    app: AppHandle,
    manager: tauri::State<'_, McpServerManager>,
    root: String,
    port: Option<u16>,
    safety_mode: Option<String>,
) -> Result<McpServerStatus, String> {
    let clean_root = root.trim().to_string();
    if clean_root.is_empty() {
        return Err("Open a workspace folder before enabling Cadence MCP.".to_string());
    }
    let desired_port = port.unwrap_or(DEFAULT_MCP_PORT);

    // Stop any previous listener cleanly
    let old_root = {
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = guard.shutdown_tx.take() {
            let _ = tx.send(());
        }
        guard.running = false;
        guard.workspace_root.clone()
    };
    if !old_root.is_empty() {
        remove_discovery_file(&old_root);
    }

    let addr = SocketAddr::from(([127, 0, 0, 1], desired_port));
    let listener = TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Could not bind localhost MCP port {}: {}", desired_port, e))?;
    let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(desired_port);

    let (tx, rx) = oneshot::channel::<()>();
    {
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.running = true;
        guard.port = bound_port;
        guard.workspace_root = clean_root.clone();
        if let Some(sm) = safety_mode.as_deref() {
            guard.safety_mode = McpSafetyMode::from_str_lossy(sm);
        }
        guard.app_handle = Some(app);
        guard.shutdown_tx = Some(tx);
    }

    write_discovery_file(&clean_root, bound_port);

    let router = manager.build_router();
    let mgr_clone = manager.inner().clone();
    let root_clone = clean_root.clone();

    tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = rx.await;
            })
            .await;
        let mut guard = mgr_clone.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.running = false;
        guard.shutdown_tx = None;
        remove_discovery_file(&root_clone);
    });

    Ok(manager.snapshot_status())
}

#[tauri::command]
pub fn mcp_stop_server(manager: tauri::State<'_, McpServerManager>) -> McpServerStatus {
    let old_root = {
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = guard.shutdown_tx.take() {
            let _ = tx.send(());
        }
        guard.running = false;
        guard.workspace_root.clone()
    };
    if !old_root.is_empty() {
        remove_discovery_file(&old_root);
    }
    manager.snapshot_status()
}

#[tauri::command]
pub fn mcp_set_safety_mode(
    manager: tauri::State<'_, McpServerManager>,
    safety_mode: String,
) -> McpServerStatus {
    {
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.safety_mode = McpSafetyMode::from_str_lossy(&safety_mode);
    }
    manager.snapshot_status()
}

#[tauri::command]
pub fn mcp_regenerate_token(manager: tauri::State<'_, McpServerManager>) -> McpServerStatus {
    let fresh = format!("cad_{}", generate_hex_token(24));
    let _ = secrets::store_secret(MCP_TOKEN_SECRET_KEY, &fresh);
    {
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.token = fresh;
    }
    manager.snapshot_status()
}

#[tauri::command]
pub fn mcp_sync_active_context(
    manager: tauri::State<'_, McpServerManager>,
    workspace_root: Option<String>,
    active_path: String,
    selected_text: String,
    cursor_line: usize,
) {
    let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(root) = workspace_root {
        let clean = root.trim().to_string();
        if !clean.is_empty() && clean != guard.workspace_root {
            if guard.running && !guard.workspace_root.is_empty() {
                remove_discovery_file(&guard.workspace_root);
            }
            guard.workspace_root = clean.clone();
            if guard.running {
                write_discovery_file(&clean, guard.port);
            }
        }
    }
    guard.active_ctx = ActiveEditorContext {
        active_path,
        selected_text,
        cursor_line,
        updated_at: Utc::now().to_rfc3339(),
    };
}

// ── Built-in GitHub Release Update Checker ───────────────────────────────────

fn parse_semver_tuple(raw: &str) -> (u64, u64, u64) {
    let clean = raw.trim().trim_start_matches(['v', 'V']);
    let core = clean.split('-').next().unwrap_or(clean);
    let mut parts = core.split('.').map(|s| s.parse::<u64>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

#[tauri::command]
pub async fn check_latest_release() -> Result<LatestReleaseInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .user_agent(format!("Cadence/{}", current))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let mut req = client
        .get("https://api.github.com/repos/ap9000/cadence/releases/latest")
        .header(header::ACCEPT, "application/vnd.github+json");
    if let Some(tok) = crate::updater::resolve_github_token() {
        req = req.header(header::AUTHORIZATION, format!("Bearer {}", tok));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub Releases: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub Releases returned HTTP {}", resp.status()));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub release payload: {}", e))?;

    let tag = body
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or(&current)
        .trim_start_matches(['v', 'V'])
        .to_string();
    let url = body
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("https://github.com/ap9000/cadence/releases")
        .to_string();
    let notes = body
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let published_at = body
        .get("published_at")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let has_update = parse_semver_tuple(&tag) > parse_semver_tuple(&current);

    Ok(LatestReleaseInfo {
        current_version: current,
        latest_version: tag,
        has_update,
        release_url: url,
        notes,
        published_at,
    })
}

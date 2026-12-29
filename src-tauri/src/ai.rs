use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Emitter;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::watch;

use crate::local_tools::{augmented_path_env, resolve_binary};
use crate::secrets;

static ACTIVE_AI_REQUESTS: OnceLock<Mutex<HashMap<String, watch::Sender<bool>>>> = OnceLock::new();

fn active_requests() -> &'static Mutex<HashMap<String, watch::Sender<bool>>> {
    ACTIVE_AI_REQUESTS.get_or_init(|| Mutex::new(HashMap::new()))
}

struct RequestGuard {
    request_id: String,
}

impl Drop for RequestGuard {
    fn drop(&mut self) {
        let mut map = active_requests()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.remove(&self.request_id);
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRequest {
    /// "gemini" | "anthropic" | "openai" | "openrouter" | "openai-compat" | "agy-cli" | "claude-cli" | "codex-cli" | "gemini-cli" | "ollama" | "lmstudio"
    pub provider: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub model: String,
    pub system_prompt: String,
    pub user_prompt: String,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub cli_path: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AiUsage {
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiResponse {
    pub text: String,
    pub model: String,
    pub provider: String,
    pub usage: Option<AiUsage>,
    pub finish_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamChunk {
    pub request_id: String,
    pub delta: String,
    pub done: bool,
    pub usage: Option<AiUsage>,
    pub finish_reason: Option<String>,
    pub error: Option<String>,
}

pub fn provider_requires_explicit_key(provider: &str) -> bool {
    matches!(provider, "gemini" | "anthropic" | "openai")
}

/// Resolves an API key from the request or falls back to OS Keychain when empty or `"__keychain__"`.
pub fn resolve_api_key(provider: &str, explicit: &str) -> Result<Option<String>, String> {
    let trimmed = explicit.trim();
    if !trimmed.is_empty() && trimmed != "__keychain__" {
        return Ok(Some(trimmed.to_string()));
    }
    secrets::load_ai_api_key(provider)
}

fn require_api_key(provider: &str, explicit: &str, missing_msg: &str) -> Result<String, String> {
    resolve_api_key(provider, explicit)?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| missing_msg.to_string())
}

/// Returns true for OpenAI reasoning model families that require `max_completion_tokens`
/// and reject non-default `temperature`.
pub fn is_openai_reasoning_model(model: &str) -> bool {
    let lower = model.trim().to_lowercase();
    let short = lower.rsplit('/').next().unwrap_or(&lower);
    short.starts_with("o1")
        || short.starts_with("o3")
        || short.starts_with("o4")
        || short.starts_with("gpt-5")
}

/// Strips `<think>...</think>` reasoning blocks emitted by local reasoning models (DeepSeek-R1, Qwen3, QwQ).
pub fn strip_think_blocks(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("<think>") {
        out.push_str(&rest[..start]);
        let after_start = &rest[start + "<think>".len()..];
        if let Some(end) = after_start.find("</think>") {
            rest = &after_start[end + "</think>".len()..];
        } else {
            // Unclosed think tag: drop trailing reasoning content
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out.trim().to_string()
}

/// Streaming filter that suppresses `<think>...</think>` chunks even when tags span chunk boundaries.
struct ThinkStreamFilter {
    in_think: bool,
    pending: String,
}

impl ThinkStreamFilter {
    fn new() -> Self {
        Self {
            in_think: false,
            pending: String::new(),
        }
    }

    fn push(&mut self, chunk: &str) -> String {
        self.pending.push_str(chunk);
        let mut emit = String::new();

        loop {
            if self.in_think {
                if let Some(end) = self.pending.find("</think>") {
                    self.pending.drain(..end + "</think>".len());
                    self.in_think = false;
                } else {
                    // Keep last 8 chars in case `</think>` is split across chunks
                    if self.pending.len() > 8 {
                        let cut = floor_char_boundary(&self.pending, self.pending.len() - 8);
                        self.pending.drain(..cut);
                    }
                    break;
                }
            } else if let Some(start) = self.pending.find("<think>") {
                emit.push_str(&self.pending[..start]);
                self.pending.drain(..start + "<think>".len());
                self.in_think = true;
            } else if let Some(lt) = self.pending.rfind('<') {
                // Only buffer tail if it could be a partial `<think>` prefix
                let tail = &self.pending[lt..];
                if "<think>".starts_with(tail) {
                    emit.push_str(&self.pending[..lt]);
                    self.pending.drain(..lt);
                    break;
                } else {
                    emit.push_str(&self.pending);
                    self.pending.clear();
                    break;
                }
            } else {
                emit.push_str(&self.pending);
                self.pending.clear();
                break;
            }
        }

        emit
    }

    fn finish(&mut self) -> String {
        if self.in_think {
            self.pending.clear();
            String::new()
        } else {
            std::mem::take(&mut self.pending)
        }
    }
}

fn floor_char_boundary(s: &str, mut idx: usize) -> usize {
    if idx >= s.len() {
        return s.len();
    }
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn parse_json_or_http_error(provider_label: &str, status: reqwest::StatusCode, raw: &str) -> Result<Value, String> {
    match serde_json::from_str::<Value>(raw) {
        Ok(val) => Ok(val),
        Err(_) => {
            let snippet: String = raw.trim().chars().take(240).collect();
            if snippet.is_empty() {
                Err(format!("{} returned HTTP {} with empty body.", provider_label, status))
            } else {
                Err(format!("{} error ({}): {}", provider_label, status, snippet))
            }
        }
    }
}

fn resolve_openai_compat_chat_url(base_url: Option<&str>) -> Result<String, String> {
    let base = base_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Custom OpenAI-compatible provider requires a Base URL in Settings.".to_string())?
        .trim_end_matches('/');

    if base.ends_with("/chat/completions") {
        Ok(base.to_string())
    } else if base.ends_with("/v1") {
        Ok(format!("{}/chat/completions", base))
    } else {
        Ok(format!("{}/v1/chat/completions", base))
    }
}

fn build_openai_chat_body(
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
    temperature: f32,
    max_tokens: u32,
    stream: bool,
    include_stream_usage: bool,
    respect_reasoning_family: bool,
) -> Value {
    let is_reasoning = respect_reasoning_family && is_openai_reasoning_model(model);
    let mut obj = serde_json::Map::new();
    obj.insert("model".into(), json!(model));
    obj.insert(
        "messages".into(),
        json!([
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ]),
    );
    if is_reasoning {
        obj.insert("max_completion_tokens".into(), json!(max_tokens));
    } else {
        obj.insert("temperature".into(), json!(temperature));
        obj.insert("max_tokens".into(), json!(max_tokens));
    }
    if stream {
        obj.insert("stream".into(), json!(true));
        if include_stream_usage {
            obj.insert("stream_options".into(), json!({ "include_usage": true }));
        }
    }
    Value::Object(obj)
}

#[tauri::command]
pub fn ai_cancel(request_id: String) -> Result<bool, String> {
    let id = request_id.trim();
    if id.is_empty() {
        return Ok(false);
    }
    let map = active_requests()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(tx) = map.get(id) {
        let _ = tx.send(true);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_complete(req: AiRequest) -> Result<AiResponse, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .unwrap_or_else(|_| Client::new());
    let temperature = req.temperature.unwrap_or(0.5);
    let max_tokens = req.max_tokens.unwrap_or(2048);

    match req.provider.as_str() {
        "gemini" => {
            let api_key = require_api_key(
                "gemini",
                &req.api_key,
                "Gemini API key is missing. Open Settings to add a key or switch to a detected local CLI.",
            )?;
            call_gemini(&client, &api_key, &req, temperature, max_tokens).await
        }
        "anthropic" => {
            let api_key = require_api_key(
                "anthropic",
                &req.api_key,
                "Anthropic API key is missing. Open Settings to add a key or switch to Claude Code CLI.",
            )?;
            call_anthropic(&client, &api_key, &req, temperature, max_tokens).await
        }
        "openai" => {
            let api_key = require_api_key(
                "openai",
                &req.api_key,
                "OpenAI API key is missing. Open Settings to add a key or switch to Codex CLI.",
            )?;
            call_openai(&client, &api_key, &req, temperature, max_tokens).await
        }
        "openrouter" => {
            let key = require_api_key(
                "openrouter",
                &req.api_key,
                "OpenRouter is not connected yet. Click \"Sign in with OpenRouter\" or save a key in Settings (⌘,).",
            )?;
            call_openrouter(&client, &key, &req, temperature, max_tokens).await
        }
        "openai-compat" => {
            let key = resolve_api_key("openai-compat", &req.api_key)?;
            call_openai_compat(&client, key.as_deref(), &req, temperature, max_tokens).await
        }
        "ollama" => call_ollama(&client, &req, temperature, max_tokens).await,
        "lmstudio" => call_lmstudio(&client, &req, temperature, max_tokens).await,
        "agy-cli" => call_agy_cli(&req, None).await,
        "claude-cli" => call_claude_cli(&req, None).await,
        "codex-cli" => call_codex_cli(&req, None).await,
        "gemini-cli" => call_gemini_cli(&req, None).await,
        other => Err(format!("Unsupported AI provider: {}", other)),
    }
}

#[tauri::command]
pub async fn ai_complete_stream(
    app: tauri::AppHandle,
    request_id: String,
    req: AiRequest,
) -> Result<AiResponse, String> {
    let clean_req_id = if request_id.trim().is_empty() {
        format!("ai-{}", chrono::Utc::now().timestamp_millis())
    } else {
        request_id.trim().to_string()
    };

    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    {
        let mut map = active_requests()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.insert(clean_req_id.clone(), cancel_tx);
    }
    let _guard = RequestGuard {
        request_id: clean_req_id.clone(),
    };

    let client = Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .unwrap_or_else(|_| Client::new());
    let temperature = req.temperature.unwrap_or(0.5);
    let max_tokens = req.max_tokens.unwrap_or(2048);

    let result = match req.provider.as_str() {
        "gemini" => {
            match require_api_key(
                "gemini",
                &req.api_key,
                "Gemini API key is missing. Open Settings to add a key or switch to a detected local CLI.",
            ) {
                Ok(api_key) => {
                    stream_gemini(&app, &clean_req_id, &client, &api_key, &req, temperature, max_tokens, &mut cancel_rx).await
                }
                Err(e) => Err(e),
            }
        }
        "anthropic" => {
            match require_api_key(
                "anthropic",
                &req.api_key,
                "Anthropic API key is missing. Open Settings to add a key or switch to Claude Code CLI.",
            ) {
                Ok(api_key) => {
                    stream_anthropic(&app, &clean_req_id, &client, &api_key, &req, temperature, max_tokens, &mut cancel_rx).await
                }
                Err(e) => Err(e),
            }
        }
        "openai" => {
            match require_api_key(
                "openai",
                &req.api_key,
                "OpenAI API key is missing. Open Settings to add a key or switch to Codex CLI.",
            ) {
                Ok(api_key) => {
                    let body = build_openai_chat_body(
                        &req.model,
                        &req.system_prompt,
                        &req.user_prompt,
                        temperature,
                        max_tokens,
                        true,
                        true,
                        true,
                    );
                    stream_openai_like(
                        &app,
                        &clean_req_id,
                        &client,
                        "https://api.openai.com/v1/chat/completions",
                        Some(&api_key),
                        &[],
                        body,
                        "openai",
                        &req.model,
                        false,
                        &mut cancel_rx,
                    )
                    .await
                }
                Err(e) => Err(e),
            }
        }
        "openrouter" => {
            match require_api_key(
                "openrouter",
                &req.api_key,
                "OpenRouter is not connected yet. Click \"Sign in with OpenRouter\" or save a key in Settings (⌘,).",
            ) {
                Ok(api_key) => {
                    let model = if req.model.trim().is_empty() {
                        "anthropic/claude-sonnet-4.6".to_string()
                    } else {
                        req.model.clone()
                    };
                    let body = build_openai_chat_body(
                        &model,
                        &req.system_prompt,
                        &req.user_prompt,
                        temperature,
                        max_tokens,
                        true,
                        true,
                        false,
                    );
                    stream_openai_like(
                        &app,
                        &clean_req_id,
                        &client,
                        "https://openrouter.ai/api/v1/chat/completions",
                        Some(&api_key),
                        &[
                            ("HTTP-Referer", "https://cadence.studio"),
                            ("X-Title", "Cadence Studio"),
                        ],
                        body,
                        "openrouter",
                        &model,
                        true,
                        &mut cancel_rx,
                    )
                    .await
                }
                Err(e) => Err(e),
            }
        }
        "openai-compat" => {
            match resolve_openai_compat_chat_url(req.base_url.as_deref()) {
                Ok(url) => {
                    let key = resolve_api_key("openai-compat", &req.api_key).ok().flatten();
                    let body = build_openai_chat_body(
                        &req.model,
                        &req.system_prompt,
                        &req.user_prompt,
                        temperature,
                        max_tokens,
                        true,
                        false,
                        true,
                    );
                    stream_openai_like(
                        &app,
                        &clean_req_id,
                        &client,
                        &url,
                        key.as_deref(),
                        &[],
                        body,
                        "openai-compat",
                        &req.model,
                        true,
                        &mut cancel_rx,
                    )
                    .await
                }
                Err(e) => Err(e),
            }
        }
        "lmstudio" => {
            match resolve_lmstudio_model(&client, &req).await {
                Ok((base, model)) => {
                    let url = if base.ends_with("/v1") {
                        format!("{}/chat/completions", base)
                    } else {
                        format!("{}/v1/chat/completions", base)
                    };
                    let body = build_openai_chat_body(
                        &model,
                        &req.system_prompt,
                        &req.user_prompt,
                        temperature,
                        max_tokens,
                        true,
                        false,
                        false,
                    );
                    stream_openai_like(
                        &app,
                        &clean_req_id,
                        &client,
                        &url,
                        None,
                        &[],
                        body,
                        "lmstudio",
                        &model,
                        true,
                        &mut cancel_rx,
                    )
                    .await
                }
                Err(e) => Err(e),
            }
        }
        "ollama" => {
            stream_ollama(&app, &clean_req_id, &client, &req, temperature, max_tokens, &mut cancel_rx).await
        }
        "agy-cli" => {
            let res = call_agy_cli(&req, Some(&mut cancel_rx)).await;
            if let Ok(ref r) = res {
                emit_chunk(&app, &clean_req_id, r.text.clone(), false, None, None, None);
            }
            res
        }
        "claude-cli" => {
            let res = call_claude_cli(&req, Some(&mut cancel_rx)).await;
            if let Ok(ref r) = res {
                emit_chunk(&app, &clean_req_id, r.text.clone(), false, None, None, None);
            }
            res
        }
        "codex-cli" => {
            let res = call_codex_cli(&req, Some(&mut cancel_rx)).await;
            if let Ok(ref r) = res {
                emit_chunk(&app, &clean_req_id, r.text.clone(), false, None, None, None);
            }
            res
        }
        "gemini-cli" => {
            let res = call_gemini_cli(&req, Some(&mut cancel_rx)).await;
            if let Ok(ref r) = res {
                emit_chunk(&app, &clean_req_id, r.text.clone(), false, None, None, None);
            }
            res
        }
        other => Err(format!("Unsupported AI provider: {}", other)),
    };

    match result {
        Ok(resp) => {
            emit_chunk(
                &app,
                &clean_req_id,
                String::new(),
                true,
                resp.usage.clone(),
                resp.finish_reason.clone(),
                None,
            );
            Ok(resp)
        }
        Err(err) => {
            emit_chunk(
                &app,
                &clean_req_id,
                String::new(),
                true,
                None,
                None,
                Some(err.clone()),
            );
            Err(err)
        }
    }
}

fn emit_chunk(
    app: &tauri::AppHandle,
    request_id: &str,
    delta: String,
    done: bool,
    usage: Option<AiUsage>,
    finish_reason: Option<String>,
    error: Option<String>,
) {
    let _ = app.emit(
        "cadence://ai-chunk",
        AiStreamChunk {
            request_id: request_id.to_string(),
            delta,
            done,
            usage,
            finish_reason,
            error,
        },
    );
}

// ================= NON-STREAMING PROVIDERS =================

async fn call_gemini(
    client: &Client,
    api_key: &str,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
        req.model
    );

    let body = json!({
        "systemInstruction": {
            "parts": [{ "text": req.system_prompt }]
        },
        "contents": [{
            "role": "user",
            "parts": [{ "text": req.user_prompt }]
        }],
        "generationConfig": {
            "temperature": temperature,
            "maxOutputTokens": max_tokens
        }
    });

    let resp = client
        .post(&url)
        .header("x-goog-api-key", api_key)
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Gemini network error: {}", e))?;

    let status = resp.status();
    let raw = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read Gemini response: {}", e))?;
    let val = parse_json_or_http_error("Gemini", status, &raw)?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown Gemini API error");
        return Err(format!("Gemini error ({}): {}", status, msg));
    }

    let text = val["candidates"][0]["content"]["parts"]
        .as_array()
        .map(|parts| {
            parts
                .iter()
                .filter_map(|p| p["text"].as_str())
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default();

    if text.is_empty() {
        return Err("Gemini returned an empty response.".into());
    }

    let usage = extract_gemini_usage(&val);
    let finish_reason = val["candidates"][0]["finishReason"]
        .as_str()
        .map(|s| s.to_string());

    Ok(AiResponse {
        text,
        model: req.model.clone(),
        provider: "gemini".into(),
        usage,
        finish_reason,
    })
}

fn extract_gemini_usage(val: &Value) -> Option<AiUsage> {
    let meta = val.get("usageMetadata")?;
    let input = meta["promptTokenCount"].as_u64();
    let output = meta["candidatesTokenCount"].as_u64();
    if input.is_some() || output.is_some() {
        Some(AiUsage {
            input_tokens: input,
            output_tokens: output,
        })
    } else {
        None
    }
}

async fn call_anthropic(
    client: &Client,
    api_key: &str,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let body = json!({
        "model": req.model,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "system": req.system_prompt,
        "messages": [
            { "role": "user", "content": req.user_prompt }
        ]
    });

    let resp = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Anthropic network error: {}", e))?;

    let status = resp.status();
    let raw = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read Anthropic response: {}", e))?;
    let val = parse_json_or_http_error("Anthropic", status, &raw)?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown Anthropic API error");
        return Err(format!("Anthropic error ({}): {}", status, msg));
    }

    let text = val["content"]
        .as_array()
        .map(|blocks| {
            blocks
                .iter()
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default();

    if text.is_empty() {
        return Err("Anthropic returned an empty response.".into());
    }

    let usage = {
        let input = val["usage"]["input_tokens"].as_u64();
        let output = val["usage"]["output_tokens"].as_u64();
        if input.is_some() || output.is_some() {
            Some(AiUsage {
                input_tokens: input,
                output_tokens: output,
            })
        } else {
            None
        }
    };
    let finish_reason = val["stop_reason"].as_str().map(|s| s.to_string());

    Ok(AiResponse {
        text,
        model: req.model.clone(),
        provider: "anthropic".into(),
        usage,
        finish_reason,
    })
}

fn extract_openai_usage(val: &Value) -> Option<AiUsage> {
    let u = val.get("usage")?;
    let input = u["prompt_tokens"].as_u64().or_else(|| u["input_tokens"].as_u64());
    let output = u["completion_tokens"].as_u64().or_else(|| u["output_tokens"].as_u64());
    if input.is_some() || output.is_some() {
        Some(AiUsage {
            input_tokens: input,
            output_tokens: output,
        })
    } else {
        None
    }
}

async fn call_openai(
    client: &Client,
    api_key: &str,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let body = build_openai_chat_body(
        &req.model,
        &req.system_prompt,
        &req.user_prompt,
        temperature,
        max_tokens,
        false,
        false,
        true,
    );

    let resp = client
        .post("https://api.openai.com/v1/chat/completions")
        .bearer_auth(api_key)
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("OpenAI network error: {}", e))?;

    let status = resp.status();
    let raw = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read OpenAI response: {}", e))?;
    let val = parse_json_or_http_error("OpenAI", status, &raw)?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown OpenAI API error");
        return Err(format!("OpenAI error ({}): {}", status, msg));
    }

    let text = val["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or_default()
        .to_string();

    if text.is_empty() {
        return Err("OpenAI returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model: req.model.clone(),
        provider: "openai".into(),
        usage: extract_openai_usage(&val),
        finish_reason: val["choices"][0]["finish_reason"]
            .as_str()
            .map(|s| s.to_string()),
    })
}

async fn call_openrouter(
    client: &Client,
    api_key: &str,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let model = if req.model.trim().is_empty() {
        "anthropic/claude-sonnet-4.6".to_string()
    } else {
        req.model.clone()
    };

    let body = build_openai_chat_body(
        &model,
        &req.system_prompt,
        &req.user_prompt,
        temperature,
        max_tokens,
        false,
        false,
        false,
    );

    let resp = client
        .post("https://openrouter.ai/api/v1/chat/completions")
        .bearer_auth(api_key)
        .header("content-type", "application/json")
        .header("HTTP-Referer", "https://cadence.studio")
        .header("X-Title", "Cadence Studio")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("OpenRouter network error: {}", e))?;

    let status = resp.status();
    let raw = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read OpenRouter response: {}", e))?;
    let val = parse_json_or_http_error("OpenRouter", status, &raw)?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown OpenRouter API error");
        return Err(format!("OpenRouter error ({}): {}", status, msg));
    }

    let raw_text = val["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or_default();
    let text = strip_think_blocks(raw_text);

    if text.is_empty() {
        let has_reasoning = val["choices"][0]["message"]["reasoning"]
            .as_str()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
            || val["choices"][0]["message"]["reasoning_content"]
                .as_str()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
        if has_reasoning {
            return Err(format!(
                "OpenRouter model '{}' used all {} output tokens on reasoning before replying. Try a non-reasoning model or retry.",
                model, max_tokens
            ));
        }
        return Err(format!(
            "OpenRouter ({}) returned an empty response.",
            model
        ));
    }

    Ok(AiResponse {
        text,
        model,
        provider: "openrouter".into(),
        usage: extract_openai_usage(&val),
        finish_reason: val["choices"][0]["finish_reason"]
            .as_str()
            .map(|s| s.to_string()),
    })
}

async fn call_openai_compat(
    client: &Client,
    api_key: Option<&str>,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let url = resolve_openai_compat_chat_url(req.base_url.as_deref())?;
    let body = build_openai_chat_body(
        &req.model,
        &req.system_prompt,
        &req.user_prompt,
        temperature,
        max_tokens,
        false,
        false,
        true,
    );

    let mut request = client
        .post(&url)
        .header("content-type", "application/json")
        .json(&body);
    if let Some(key) = api_key.filter(|k| !k.trim().is_empty()) {
        request = request.bearer_auth(key);
    }

    let resp = request
        .send()
        .await
        .map_err(|e| format!("OpenAI-compatible endpoint error ({}): {}", url, e))?;

    let status = resp.status();
    let raw = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read OpenAI-compatible response: {}", e))?;
    let val = parse_json_or_http_error("OpenAI-compatible API", status, &raw)?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .or_else(|| val["error"].as_str())
            .unwrap_or("Unknown OpenAI-compatible API error");
        return Err(format!("OpenAI-compatible API error ({}): {}", status, msg));
    }

    let raw_text = val["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or_default();
    let text = strip_think_blocks(raw_text);

    if text.is_empty() {
        return Err("OpenAI-compatible endpoint returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model: req.model.clone(),
        provider: "openai-compat".into(),
        usage: extract_openai_usage(&val),
        finish_reason: val["choices"][0]["finish_reason"]
            .as_str()
            .map(|s| s.to_string()),
    })
}

async fn resolve_ollama_model(client: &Client, req: &AiRequest) -> Result<(String, String), String> {
    let base = req
        .base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:11434")
        .trim_end_matches('/')
        .to_string();

    let model = if req.model.trim().is_empty() || req.model.trim() == "default" {
        let tags_resp = client
            .get(format!("{}/api/tags", base))
            .send()
            .await
            .map_err(|e| format!("Could not reach Ollama at {}: {}", base, e))?;
        let tags_val: Value = tags_resp
            .json()
            .await
            .map_err(|e| format!("Failed to read Ollama models: {}", e))?;
        tags_val["models"][0]["name"]
            .as_str()
            .map(String::from)
            .ok_or_else(|| {
                "Ollama has no models installed. Run `ollama pull llama3.2` first.".to_string()
            })?
    } else {
        req.model.clone()
    };

    Ok((base, model))
}

async fn call_ollama(
    client: &Client,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let (base, model) = resolve_ollama_model(client, req).await?;

    let body = json!({
        "model": model,
        "stream": false,
        "messages": [
            { "role": "system", "content": req.system_prompt },
            { "role": "user", "content": req.user_prompt }
        ],
        "options": {
            "temperature": temperature,
            "num_predict": max_tokens,
            "num_ctx": 16384
        }
    });

    let resp = client
        .post(format!("{}/api/chat", base))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama connection error ({}): {}", base, e))?;

    let status = resp.status();
    let raw = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read Ollama response: {}", e))?;
    let val = parse_json_or_http_error("Ollama", status, &raw)?;

    if !status.is_success() {
        let msg = val["error"].as_str().unwrap_or("Unknown Ollama error");
        return Err(format!("Ollama error ({}): {}", status, msg));
    }

    let raw_text = val["message"]["content"].as_str().unwrap_or_default();
    let text = strip_think_blocks(raw_text);

    if text.is_empty() {
        return Err("Ollama returned an empty response.".into());
    }

    let usage = {
        let input = val["prompt_eval_count"].as_u64();
        let output = val["eval_count"].as_u64();
        if input.is_some() || output.is_some() {
            Some(AiUsage {
                input_tokens: input,
                output_tokens: output,
            })
        } else {
            None
        }
    };

    Ok(AiResponse {
        text,
        model,
        provider: "ollama".into(),
        usage,
        finish_reason: val["done_reason"].as_str().map(|s| s.to_string()),
    })
}

async fn resolve_lmstudio_model(
    client: &Client,
    req: &AiRequest,
) -> Result<(String, String), String> {
    let base = req
        .base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:1234")
        .trim_end_matches('/')
        .to_string();

    let model = if req.model.trim().is_empty() || req.model.trim() == "default" {
        let models_url = if base.ends_with("/v1") {
            format!("{}/models", base)
        } else {
            format!("{}/v1/models", base)
        };
        let models_resp = client
            .get(&models_url)
            .send()
            .await
            .map_err(|e| format!("Could not reach LM Studio at {}: {}", base, e))?;
        let val: Value = models_resp
            .json()
            .await
            .map_err(|e| format!("Failed to read LM Studio models: {}", e))?;
        val["data"][0]["id"]
            .as_str()
            .map(String::from)
            .ok_or_else(|| {
                "LM Studio has no model loaded. Load a model in LM Studio first.".to_string()
            })?
    } else {
        req.model.clone()
    };

    Ok((base, model))
}

async fn call_lmstudio(
    client: &Client,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let (base, model) = resolve_lmstudio_model(client, req).await?;
    let chat_url = if base.ends_with("/v1") {
        format!("{}/chat/completions", base)
    } else {
        format!("{}/v1/chat/completions", base)
    };

    let body = json!({
        "model": model,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "messages": [
            { "role": "system", "content": req.system_prompt },
            { "role": "user", "content": req.user_prompt }
        ]
    });

    let resp = client
        .post(&chat_url)
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("LM Studio connection error ({}): {}", base, e))?;

    let status = resp.status();
    let raw = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read LM Studio response: {}", e))?;
    let val = parse_json_or_http_error("LM Studio", status, &raw)?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .or_else(|| val["error"].as_str())
            .unwrap_or("Unknown LM Studio error");
        return Err(format!("LM Studio error ({}): {}", status, msg));
    }

    let raw_text = val["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or_default();
    let text = strip_think_blocks(raw_text);

    if text.is_empty() {
        return Err("LM Studio returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model,
        provider: "lmstudio".into(),
        usage: extract_openai_usage(&val),
        finish_reason: val["choices"][0]["finish_reason"]
            .as_str()
            .map(|s| s.to_string()),
    })
}

// ================= STREAMING PROVIDERS =================

async fn next_chunk_or_cancel(
    resp: &mut reqwest::Response,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<Option<Vec<u8>>, String> {
    if *cancel_rx.borrow() {
        return Err("Request cancelled.".into());
    }
    tokio::select! {
        changed = cancel_rx.changed() => {
            if changed.is_ok() && *cancel_rx.borrow() {
                Err("Request cancelled.".into())
            } else {
                Ok(None)
            }
        }
        chunk_res = resp.chunk() => {
            chunk_res
                .map(|opt| opt.map(|b| b.to_vec()))
                .map_err(|e| format!("Stream read error: {}", e))
        }
    }
}

async fn stream_openai_like(
    app: &tauri::AppHandle,
    request_id: &str,
    client: &Client,
    url: &str,
    api_key: Option<&str>,
    extra_headers: &[(&str, &str)],
    body: Value,
    provider: &str,
    model: &str,
    strip_think: bool,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<AiResponse, String> {
    let mut request = client
        .post(url)
        .header("content-type", "application/json")
        .json(&body);
    if let Some(key) = api_key.filter(|k| !k.trim().is_empty()) {
        request = request.bearer_auth(key);
    }
    for (k, v) in extra_headers {
        request = request.header(*k, *v);
    }

    let mut resp = tokio::select! {
        _ = cancel_rx.changed() => return Err("Request cancelled.".into()),
        r = request.send() => r.map_err(|e| format!("{} network error: {}", provider, e))?,
    };

    let status = resp.status();
    if !status.is_success() {
        let raw = resp.text().await.unwrap_or_default();
        let val = parse_json_or_http_error(provider, status, &raw)?;
        let msg = val["error"]["message"]
            .as_str()
            .or_else(|| val["error"].as_str())
            .unwrap_or("Unknown API error");
        return Err(format!("{} error ({}): {}", provider, status, msg));
    }

    let mut buffer = String::new();
    let mut full_text = String::new();
    let mut usage: Option<AiUsage> = None;
    let mut finish_reason: Option<String> = None;
    let mut think_filter = ThinkStreamFilter::new();

    while let Some(chunk) = next_chunk_or_cancel(&mut resp, cancel_rx).await? {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(nl) = buffer.find('\n') {
            let line = buffer[..nl].trim().to_string();
            buffer.drain(..=nl);
            if !line.starts_with("data:") {
                continue;
            }
            let payload = line[5..].trim();
            if payload.is_empty() || payload == "[DONE]" {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(payload) {
                if let Some(u) = extract_openai_usage(&val) {
                    usage = Some(u);
                }
                if let Some(fr) = val["choices"][0]["finish_reason"].as_str() {
                    if !fr.is_empty() {
                        finish_reason = Some(fr.to_string());
                    }
                }
                if let Some(delta) = val["choices"][0]["delta"]["content"].as_str() {
                    let clean = if strip_think {
                        think_filter.push(delta)
                    } else {
                        delta.to_string()
                    };
                    if !clean.is_empty() {
                        full_text.push_str(&clean);
                        emit_chunk(app, request_id, clean, false, None, None, None);
                    }
                }
            }
        }
    }

    if strip_think {
        let rem = think_filter.finish();
        if !rem.is_empty() {
            full_text.push_str(&rem);
            emit_chunk(app, request_id, rem, false, None, None, None);
        }
    }

    let final_text = if strip_think {
        full_text.trim().to_string()
    } else {
        full_text
    };

    if final_text.is_empty() {
        return Err(format!("{} returned an empty stream response.", provider));
    }

    Ok(AiResponse {
        text: final_text,
        model: model.to_string(),
        provider: provider.to_string(),
        usage,
        finish_reason,
    })
}

async fn stream_anthropic(
    app: &tauri::AppHandle,
    request_id: &str,
    client: &Client,
    api_key: &str,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<AiResponse, String> {
    let body = json!({
        "model": req.model,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "stream": true,
        "system": req.system_prompt,
        "messages": [
            { "role": "user", "content": req.user_prompt }
        ]
    });

    let request = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .header("content-type", "application/json")
        .json(&body);

    let mut resp = tokio::select! {
        _ = cancel_rx.changed() => return Err("Request cancelled.".into()),
        r = request.send() => r.map_err(|e| format!("Anthropic network error: {}", e))?,
    };

    let status = resp.status();
    if !status.is_success() {
        let raw = resp.text().await.unwrap_or_default();
        let val = parse_json_or_http_error("Anthropic", status, &raw)?;
        let msg = val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown Anthropic API error");
        return Err(format!("Anthropic error ({}): {}", status, msg));
    }

    let mut buffer = String::new();
    let mut full_text = String::new();
    let mut input_tokens: Option<u64> = None;
    let mut output_tokens: Option<u64> = None;
    let mut finish_reason: Option<String> = None;

    while let Some(chunk) = next_chunk_or_cancel(&mut resp, cancel_rx).await? {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(nl) = buffer.find('\n') {
            let line = buffer[..nl].trim().to_string();
            buffer.drain(..=nl);
            if !line.starts_with("data:") {
                continue;
            }
            let payload = line[5..].trim();
            if payload.is_empty() {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(payload) {
                match val["type"].as_str() {
                    Some("message_start") => {
                        if let Some(n) = val["message"]["usage"]["input_tokens"].as_u64() {
                            input_tokens = Some(n);
                        }
                    }
                    Some("content_block_delta") => {
                        if let Some(delta) = val["delta"]["text"].as_str() {
                            if !delta.is_empty() {
                                full_text.push_str(delta);
                                emit_chunk(app, request_id, delta.to_string(), false, None, None, None);
                            }
                        }
                    }
                    Some("message_delta") => {
                        if let Some(sr) = val["delta"]["stop_reason"].as_str() {
                            finish_reason = Some(sr.to_string());
                        }
                        if let Some(n) = val["usage"]["output_tokens"].as_u64() {
                            output_tokens = Some(n);
                        }
                    }
                    Some("error") => {
                        let msg = val["error"]["message"]
                            .as_str()
                            .unwrap_or("Anthropic stream error");
                        return Err(format!("Anthropic stream error: {}", msg));
                    }
                    _ => {}
                }
            }
        }
    }

    if full_text.is_empty() {
        return Err("Anthropic returned an empty stream response.".into());
    }

    let usage = if input_tokens.is_some() || output_tokens.is_some() {
        Some(AiUsage {
            input_tokens,
            output_tokens,
        })
    } else {
        None
    };

    Ok(AiResponse {
        text: full_text,
        model: req.model.clone(),
        provider: "anthropic".into(),
        usage,
        finish_reason,
    })
}

async fn stream_gemini(
    app: &tauri::AppHandle,
    request_id: &str,
    client: &Client,
    api_key: &str,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<AiResponse, String> {
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:streamGenerateContent?alt=sse",
        req.model
    );

    let body = json!({
        "systemInstruction": {
            "parts": [{ "text": req.system_prompt }]
        },
        "contents": [{
            "role": "user",
            "parts": [{ "text": req.user_prompt }]
        }],
        "generationConfig": {
            "temperature": temperature,
            "maxOutputTokens": max_tokens
        }
    });

    let request = client
        .post(&url)
        .header("x-goog-api-key", api_key)
        .header("content-type", "application/json")
        .json(&body);

    let mut resp = tokio::select! {
        _ = cancel_rx.changed() => return Err("Request cancelled.".into()),
        r = request.send() => r.map_err(|e| format!("Gemini network error: {}", e))?,
    };

    let status = resp.status();
    if !status.is_success() {
        let raw = resp.text().await.unwrap_or_default();
        let val = parse_json_or_http_error("Gemini", status, &raw)?;
        let msg = val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown Gemini API error");
        return Err(format!("Gemini error ({}): {}", status, msg));
    }

    let mut buffer = String::new();
    let mut full_text = String::new();
    let mut usage: Option<AiUsage> = None;
    let mut finish_reason: Option<String> = None;

    while let Some(chunk) = next_chunk_or_cancel(&mut resp, cancel_rx).await? {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(nl) = buffer.find('\n') {
            let line = buffer[..nl].trim().to_string();
            buffer.drain(..=nl);
            if !line.starts_with("data:") {
                continue;
            }
            let payload = line[5..].trim();
            if payload.is_empty() {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(payload) {
                if let Some(u) = extract_gemini_usage(&val) {
                    usage = Some(u);
                }
                if let Some(fr) = val["candidates"][0]["finishReason"].as_str() {
                    if !fr.is_empty() {
                        finish_reason = Some(fr.to_string());
                    }
                }
                if let Some(parts) = val["candidates"][0]["content"]["parts"].as_array() {
                    for part in parts {
                        if let Some(delta) = part["text"].as_str() {
                            if !delta.is_empty() {
                                full_text.push_str(delta);
                                emit_chunk(app, request_id, delta.to_string(), false, None, None, None);
                            }
                        }
                    }
                }
            }
        }
    }

    if full_text.is_empty() {
        return Err("Gemini returned an empty stream response.".into());
    }

    Ok(AiResponse {
        text: full_text,
        model: req.model.clone(),
        provider: "gemini".into(),
        usage,
        finish_reason,
    })
}

async fn stream_ollama(
    app: &tauri::AppHandle,
    request_id: &str,
    client: &Client,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<AiResponse, String> {
    let (base, model) = resolve_ollama_model(client, req).await?;

    let body = json!({
        "model": model,
        "stream": true,
        "messages": [
            { "role": "system", "content": req.system_prompt },
            { "role": "user", "content": req.user_prompt }
        ],
        "options": {
            "temperature": temperature,
            "num_predict": max_tokens,
            "num_ctx": 16384
        }
    });

    let request = client.post(format!("{}/api/chat", base)).json(&body);
    let mut resp = tokio::select! {
        _ = cancel_rx.changed() => return Err("Request cancelled.".into()),
        r = request.send() => r.map_err(|e| format!("Ollama connection error ({}): {}", base, e))?,
    };

    let status = resp.status();
    if !status.is_success() {
        let raw = resp.text().await.unwrap_or_default();
        let val = parse_json_or_http_error("Ollama", status, &raw)?;
        let msg = val["error"].as_str().unwrap_or("Unknown Ollama error");
        return Err(format!("Ollama error ({}): {}", status, msg));
    }

    let mut buffer = String::new();
    let mut full_text = String::new();
    let mut usage: Option<AiUsage> = None;
    let mut finish_reason: Option<String> = None;
    let mut think_filter = ThinkStreamFilter::new();

    while let Some(chunk) = next_chunk_or_cancel(&mut resp, cancel_rx).await? {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(nl) = buffer.find('\n') {
            let line = buffer[..nl].trim().to_string();
            buffer.drain(..=nl);
            if line.is_empty() {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(&line) {
                if let Some(delta) = val["message"]["content"].as_str() {
                    let clean = think_filter.push(delta);
                    if !clean.is_empty() {
                        full_text.push_str(&clean);
                        emit_chunk(app, request_id, clean, false, None, None, None);
                    }
                }
                if val["done"].as_bool() == Some(true) {
                    let input = val["prompt_eval_count"].as_u64();
                    let output = val["eval_count"].as_u64();
                    if input.is_some() || output.is_some() {
                        usage = Some(AiUsage {
                            input_tokens: input,
                            output_tokens: output,
                        });
                    }
                    finish_reason = val["done_reason"].as_str().map(|s| s.to_string());
                }
            }
        }
    }

    let rem = think_filter.finish();
    if !rem.is_empty() {
        full_text.push_str(&rem);
        emit_chunk(app, request_id, rem, false, None, None, None);
    }

    let trimmed = full_text.trim().to_string();
    if trimmed.is_empty() {
        return Err("Ollama returned an empty response.".into());
    }

    Ok(AiResponse {
        text: trimmed,
        model,
        provider: "ollama".into(),
        usage,
        finish_reason,
    })
}

// ================= HEADLESS CLI PROVIDERS =================

/// Ensures an isolated, per-user empty scratch directory exists (0700 on Unix)
/// so coding-agent CLIs never execute inside or touch the writer's actual workspace files.
fn ensure_cli_sandbox_dir() -> Result<PathBuf, String> {
    let user_tag = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "user".into())
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect::<String>();
    let safe_tag = if user_tag.is_empty() {
        "user".to_string()
    } else {
        user_tag
    };
    let dir = std::env::temp_dir().join(format!("cadence-ai-sandbox-{}", safe_tag));
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to prepare isolated CLI sandbox dir: {}", e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    Ok(dir)
}

fn build_combined_prompt(system_prompt: &str, user_prompt: &str) -> String {
    format!(
        "SYSTEM INSTRUCTIONS (pure text editing only — do not read, create, or modify any files; reply strictly with the requested output):\n{}\n\n---\n\n{}",
        system_prompt.trim(),
        user_prompt.trim()
    )
}

async fn run_cli_process(
    bin: &Path,
    args: &[String],
    stdin_payload: Option<&str>,
    timeout_secs: u64,
    cancel_rx: Option<&mut watch::Receiver<bool>>,
) -> Result<(bool, String, String), String> {
    let sandbox = ensure_cli_sandbox_dir()?;

    let mut cmd = Command::new(bin);
    cmd.args(args)
        .current_dir(&sandbox)
        .env("PATH", augmented_path_env())
        .env("NO_COLOR", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    if stdin_payload.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch {}: {}", bin.display(), e))?;

    if let Some(input) = stdin_payload {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(input.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
    }

    let wait_fut = tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output());

    let output = if let Some(rx) = cancel_rx {
        if *rx.borrow() {
            return Err("Request cancelled.".into());
        }
        tokio::select! {
            changed = rx.changed() => {
                if changed.is_ok() && *rx.borrow() {
                    return Err("Request cancelled.".into());
                }
                return Err("Request cancelled.".into());
            }
            res = wait_fut => {
                res.map_err(|_| format!("{} timed out after {}s.", bin.display(), timeout_secs))?
                    .map_err(|e| format!("Error waiting for {}: {}", bin.display(), e))?
            }
        }
    } else {
        wait_fut
            .await
            .map_err(|_| format!("{} timed out after {}s.", bin.display(), timeout_secs))?
            .map_err(|e| format!("Error waiting for {}: {}", bin.display(), e))?
    };

    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();

    Ok((output.status.success(), stdout, stderr))
}

fn extract_json_text_field(val: &Value) -> Option<String> {
    for key in ["result", "response", "text", "output", "content"] {
        if let Some(s) = val.get(key).and_then(|v| v.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    if let Some(s) = val["message"]["content"].as_str() {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(arr) = val["content"].as_array() {
        let joined: String = arr
            .iter()
            .filter_map(|item| item["text"].as_str())
            .collect::<Vec<_>>()
            .join("");
        if !joined.trim().is_empty() {
            return Some(joined.trim().to_string());
        }
    }
    None
}

pub fn extract_cli_text(stdout: &str) -> String {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        if let Some(extracted) = extract_json_text_field(&val) {
            return strip_think_blocks(&extracted);
        }
    }
    for line in trimmed.lines().rev() {
        let candidate = line.trim();
        if candidate.starts_with('{') && candidate.ends_with('}') {
            if let Ok(val) = serde_json::from_str::<Value>(candidate) {
                if let Some(extracted) = extract_json_text_field(&val) {
                    return strip_think_blocks(&extracted);
                }
            }
        }
    }
    strip_think_blocks(trimmed)
}

fn format_cli_error(label: &str, bin_name: &str, stderr: &str, stdout: &str) -> String {
    let detail = if !stderr.trim().is_empty() {
        stderr.trim()
    } else {
        stdout.trim()
    };
    let lower = detail.to_lowercase();
    if lower.contains("login")
        || lower.contains("sign in")
        || lower.contains("not authenticated")
        || lower.contains("unauthorized")
        || lower.contains("api key")
        || lower.contains("auth")
    {
        return format!(
            "{} is not signed in yet. Open your terminal, run `{}` once to authenticate, then try again.",
            label, bin_name
        );
    }
    let snippet: String = detail.chars().take(280).collect();
    if snippet.is_empty() {
        format!("{} exited with an error.", label)
    } else {
        format!("{} failed: {}", label, snippet)
    }
}

async fn call_agy_cli(
    req: &AiRequest,
    cancel_rx: Option<&mut watch::Receiver<bool>>,
) -> Result<AiResponse, String> {
    let bin = resolve_binary("agy", req.cli_path.as_deref())
        .await
        .ok_or_else(|| "Antigravity CLI (`agy`) was not found on this machine. Install it or choose another provider in Settings.".to_string())?;

    // Always pass full prompt via stdin so private prose is never exposed in `ps aux`
    let combined = build_combined_prompt(&req.system_prompt, &req.user_prompt);
    let mut args = vec![
        "-p".to_string(),
        "Follow the editorial instructions provided on stdin.".to_string(),
        "--output-format".to_string(),
        "json".to_string(),
    ];

    let model = req.model.trim();
    if !model.is_empty() && model != "default" {
        args.push("--model".to_string());
        args.push(model.to_string());
    }

    let (ok, stdout, stderr) = run_cli_process(&bin, &args, Some(&combined), 120, cancel_rx).await?;
    if !ok {
        return Err(format_cli_error("Antigravity CLI", "agy", &stderr, &stdout));
    }

    let text = extract_cli_text(&stdout);
    if text.is_empty() {
        return Err("Antigravity CLI returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model: if model.is_empty() {
            "default".into()
        } else {
            model.into()
        },
        provider: "agy-cli".into(),
        usage: None,
        finish_reason: Some("stop".into()),
    })
}

async fn call_claude_cli(
    req: &AiRequest,
    mut cancel_rx: Option<&mut watch::Receiver<bool>>,
) -> Result<AiResponse, String> {
    let bin = resolve_binary("claude", req.cli_path.as_deref())
        .await
        .ok_or_else(|| "Claude Code CLI (`claude`) was not found on this machine. Install it or choose another provider in Settings.".to_string())?;

    // Pass combined prompt via stdin (never passing private prose in argv / `ps aux`)
    let combined = build_combined_prompt(&req.system_prompt, &req.user_prompt);
    let model = req.model.trim();
    let mut args = vec![
        "-p".to_string(),
        "--output-format".to_string(),
        "json".to_string(),
        "--no-session-persistence".to_string(),
        "--tools".to_string(),
        "".to_string(),
        "--permission-mode".to_string(),
        "dontAsk".to_string(),
    ];
    if !model.is_empty() && model != "default" {
        args.push("--model".to_string());
        args.push(model.to_string());
    }

    let (mut ok, mut stdout, mut stderr) =
        run_cli_process(&bin, &args, Some(&combined), 120, cancel_rx.as_deref_mut()).await?;

    let err_lower = stderr.to_lowercase();
    if !ok && (err_lower.contains("unknown option") || err_lower.contains("unrecognized")) {
        let mut fallback_args = vec![
            "-p".to_string(),
            "--output-format".to_string(),
            "json".to_string(),
        ];
        if !model.is_empty() && model != "default" {
            fallback_args.push("--model".to_string());
            fallback_args.push(model.to_string());
        }
        (ok, stdout, stderr) = run_cli_process(
            &bin,
            &fallback_args,
            Some(&combined),
            120,
            cancel_rx,
        )
        .await?;
    }

    if !ok {
        return Err(format_cli_error("Claude Code CLI", "claude", &stderr, &stdout));
    }

    let text = extract_cli_text(&stdout);
    if text.is_empty() {
        return Err("Claude Code CLI returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model: if model.is_empty() {
            "default".into()
        } else {
            model.into()
        },
        provider: "claude-cli".into(),
        usage: None,
        finish_reason: Some("stop".into()),
    })
}

async fn call_codex_cli(
    req: &AiRequest,
    mut cancel_rx: Option<&mut watch::Receiver<bool>>,
) -> Result<AiResponse, String> {
    let bin = resolve_binary("codex", req.cli_path.as_deref())
        .await
        .ok_or_else(|| "Codex CLI (`codex`) was not found on this machine. Install it or choose another provider in Settings.".to_string())?;

    let combined = build_combined_prompt(&req.system_prompt, &req.user_prompt);
    let model = req.model.trim();
    let sandbox = ensure_cli_sandbox_dir()?;
    let out_file = sandbox.join(format!(
        "codex-last-{}.txt",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));

    let mut args = vec![
        "exec".to_string(),
        "--sandbox".to_string(),
        "read-only".to_string(),
        "--skip-git-repo-check".to_string(),
        "--output-last-message".to_string(),
        out_file.to_string_lossy().into_owned(),
    ];
    if !model.is_empty() && model != "default" {
        args.push("-m".to_string());
        args.push(model.to_string());
    }
    args.push("-".to_string());

    let (mut ok, mut stdout, mut stderr) =
        run_cli_process(&bin, &args, Some(&combined), 120, cancel_rx.as_deref_mut()).await?;

    let err_lower = stderr.to_lowercase();
    if !ok && (err_lower.contains("unexpected argument") || err_lower.contains("unknown option")) {
        let mut fallback_args = vec![
            "exec".to_string(),
            "--sandbox".to_string(),
            "read-only".to_string(),
        ];
        if !model.is_empty() && model != "default" {
            fallback_args.push("-m".to_string());
            fallback_args.push(model.to_string());
        }
        fallback_args.push("-".to_string());
        (ok, stdout, stderr) =
            run_cli_process(&bin, &fallback_args, Some(&combined), 120, cancel_rx).await?;
    }

    let file_text = std::fs::read_to_string(&out_file).ok();
    let _ = std::fs::remove_file(&out_file);

    if !ok {
        return Err(format_cli_error("Codex CLI", "codex", &stderr, &stdout));
    }

    let text = file_text
        .map(|s| strip_think_blocks(&s))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| extract_cli_text(&stdout));

    if text.is_empty() {
        return Err("Codex CLI returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model: if model.is_empty() {
            "default".into()
        } else {
            model.into()
        },
        provider: "codex-cli".into(),
        usage: None,
        finish_reason: Some("stop".into()),
    })
}

async fn call_gemini_cli(
    req: &AiRequest,
    cancel_rx: Option<&mut watch::Receiver<bool>>,
) -> Result<AiResponse, String> {
    let bin = resolve_binary("gemini", req.cli_path.as_deref())
        .await
        .ok_or_else(|| "Gemini CLI (`gemini`) was not found on this machine. Install it or choose another provider in Settings.".to_string())?;

    // Always pass full prompt via stdin so private prose is never exposed in `ps aux`
    let combined = build_combined_prompt(&req.system_prompt, &req.user_prompt);
    let model = req.model.trim();

    let mut args = vec![
        "-p".to_string(),
        "Follow the editorial instructions provided on stdin.".to_string(),
        "--output-format".to_string(),
        "json".to_string(),
    ];
    if !model.is_empty() && model != "default" {
        args.push("-m".to_string());
        args.push(model.to_string());
    }

    let (ok, stdout, stderr) =
        run_cli_process(&bin, &args, Some(&combined), 120, cancel_rx).await?;
    if !ok {
        return Err(format_cli_error("Gemini CLI", "gemini", &stderr, &stdout));
    }

    let text = extract_cli_text(&stdout);
    if text.is_empty() {
        return Err("Gemini CLI returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model: if model.is_empty() {
            "default".into()
        } else {
            model.into()
        },
        provider: "gemini-cli".into(),
        usage: None,
        finish_reason: Some("stop".into()),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelInfo {
    pub id: String,
    pub name: String,
    pub context_length: Option<u64>,
}

fn is_non_chat_model_id(id: &str) -> bool {
    let l = id.to_lowercase();
    l.contains("embedding")
        || l.contains("embed-")
        || l.contains("whisper")
        || l.contains("tts")
        || l.contains("dall-e")
        || l.contains("moderation")
        || l.contains("transcribe")
        || l.contains("realtime")
        || l.contains("image")
        || l.contains("flux")
        || l.contains("stable-diffusion")
        || l.contains("seedance")
        || l.contains("veo")
        || l.contains("sora")
        || l.contains("imagen")
        || l.contains("audio")
        || l.ends_with(":batch")
}

fn openrouter_family_rank(id: &str) -> u8 {
    let l = id.to_lowercase();
    if l.starts_with("anthropic/") {
        0
    } else if l.starts_with("google/") {
        1
    } else if l.starts_with("openai/") {
        2
    } else if l.starts_with("deepseek/") {
        3
    } else if l.starts_with("x-ai/") {
        4
    } else if l.starts_with("meta-llama/") {
        5
    } else if l.starts_with("qwen/") {
        6
    } else if l.starts_with("mistralai/") {
        7
    } else {
        8
    }
}

fn parse_openrouter_models(val: &Value) -> Vec<ProviderModelInfo> {
    let Some(arr) = val["data"].as_array() else {
        return Vec::new();
    };
    let mut rows: Vec<(u8, i64, ProviderModelInfo)> = Vec::new();
    for item in arr {
        let Some(id) = item["id"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        if is_non_chat_model_id(id) {
            continue;
        }
        // Skip explicitly non-text output models (image/audio generators)
        if let Some(out_mods) = item["architecture"]["output_modalities"].as_array() {
            let has_text = out_mods.iter().any(|m| m.as_str() == Some("text"));
            if !has_text {
                continue;
            }
        }
        let name = item["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id)
            .to_string();
        let context_length = item["context_length"]
            .as_u64()
            .or_else(|| item["top_provider"]["context_length"].as_u64());
        let created = item["created"].as_i64().unwrap_or(0);
        rows.push((
            openrouter_family_rank(id),
            created,
            ProviderModelInfo {
                id: id.to_string(),
                name,
                context_length,
            },
        ));
    }
    // Featured families first, newest created first within each family
    rows.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.2.id.cmp(&b.2.id))
    });
    rows.into_iter().map(|(_, _, info)| info).collect()
}

fn resolve_openai_compat_models_url(base_url: Option<&str>) -> Result<String, String> {
    let chat = resolve_openai_compat_chat_url(base_url)?;
    if let Some(prefix) = chat.strip_suffix("/chat/completions") {
        Ok(format!("{}/models", prefix))
    } else {
        Ok(format!("{}/models", chat.trim_end_matches('/')))
    }
}

#[tauri::command]
pub async fn fetch_provider_models(
    provider: String,
    api_key: Option<String>,
    base_url: Option<String>,
) -> Result<Vec<ProviderModelInfo>, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .unwrap_or_else(|_| Client::new());
    let explicit_key = api_key.as_deref().unwrap_or("");

    match provider.trim() {
        "openrouter" => {
            let mut req_builder = client
                .get("https://openrouter.ai/api/v1/models")
                .header("HTTP-Referer", "https://cadence.studio")
                .header("X-Title", "Cadence Studio");
            if let Ok(Some(key)) = resolve_api_key("openrouter", explicit_key) {
                req_builder = req_builder.bearer_auth(key);
            }
            let resp = req_builder
                .send()
                .await
                .map_err(|e| format!("Failed to fetch OpenRouter models: {}", e))?;
            let status = resp.status();
            let raw = resp
                .text()
                .await
                .map_err(|e| format!("Failed to read OpenRouter models: {}", e))?;
            let val = parse_json_or_http_error("OpenRouter", status, &raw)?;
            if !status.is_success() {
                let msg = val["error"]["message"]
                    .as_str()
                    .unwrap_or("Unable to load OpenRouter models.");
                return Err(format!("OpenRouter error ({}): {}", status, msg));
            }
            Ok(parse_openrouter_models(&val))
        }
        "anthropic" => {
            let key = require_api_key(
                "anthropic",
                explicit_key,
                "Add an Anthropic API key to load live Claude models.",
            )?;
            let resp = client
                .get("https://api.anthropic.com/v1/models?limit=100")
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01")
                .send()
                .await
                .map_err(|e| format!("Failed to fetch Anthropic models: {}", e))?;
            let status = resp.status();
            let raw = resp
                .text()
                .await
                .map_err(|e| format!("Failed to read Anthropic models: {}", e))?;
            let val = parse_json_or_http_error("Anthropic", status, &raw)?;
            if !status.is_success() {
                let msg = val["error"]["message"]
                    .as_str()
                    .unwrap_or("Unable to load Anthropic models.");
                return Err(format!("Anthropic error ({}): {}", status, msg));
            }
            let mut models = Vec::new();
            if let Some(arr) = val["data"].as_array() {
                for item in arr {
                    if let Some(id) = item["id"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        let name = item["display_name"]
                            .as_str()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or(id)
                            .to_string();
                        models.push(ProviderModelInfo {
                            id: id.to_string(),
                            name,
                            context_length: None,
                        });
                    }
                }
            }
            Ok(models)
        }
        "gemini" => {
            let key = require_api_key(
                "gemini",
                explicit_key,
                "Add a Gemini API key to load live Gemini models.",
            )?;
            let resp = client
                .get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=100")
                .header("x-goog-api-key", key)
                .send()
                .await
                .map_err(|e| format!("Failed to fetch Gemini models: {}", e))?;
            let status = resp.status();
            let raw = resp
                .text()
                .await
                .map_err(|e| format!("Failed to read Gemini models: {}", e))?;
            let val = parse_json_or_http_error("Gemini", status, &raw)?;
            if !status.is_success() {
                let msg = val["error"]["message"]
                    .as_str()
                    .unwrap_or("Unable to load Gemini models.");
                return Err(format!("Gemini error ({}): {}", status, msg));
            }
            let mut models = Vec::new();
            if let Some(arr) = val["models"].as_array() {
                for item in arr {
                    let supports_gen = item["supportedGenerationMethods"]
                        .as_array()
                        .map(|m| m.iter().any(|v| v.as_str() == Some("generateContent")))
                        .unwrap_or(false);
                    if !supports_gen {
                        continue;
                    }
                    let Some(raw_name) = item["name"].as_str() else {
                        continue;
                    };
                    let id = raw_name.strip_prefix("models/").unwrap_or(raw_name).trim();
                    if !id.to_lowercase().starts_with("gemini") || is_non_chat_model_id(id) {
                        continue;
                    }
                    let name = item["displayName"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(id)
                        .to_string();
                    let context_length = item["inputTokenLimit"].as_u64();
                    models.push(ProviderModelInfo {
                        id: id.to_string(),
                        name,
                        context_length,
                    });
                }
            }
            models.sort_by(|a, b| b.id.cmp(&a.id));
            Ok(models)
        }
        "openai" | "openai-compat" => {
            let is_compat = provider.trim() == "openai-compat";
            let url = if is_compat {
                resolve_openai_compat_models_url(base_url.as_deref())?
            } else {
                "https://api.openai.com/v1/models".to_string()
            };
            let key = if is_compat {
                resolve_api_key("openai-compat", explicit_key).ok().flatten()
            } else {
                Some(require_api_key(
                    "openai",
                    explicit_key,
                    "Add an OpenAI API key to load live models.",
                )?)
            };
            let mut req_builder = client.get(&url);
            if let Some(k) = key.as_deref().filter(|s| !s.trim().is_empty()) {
                req_builder = req_builder.bearer_auth(k);
            }
            let resp = req_builder
                .send()
                .await
                .map_err(|e| format!("Failed to fetch models: {}", e))?;
            let status = resp.status();
            let raw = resp
                .text()
                .await
                .map_err(|e| format!("Failed to read models response: {}", e))?;
            let val = parse_json_or_http_error(
                if is_compat { "Custom API" } else { "OpenAI" },
                status,
                &raw,
            )?;
            if !status.is_success() {
                let msg = val["error"]["message"]
                    .as_str()
                    .unwrap_or("Unable to load models.");
                return Err(format!("Model list error ({}): {}", status, msg));
            }
            let mut rows: Vec<(i64, ProviderModelInfo)> = Vec::new();
            if let Some(arr) = val["data"].as_array() {
                for item in arr {
                    let Some(id) = item["id"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
                        continue;
                    };
                    if is_non_chat_model_id(id) {
                        continue;
                    }
                    if !is_compat {
                        let l = id.to_lowercase();
                        let is_chat = l.starts_with("gpt-")
                            || l.starts_with("o1")
                            || l.starts_with("o3")
                            || l.starts_with("o4")
                            || l.starts_with("chatgpt-");
                        if !is_chat {
                            continue;
                        }
                    }
                    let created = item["created"].as_i64().unwrap_or(0);
                    rows.push((
                        created,
                        ProviderModelInfo {
                            id: id.to_string(),
                            name: id.to_string(),
                            context_length: item["context_length"].as_u64(),
                        },
                    ));
                }
            }
            rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.id.cmp(&b.1.id)));
            Ok(rows.into_iter().map(|(_, info)| info).collect())
        }
        _ => Ok(Vec::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_claude_and_gemini_cli_json_envelopes() {
        let claude_out = r#"{"type":"result","result":"Ready.","session_id":"abc"}"#;
        assert_eq!(extract_cli_text(claude_out), "Ready.");

        let gemini_out = r#"{"response":"Tightened draft.","stats":{}}"#;
        assert_eq!(extract_cli_text(gemini_out), "Tightened draft.");

        let plain = "Plain text fallback";
        assert_eq!(extract_cli_text(plain), "Plain text fallback");
    }

    #[test]
    fn strips_think_blocks_and_detects_reasoning_models() {
        assert_eq!(
            strip_think_blocks("<think>internal chain of thought</think>\nFinal prose."),
            "Final prose."
        );
        assert!(is_openai_reasoning_model("o3-mini"));
        assert!(is_openai_reasoning_model("o4-mini"));
        assert!(is_openai_reasoning_model("gpt-5"));
        assert!(is_openai_reasoning_model("openai/o1-pro"));
        assert!(!is_openai_reasoning_model("gpt-4.1"));

        let mut f = ThinkStreamFilter::new();
        let mut out = String::new();
        out.push_str(&f.push("Hello <thi"));
        out.push_str(&f.push("nk>secret reasoning</thi"));
        out.push_str(&f.push("nk> world!"));
        out.push_str(&f.finish());
        assert_eq!(out, "Hello  world!");
    }

    #[test]
    fn parses_and_prioritizes_openrouter_chat_models() {
        let sample = json!({
            "data": [
                { "id": "openai/gpt-image-2", "name": "GPT Image", "created": 999, "architecture": { "output_modalities": ["image"] } },
                { "id": "other/small-model", "name": "Small", "created": 500, "context_length": 32000 },
                { "id": "google/gemini-3.8-flash", "name": "Gemini 3.8 Flash", "created": 700, "context_length": 1000000 },
                { "id": "anthropic/claude-sonnet-4.6", "name": "Claude Sonnet 4.6", "created": 600, "context_length": 200000 },
                { "id": "anthropic/claude-sonnet-5.6", "name": "Claude Sonnet 5.6", "created": 900, "context_length": 1000000 }
            ]
        });
        let parsed = parse_openrouter_models(&sample);
        let ids: Vec<&str> = parsed.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "anthropic/claude-sonnet-5.6",
                "anthropic/claude-sonnet-4.6",
                "google/gemini-3.8-flash",
                "other/small-model",
            ]
        );
    }
}

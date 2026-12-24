use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::local_tools::{augmented_path_env, resolve_binary};
use crate::oauth::OPENROUTER_API_KEY_KEY;
use crate::secrets;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRequest {
    /// "gemini" | "anthropic" | "openai" | "openrouter" | "agy-cli" | "claude-cli" | "codex-cli" | "gemini-cli" | "ollama" | "lmstudio"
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiResponse {
    pub text: String,
    pub model: String,
    pub provider: String,
}

pub fn provider_requires_explicit_key(provider: &str) -> bool {
    matches!(provider, "gemini" | "anthropic" | "openai")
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
            let api_key = req.api_key.trim();
            if api_key.is_empty() {
                return Err("Gemini API key is missing. Open Settings to add a key or switch to a detected local CLI.".into());
            }
            call_gemini(&client, api_key, &req, temperature, max_tokens).await
        }
        "anthropic" => {
            let api_key = req.api_key.trim();
            if api_key.is_empty() {
                return Err("Anthropic API key is missing. Open Settings to add a key or switch to Claude Code CLI.".into());
            }
            call_anthropic(&client, api_key, &req, temperature, max_tokens).await
        }
        "openai" => {
            let api_key = req.api_key.trim();
            if api_key.is_empty() {
                return Err("OpenAI API key is missing. Open Settings to add a key or switch to Codex CLI.".into());
            }
            call_openai(&client, api_key, &req, temperature, max_tokens).await
        }
        "openrouter" => {
            let key = resolve_openrouter_key(&req.api_key)?;
            call_openrouter(&client, &key, &req, temperature, max_tokens).await
        }
        "ollama" => call_ollama(&client, &req, temperature, max_tokens).await,
        "lmstudio" => call_lmstudio(&client, &req, temperature, max_tokens).await,
        "agy-cli" => call_agy_cli(&req).await,
        "claude-cli" => call_claude_cli(&req).await,
        "codex-cli" => call_codex_cli(&req).await,
        "gemini-cli" => call_gemini_cli(&req).await,
        other => Err(format!("Unsupported AI provider: {}", other)),
    }
}

fn resolve_openrouter_key(explicit: &str) -> Result<String, String> {
    let trimmed = explicit.trim();
    if !trimmed.is_empty() {
        return Ok(trimmed.to_string());
    }
    if let Ok(Some(stored)) = secrets::load_secret(OPENROUTER_API_KEY_KEY) {
        let s = stored.trim();
        if !s.is_empty() {
            return Ok(s.to_string());
        }
    }
    Err("OpenRouter is not connected yet. Click \"Sign in with OpenRouter\" in Settings (⌘,) to connect in one click.".into())
}

async fn call_gemini(
    client: &Client,
    api_key: &str,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
        req.model, api_key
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
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Gemini network error: {}", e))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Gemini response: {}", e))?;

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

    Ok(AiResponse {
        text,
        model: req.model.clone(),
        provider: "gemini".into(),
    })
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
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Anthropic response: {}", e))?;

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

    Ok(AiResponse {
        text,
        model: req.model.clone(),
        provider: "anthropic".into(),
    })
}

async fn call_openai(
    client: &Client,
    api_key: &str,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let body = json!({
        "model": req.model,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "messages": [
            { "role": "system", "content": req.system_prompt },
            { "role": "user", "content": req.user_prompt }
        ]
    });

    let resp = client
        .post("https://api.openai.com/v1/chat/completions")
        .bearer_auth(api_key)
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("OpenAI network error: {}", e))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse OpenAI response: {}", e))?;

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
        "anthropic/claude-sonnet-4".to_string()
    } else {
        req.model.clone()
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
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse OpenRouter response: {}", e))?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown OpenRouter API error");
        return Err(format!("OpenRouter error ({}): {}", status, msg));
    }

    let text = val["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or_default()
        .to_string();

    if text.is_empty() {
        return Err("OpenRouter returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model,
        provider: "openrouter".into(),
    })
}

async fn call_ollama(
    client: &Client,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let base = req
        .base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:11434")
        .trim_end_matches('/');

    let model = if req.model.trim().is_empty() || req.model.trim() == "default" {
        // Auto-pick first installed Ollama model if none explicitly chosen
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
            .ok_or_else(|| "Ollama has no models installed. Run `ollama pull llama3.2` first.".to_string())?
    } else {
        req.model.clone()
    };

    let body = json!({
        "model": model,
        "stream": false,
        "messages": [
            { "role": "system", "content": req.system_prompt },
            { "role": "user", "content": req.user_prompt }
        ],
        "options": {
            "temperature": temperature,
            "num_predict": max_tokens
        }
    });

    let resp = client
        .post(format!("{}/api/chat", base))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama connection error ({}): {}", base, e))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Ollama response: {}", e))?;

    if !status.is_success() {
        let msg = val["error"].as_str().unwrap_or("Unknown Ollama error");
        return Err(format!("Ollama error ({}): {}", status, msg));
    }

    let text = val["message"]["content"]
        .as_str()
        .unwrap_or_default()
        .to_string();

    if text.is_empty() {
        return Err("Ollama returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model,
        provider: "ollama".into(),
    })
}

async fn call_lmstudio(
    client: &Client,
    req: &AiRequest,
    temperature: f32,
    max_tokens: u32,
) -> Result<AiResponse, String> {
    let base = req
        .base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:1234")
        .trim_end_matches('/');

    let model = if req.model.trim().is_empty() || req.model.trim() == "default" {
        let models_resp = client
            .get(format!("{}/v1/models", base))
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
            .ok_or_else(|| "LM Studio has no model loaded. Load a model in LM Studio first.".to_string())?
    } else {
        req.model.clone()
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
        .post(format!("{}/v1/chat/completions", base))
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("LM Studio connection error ({}): {}", base, e))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse LM Studio response: {}", e))?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .or_else(|| val["error"].as_str())
            .unwrap_or("Unknown LM Studio error");
        return Err(format!("LM Studio error ({}): {}", status, msg));
    }

    let text = val["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or_default()
        .to_string();

    if text.is_empty() {
        return Err("LM Studio returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model,
        provider: "lmstudio".into(),
    })
}

/// Ensures an isolated, empty scratch directory exists so coding-agent CLIs
/// never execute inside or touch the writer's actual workspace files.
fn ensure_cli_sandbox_dir() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("cadence-ai-sandbox");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to prepare isolated CLI sandbox dir: {}", e))?;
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

    let output = tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output())
        .await
        .map_err(|_| format!("{} timed out after {}s.", bin.display(), timeout_secs))?
        .map_err(|e| format!("Error waiting for {}: {}", bin.display(), e))?;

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
            return extracted;
        }
    }
    // Check last JSON line in case the CLI printed status lines or JSONL before the final object
    for line in trimmed.lines().rev() {
        let candidate = line.trim();
        if candidate.starts_with('{') && candidate.ends_with('}') {
            if let Ok(val) = serde_json::from_str::<Value>(candidate) {
                if let Some(extracted) = extract_json_text_field(&val) {
                    return extracted;
                }
            }
        }
    }
    trimmed.to_string()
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

async fn call_agy_cli(req: &AiRequest) -> Result<AiResponse, String> {
    let bin = resolve_binary("agy", req.cli_path.as_deref())
        .await
        .ok_or_else(|| "Antigravity CLI (`agy`) was not found on this machine. Install it or choose another provider in Settings.".to_string())?;

    let combined = build_combined_prompt(&req.system_prompt, &req.user_prompt);
    let mut args = vec!["-p".to_string()];
    let stdin_payload = if combined.len() <= 24_000 {
        args.push(combined);
        None
    } else {
        args.push("Follow the editorial instructions provided on stdin.".to_string());
        Some(combined)
    };
    args.push("--output-format".to_string());
    args.push("json".to_string());

    let model = req.model.trim();
    if !model.is_empty() && model != "default" {
        args.push("--model".to_string());
        args.push(model.to_string());
    }

    let (ok, stdout, stderr) = run_cli_process(&bin, &args, stdin_payload.as_deref(), 120).await?;
    if !ok {
        return Err(format_cli_error("Antigravity CLI", "agy", &stderr, &stdout));
    }

    let text = extract_cli_text(&stdout);
    if text.is_empty() {
        return Err("Antigravity CLI returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model: if model.is_empty() { "default".into() } else { model.into() },
        provider: "agy-cli".into(),
    })
}

async fn call_claude_cli(req: &AiRequest) -> Result<AiResponse, String> {
    let bin = resolve_binary("claude", req.cli_path.as_deref())
        .await
        .ok_or_else(|| "Claude Code CLI (`claude`) was not found on this machine. Install it or choose another provider in Settings.".to_string())?;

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
        "--system-prompt".to_string(),
        req.system_prompt.clone(),
    ];
    if !model.is_empty() && model != "default" {
        args.push("--model".to_string());
        args.push(model.to_string());
    }

    let (mut ok, mut stdout, mut stderr) =
        run_cli_process(&bin, &args, Some(&req.user_prompt), 120).await?;

    // Graceful fallback if an older/newer claude build rejects one of the hardening flags
    let err_lower = stderr.to_lowercase();
    if !ok && (err_lower.contains("unknown option") || err_lower.contains("unrecognized")) {
        let combined = build_combined_prompt(&req.system_prompt, &req.user_prompt);
        let mut fallback_args = vec![
            "-p".to_string(),
            "--output-format".to_string(),
            "json".to_string(),
        ];
        if !model.is_empty() && model != "default" {
            fallback_args.push("--model".to_string());
            fallback_args.push(model.to_string());
        }
        (ok, stdout, stderr) = run_cli_process(&bin, &fallback_args, Some(&combined), 120).await?;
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
        model: if model.is_empty() { "default".into() } else { model.into() },
        provider: "claude-cli".into(),
    })
}

async fn call_codex_cli(req: &AiRequest) -> Result<AiResponse, String> {
    let bin = resolve_binary("codex", req.cli_path.as_deref())
        .await
        .ok_or_else(|| "Codex CLI (`codex`) was not found on this machine. Install it or choose another provider in Settings.".to_string())?;

    let combined = build_combined_prompt(&req.system_prompt, &req.user_prompt);
    let model = req.model.trim();

    let mut args = vec![
        "exec".to_string(),
        "--sandbox".to_string(),
        "read-only".to_string(),
        "--skip-git-repo-check".to_string(),
    ];
    if !model.is_empty() && model != "default" {
        args.push("-m".to_string());
        args.push(model.to_string());
    }
    args.push("-".to_string());

    let (mut ok, mut stdout, mut stderr) = run_cli_process(&bin, &args, Some(&combined), 120).await?;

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
        (ok, stdout, stderr) = run_cli_process(&bin, &fallback_args, Some(&combined), 120).await?;
    }

    if !ok {
        return Err(format_cli_error("Codex CLI", "codex", &stderr, &stdout));
    }

    let text = extract_cli_text(&stdout);
    if text.is_empty() {
        return Err("Codex CLI returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model: if model.is_empty() { "default".into() } else { model.into() },
        provider: "codex-cli".into(),
    })
}

async fn call_gemini_cli(req: &AiRequest) -> Result<AiResponse, String> {
    let bin = resolve_binary("gemini", req.cli_path.as_deref())
        .await
        .ok_or_else(|| "Gemini CLI (`gemini`) was not found on this machine. Install it or choose another provider in Settings.".to_string())?;

    let combined = build_combined_prompt(&req.system_prompt, &req.user_prompt);
    let model = req.model.trim();

    let mut args = vec!["-p".to_string()];
    let stdin_payload = if combined.len() <= 24_000 {
        args.push(combined);
        None
    } else {
        args.push("Follow the editorial instructions provided on stdin.".to_string());
        Some(combined)
    };
    args.push("--output-format".to_string());
    args.push("json".to_string());
    if !model.is_empty() && model != "default" {
        args.push("-m".to_string());
        args.push(model.to_string());
    }

    let (ok, stdout, stderr) = run_cli_process(&bin, &args, stdin_payload.as_deref(), 120).await?;
    if !ok {
        return Err(format_cli_error("Gemini CLI", "gemini", &stderr, &stdout));
    }

    let text = extract_cli_text(&stdout);
    if text.is_empty() {
        return Err("Gemini CLI returned an empty response.".into());
    }

    Ok(AiResponse {
        text,
        model: if model.is_empty() { "default".into() } else { model.into() },
        provider: "gemini-cli".into(),
    })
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
}

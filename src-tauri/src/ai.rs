use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRequest {
    pub provider: String, // "gemini" | "anthropic" | "openai"
    pub api_key: String,
    pub model: String,
    pub system_prompt: String,
    pub user_prompt: String,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiResponse {
    pub text: String,
    pub model: String,
    pub provider: String,
}

#[tauri::command]
pub async fn ai_complete(req: AiRequest) -> Result<AiResponse, String> {
    let api_key = req.api_key.trim();
    if api_key.is_empty() {
        return Err("API key is missing. Open Settings to add a key for your selected provider.".into());
    }

    let client = Client::new();
    let temperature = req.temperature.unwrap_or(0.5);
    let max_tokens = req.max_tokens.unwrap_or(2048);

    match req.provider.as_str() {
        "gemini" => call_gemini(&client, api_key, &req, temperature, max_tokens).await,
        "anthropic" => call_anthropic(&client, api_key, &req, temperature, max_tokens).await,
        "openai" => call_openai(&client, api_key, &req, temperature, max_tokens).await,
        other => Err(format!("Unsupported AI provider: {}", other)),
    }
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

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::rngs::OsRng;
use rand::RngCore;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant};
use tauri_plugin_opener::OpenerExt;

use crate::local_tools;
use crate::secrets;

pub const GOOGLE_ACCESS_TOKEN_KEY: &str = "oauth:google:access_token";
pub const GOOGLE_REFRESH_TOKEN_KEY: &str = "oauth:google:refresh_token";
pub const GOOGLE_CLIENT_ID_KEY: &str = "oauth:google:client_id";
pub const GOOGLE_CLIENT_SECRET_KEY: &str = "oauth:google:client_secret";
pub const GITHUB_ACCESS_TOKEN_KEY: &str = "oauth:github:access_token";
pub const OPENROUTER_API_KEY_KEY: &str = "oauth:openrouter:api_key";

const GOOGLE_SCOPES: &str =
    "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email";
const USER_AGENT: &str = "Cadence-Writer/0.1";

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OAuthAccountResult {
    pub provider: String,
    pub account_label: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GithubDeviceChallenge {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub interval: u64,
    pub expires_in: u64,
}

fn random_urlsafe_token(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    OsRng.fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

fn pkce_s256_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

fn encode_form_body(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", urlencoding::encode(k), urlencoding::encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn parse_query_params(target: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some((_, query)) = target.split_once('?') else {
        return map;
    };
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (raw_k, raw_v) = pair.split_once('=').unwrap_or((pair, ""));
        // Query strings may encode spaces as '+' in addition to '%20'
        let k = urlencoding::decode(&raw_k.replace('+', " "))
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| raw_k.to_string());
        let v = urlencoding::decode(&raw_v.replace('+', " "))
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| raw_v.to_string());
        map.insert(k, v);
    }
    map
}

fn build_html_response(status_line: &str, title: &str, body_message: &str) -> String {
    let html = format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>{title}</title>
  <style>
    body {{
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #F8F6F1;
      color: #1F1E1B;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }}
    .card {{
      max-width: 440px;
      padding: 32px 36px;
      border-radius: 12px;
      background: #FFFFFF;
      border: 1px solid #E5E0D5;
      box-shadow: 0 8px 30px rgba(31, 30, 27, 0.06);
      text-align: center;
    }}
    .dot {{
      display: inline-block;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #B4532A;
      margin-bottom: 14px;
    }}
    h1 {{
      margin: 0 0 10px;
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }}
    p {{
      margin: 0;
      font-size: 14px;
      line-height: 1.55;
      color: #5C584F;
    }}
  </style>
</head>
<body>
  <div class="card">
    <div class="dot"></div>
    <h1>{title}</h1>
    <p>{body_message}</p>
  </div>
</body>
</html>"#
    );

    format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
        html.len()
    )
}

fn wait_for_oauth_callback(
    listener: TcpListener,
    expected_state: &str,
    timeout: Duration,
) -> Result<String, String> {
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Failed to configure OAuth callback listener: {}", e))?;

    let deadline = Instant::now() + timeout;

    while Instant::now() < deadline {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

                let mut buf = [0u8; 8192];
                let bytes_read = match stream.read(&mut buf) {
                    Ok(n) if n > 0 => n,
                    _ => continue,
                };

                let request = String::from_utf8_lossy(&buf[..bytes_read]);
                let request_line = request.lines().next().unwrap_or("");
                let target = request_line.split_whitespace().nth(1).unwrap_or("");

                // Ignore browser side requests like /favicon.ico while waiting for /callback
                if !target.starts_with("/callback") {
                    let not_found =
                        "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(not_found.as_bytes());
                    let _ = stream.flush();
                    continue;
                }

                let params = parse_query_params(target);

                if let Some(err_code) = params.get("error") {
                    let detail = params
                        .get("error_description")
                        .cloned()
                        .unwrap_or_else(|| err_code.clone());
                    let resp = build_html_response(
                        "400 Bad Request",
                        "Sign-in Cancelled",
                        "Google did not complete sign-in. You can close this tab and return to Cadence.",
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                    return Err(format!("Google OAuth error: {}", detail));
                }

                let returned_state = params.get("state").map(|s| s.as_str()).unwrap_or("");
                if returned_state != expected_state {
                    let resp = build_html_response(
                        "400 Bad Request",
                        "Verification Failed",
                        "OAuth state verification failed. Please close this tab and retry from Cadence.",
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                    return Err("Google OAuth state mismatch.".into());
                }

                let Some(code) = params.get("code").filter(|c| !c.is_empty()).cloned() else {
                    let resp = build_html_response(
                        "400 Bad Request",
                        "Missing Authorization Code",
                        "Google did not return an authorization code. Please close this tab and try again.",
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                    return Err("Google OAuth callback did not contain an authorization code.".into());
                };

                let resp = build_html_response(
                    "200 OK",
                    "Connected to Cadence",
                    "Connected to Cadence — you can close this tab and return to your desk.",
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
                return Ok(code);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                return Err(format!("OAuth callback listener error: {}", e));
            }
        }
    }

    Err("Timed out waiting for Google sign-in in your browser (180s).".into())
}

#[tauri::command]
pub async fn oauth_start_google(
    app: tauri::AppHandle,
    client_id: String,
    client_secret: Option<String>,
) -> Result<OAuthAccountResult, String> {
    let clean_client_id = client_id.trim().to_string();
    if clean_client_id.is_empty() {
        return Err("Google OAuth Client ID is required.".into());
    }
    let clean_client_secret = client_secret
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let code_verifier = random_urlsafe_token(32);
    let code_challenge = pkce_s256_challenge(&code_verifier);
    let state = random_urlsafe_token(24);

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed to bind local OAuth loopback listener: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to inspect local OAuth port: {}", e))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{}/callback", port);

    let auth_url = format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&code_challenge={}&code_challenge_method=S256&state={}&access_type=offline&prompt=consent",
        urlencoding::encode(&clean_client_id),
        urlencoding::encode(&redirect_uri),
        urlencoding::encode(GOOGLE_SCOPES),
        urlencoding::encode(&code_challenge),
        urlencoding::encode(&state),
    );

    app.opener()
        .open_url(&auth_url, None::<&str>)
        .map_err(|e| format!("Failed to open system browser for Google sign-in: {}", e))?;

    let expected_state = state.clone();
    let code = tauri::async_runtime::spawn_blocking(move || {
        wait_for_oauth_callback(listener, &expected_state, Duration::from_secs(180))
    })
    .await
    .map_err(|e| format!("OAuth listener task failed: {}", e))??;

    let mut form_pairs: Vec<(&str, &str)> = vec![
        ("client_id", &clean_client_id),
        ("code", &code),
        ("code_verifier", &code_verifier),
        ("grant_type", "authorization_code"),
        ("redirect_uri", &redirect_uri),
    ];
    if let Some(ref secret) = clean_client_secret {
        form_pairs.push(("client_secret", secret.as_str()));
    }
    let body = encode_form_body(&form_pairs);

    let client = Client::new();
    let token_resp = client
        .post("https://oauth2.googleapis.com/token")
        .header("content-type", "application/x-www-form-urlencoded")
        .header("user-agent", USER_AGENT)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Google token exchange network error: {}", e))?;

    let token_status = token_resp.status();
    let token_val: Value = token_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Google token response: {}", e))?;

    if !token_status.is_success() {
        let msg = token_val["error_description"]
            .as_str()
            .or_else(|| token_val["error"].as_str())
            .unwrap_or("Unknown Google token exchange error");
        return Err(format!("Google token exchange failed ({}): {}", token_status, msg));
    }

    let access_token = token_val["access_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Google token response did not include an access_token.".to_string())?;
    let refresh_token = token_val["refresh_token"]
        .as_str()
        .filter(|s| !s.is_empty());

    // Fetch authenticated user's email address for account label
    let user_resp = client
        .get("https://www.googleapis.com/oauth2/v2/userinfo")
        .bearer_auth(access_token)
        .header("user-agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch Google user profile: {}", e))?;

    let email = if user_resp.status().is_success() {
        let user_val: Value = user_resp.json().await.unwrap_or(Value::Null);
        user_val["email"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("Google Account")
            .to_string()
    } else {
        "Google Account".to_string()
    };

    secrets::store_secret(GOOGLE_ACCESS_TOKEN_KEY, access_token)?;
    secrets::store_secret(GOOGLE_CLIENT_ID_KEY, &clean_client_id)?;
    if let Some(rt) = refresh_token {
        secrets::store_secret(GOOGLE_REFRESH_TOKEN_KEY, rt)?;
    }
    if let Some(ref secret) = clean_client_secret {
        secrets::store_secret(GOOGLE_CLIENT_SECRET_KEY, secret)?;
    } else {
        let _ = secrets::remove_secret(GOOGLE_CLIENT_SECRET_KEY);
    }

    Ok(OAuthAccountResult {
        provider: "google".into(),
        account_label: email,
    })
}

/// Refreshes the stored Google OAuth access token using the refresh token in the OS keychain.
pub async fn refresh_google_access_token() -> Result<String, String> {
    let refresh_token = secrets::load_secret(GOOGLE_REFRESH_TOKEN_KEY)?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            "Google refresh token is missing. Reconnect Google in Settings → Connections.".to_string()
        })?;
    let client_id = secrets::load_secret(GOOGLE_CLIENT_ID_KEY)?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            "Google OAuth Client ID is missing. Reconnect Google in Settings → Connections."
                .to_string()
        })?;
    let client_secret = secrets::load_secret(GOOGLE_CLIENT_SECRET_KEY)?
        .filter(|s| !s.trim().is_empty());

    let mut form_pairs: Vec<(&str, &str)> = vec![
        ("client_id", &client_id),
        ("refresh_token", &refresh_token),
        ("grant_type", "refresh_token"),
    ];
    if let Some(ref secret) = client_secret {
        form_pairs.push(("client_secret", secret.as_str()));
    }
    let body = encode_form_body(&form_pairs);

    let client = Client::new();
    let resp = client
        .post("https://oauth2.googleapis.com/token")
        .header("content-type", "application/x-www-form-urlencoded")
        .header("user-agent", USER_AGENT)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Google token refresh network error: {}", e))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Google refresh response: {}", e))?;

    if !status.is_success() {
        let msg = val["error_description"]
            .as_str()
            .or_else(|| val["error"].as_str())
            .unwrap_or("Unknown Google token refresh error");
        return Err(format!("Google token refresh failed ({}): {}", status, msg));
    }

    let access_token = val["access_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Google refresh response did not return an access_token.".to_string())?
        .to_string();

    secrets::store_secret(GOOGLE_ACCESS_TOKEN_KEY, &access_token)?;
    Ok(access_token)
}

/// Loads the current Google access token from the OS keychain, refreshing if absent.
pub async fn get_google_access_token() -> Result<String, String> {
    if let Some(token) = secrets::load_secret(GOOGLE_ACCESS_TOKEN_KEY)? {
        if !token.trim().is_empty() {
            return Ok(token);
        }
    }
    refresh_google_access_token().await
}

#[tauri::command]
pub async fn oauth_start_github_device(
    app: tauri::AppHandle,
    client_id: String,
) -> Result<GithubDeviceChallenge, String> {
    let clean_client_id = client_id.trim();
    if clean_client_id.is_empty() {
        return Err("GitHub OAuth Client ID is required.".into());
    }

    let body = encode_form_body(&[("client_id", clean_client_id), ("scope", "repo read:user")]);

    let client = Client::new();
    let resp = client
        .post("https://github.com/login/device/code")
        .header("accept", "application/json")
        .header("content-type", "application/x-www-form-urlencoded")
        .header("user-agent", USER_AGENT)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("GitHub device flow network error: {}", e))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub device code response: {}", e))?;

    if !status.is_success() || val.get("error").is_some() {
        let msg = val["error_description"]
            .as_str()
            .or_else(|| val["error"].as_str())
            .unwrap_or("Failed to start GitHub Device Flow");
        return Err(format!("GitHub Device Flow error ({}): {}", status, msg));
    }

    let device_code = val["device_code"]
        .as_str()
        .ok_or_else(|| "GitHub response missing device_code.".to_string())?
        .to_string();
    let user_code = val["user_code"]
        .as_str()
        .ok_or_else(|| "GitHub response missing user_code.".to_string())?
        .to_string();
    let verification_uri = val["verification_uri"]
        .as_str()
        .unwrap_or("https://github.com/login/device")
        .to_string();
    let interval = val["interval"].as_u64().unwrap_or(5);
    let expires_in = val["expires_in"].as_u64().unwrap_or(900);

    // Best-effort browser launch; the UI also displays verificationUri + userCode
    let _ = app.opener().open_url(&verification_uri, None::<&str>);

    Ok(GithubDeviceChallenge {
        device_code,
        user_code,
        verification_uri,
        interval,
        expires_in,
    })
}

#[tauri::command]
pub async fn oauth_poll_github_device(
    client_id: String,
    device_code: String,
) -> Result<OAuthAccountResult, String> {
    let clean_client_id = client_id.trim();
    let clean_device_code = device_code.trim();
    if clean_client_id.is_empty() || clean_device_code.is_empty() {
        return Err("GitHub client_id and device_code are required.".into());
    }

    let body = encode_form_body(&[
        ("client_id", clean_client_id),
        ("device_code", clean_device_code),
        ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
    ]);

    let client = Client::new();
    let resp = client
        .post("https://github.com/login/oauth/access_token")
        .header("accept", "application/json")
        .header("content-type", "application/x-www-form-urlencoded")
        .header("user-agent", USER_AGENT)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("GitHub token poll network error: {}", e))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub token poll response: {}", e))?;

    if !status.is_success() {
        let msg = val["error_description"]
            .as_str()
            .or_else(|| val["error"].as_str())
            .unwrap_or("GitHub device poll HTTP error");
        return Err(format!("GitHub poll failed ({}): {}", status, msg));
    }

    if let Some(err) = val["error"].as_str() {
        return match err {
            "authorization_pending" | "slow_down" => Err("PENDING".into()),
            "expired_token" => Err("GitHub device code expired. Please restart sign-in.".into()),
            "access_denied" => Err("GitHub authorization was cancelled.".into()),
            other => {
                let desc = val["error_description"].as_str().unwrap_or(other);
                Err(format!("GitHub OAuth error: {}", desc))
            }
        };
    }

    let access_token = val["access_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub did not return an access_token.".to_string())?;

    let user_resp = client
        .get("https://api.github.com/user")
        .bearer_auth(access_token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Failed to fetch GitHub user profile: {}", e))?;

    let user_status = user_resp.status();
    let user_val: Value = user_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub user profile: {}", e))?;

    if !user_status.is_success() {
        let msg = user_val["message"]
            .as_str()
            .unwrap_or("Failed to inspect authenticated GitHub account");
        return Err(format!("GitHub user lookup failed ({}): {}", user_status, msg));
    }

    let login = user_val["login"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("github-user")
        .to_string();

    secrets::store_secret(GITHUB_ACCESS_TOKEN_KEY, access_token)?;

    Ok(OAuthAccountResult {
        provider: "github".into(),
        account_label: login,
    })
}

fn wait_for_openrouter_callback(
    listener: TcpListener,
    timeout: Duration,
) -> Result<String, String> {
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Failed to configure OpenRouter callback listener: {}", e))?;

    let deadline = Instant::now() + timeout;

    while Instant::now() < deadline {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

                let mut buf = [0u8; 8192];
                let bytes_read = match stream.read(&mut buf) {
                    Ok(n) if n > 0 => n,
                    _ => continue,
                };

                let request = String::from_utf8_lossy(&buf[..bytes_read]);
                let request_line = request.lines().next().unwrap_or("");
                let target = request_line.split_whitespace().nth(1).unwrap_or("");

                if !target.starts_with("/callback") {
                    let not_found =
                        "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(not_found.as_bytes());
                    let _ = stream.flush();
                    continue;
                }

                let params = parse_query_params(target);

                if let Some(err_code) = params.get("error") {
                    let detail = params
                        .get("error_description")
                        .cloned()
                        .unwrap_or_else(|| err_code.clone());
                    let resp = build_html_response(
                        "400 Bad Request",
                        "Sign-in Cancelled",
                        "OpenRouter did not complete sign-in. You can close this tab and return to Cadence.",
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                    return Err(format!("OpenRouter OAuth error: {}", detail));
                }

                let Some(code) = params.get("code").filter(|c| !c.is_empty()).cloned() else {
                    let resp = build_html_response(
                        "400 Bad Request",
                        "Missing Authorization Code",
                        "OpenRouter did not return an authorization code. Please close this tab and try again.",
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                    return Err("OpenRouter OAuth callback did not contain a code.".into());
                };

                let resp = build_html_response(
                    "200 OK",
                    "Connected to Cadence",
                    "OpenRouter is connected to Cadence — you can close this tab and return to your desk.",
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
                return Ok(code);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                return Err(format!("OpenRouter callback listener error: {}", e));
            }
        }
    }

    Err("Timed out waiting for OpenRouter sign-in in your browser (180s).".into())
}

#[tauri::command]
pub async fn oauth_start_openrouter(app: tauri::AppHandle) -> Result<OAuthAccountResult, String> {
    let code_verifier = random_urlsafe_token(32);
    let code_challenge = pkce_s256_challenge(&code_verifier);

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed to open localhost OAuth callback listener: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read OAuth listener port: {}", e))?
        .port();
    let callback_url = format!("http://127.0.0.1:{}/callback", port);

    let auth_url = format!(
        "https://openrouter.ai/auth?callback_url={}&code_challenge={}&code_challenge_method=S256",
        urlencoding::encode(&callback_url),
        urlencoding::encode(&code_challenge),
    );

    app.opener()
        .open_url(&auth_url, None::<&str>)
        .map_err(|e| format!("Failed to open system browser for OpenRouter sign-in: {}", e))?;

    let code = tokio::task::spawn_blocking(move || {
        wait_for_openrouter_callback(listener, Duration::from_secs(180))
    })
    .await
    .map_err(|e| format!("OpenRouter OAuth wait task failed: {}", e))??;

    let client = Client::new();
    let resp = client
        .post("https://openrouter.ai/api/v1/auth/keys")
        .header("content-type", "application/json")
        .header("user-agent", USER_AGENT)
        .json(&serde_json::json!({
            "code": code,
            "code_verifier": code_verifier,
            "code_challenge_method": "S256"
        }))
        .send()
        .await
        .map_err(|e| format!("OpenRouter key exchange network error: {}", e))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse OpenRouter key exchange response: {}", e))?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .or_else(|| val["error"].as_str())
            .unwrap_or("OpenRouter key exchange failed");
        return Err(format!("OpenRouter OAuth failed ({}): {}", status, msg));
    }

    let api_key = val["key"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "OpenRouter did not return an API key.".to_string())?;

    secrets::store_secret(OPENROUTER_API_KEY_KEY, api_key)?;

    // Optional label lookup (best-effort)
    let mut account_label = "OpenRouter OAuth".to_string();
    if let Ok(info_resp) = client
        .get("https://openrouter.ai/api/v1/auth/key")
        .bearer_auth(api_key)
        .header("user-agent", USER_AGENT)
        .send()
        .await
    {
        if info_resp.status().is_success() {
            if let Ok(info_val) = info_resp.json::<Value>().await {
                if let Some(label) = info_val["data"]["label"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                {
                    account_label = label.to_string();
                }
            }
        }
    }

    Ok(OAuthAccountResult {
        provider: "openrouter".into(),
        account_label,
    })
}

#[tauri::command]
pub async fn oauth_connect_github_cli() -> Result<OAuthAccountResult, String> {
    let bin = local_tools::resolve_binary("gh", None)
        .await
        .ok_or_else(|| "GitHub CLI (`gh`) was not found on this machine.".to_string())?;

    let mut cmd = tokio::process::Command::new(&bin);
    cmd.args(["auth", "token"])
        .env("PATH", local_tools::augmented_path_env())
        .stdin(std::process::Stdio::null());

    let out = tokio::time::timeout(Duration::from_secs(5), cmd.output())
        .await
        .map_err(|_| "Timed out reading token from GitHub CLI (`gh`).".to_string())?
        .map_err(|e| format!("Failed to invoke GitHub CLI (`gh`): {}", e))?;

    if !out.status.success() {
        return Err(
            "GitHub CLI (`gh`) is not signed in yet. Run `gh auth login` in your terminal first."
                .into(),
        );
    }

    let token = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if token.is_empty() {
        return Err("GitHub CLI returned an empty token. Try `gh auth login` again.".into());
    }

    let client = Client::new();
    let user_resp = client
        .get("https://api.github.com/user")
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Failed to verify GitHub CLI session: {}", e))?;

    let user_status = user_resp.status();
    let user_val: Value = user_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub user profile: {}", e))?;

    if !user_status.is_success() {
        let msg = user_val["message"]
            .as_str()
            .unwrap_or("GitHub CLI token could not be verified");
        return Err(format!("GitHub verification failed ({}): {}", user_status, msg));
    }

    let login = user_val["login"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("github-user")
        .to_string();

    secrets::store_secret(GITHUB_ACCESS_TOKEN_KEY, &token)?;

    Ok(OAuthAccountResult {
        provider: "github".into(),
        account_label: login,
    })
}

#[tauri::command]
pub fn oauth_disconnect(provider: String) -> Result<(), String> {
    match provider.trim().to_lowercase().as_str() {
        "google" => {
            secrets::remove_secret(GOOGLE_ACCESS_TOKEN_KEY)?;
            secrets::remove_secret(GOOGLE_REFRESH_TOKEN_KEY)?;
            secrets::remove_secret(GOOGLE_CLIENT_ID_KEY)?;
            secrets::remove_secret(GOOGLE_CLIENT_SECRET_KEY)?;
            Ok(())
        }
        "github" => secrets::remove_secret(GITHUB_ACCESS_TOKEN_KEY),
        "openrouter" => secrets::remove_secret(OPENROUTER_API_KEY_KEY),
        "ghost" => secrets::remove_secret("secret:ghost:admin_key"),
        "wordpress" => secrets::remove_secret("secret:wordpress:app_password"),
        other => Err(format!("Unsupported provider for disconnect: {}", other)),
    }
}

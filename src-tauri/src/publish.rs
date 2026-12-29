use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use chrono::Utc;
use hmac::{Hmac, Mac};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use std::time::Duration;

use crate::oauth;
use crate::secrets;

type HmacSha256 = Hmac<Sha256>;

const USER_AGENT: &str = "Cadence-Writer/1.5";
const GHOST_KEY_SECRET: &str = "secret:ghost:admin_key";
const WORDPRESS_PASSWORD_SECRET: &str = "secret:wordpress:app_password";

fn http_client() -> Client {
    Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_else(|_| Client::new())
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PublishResult {
    pub provider: String,
    pub remote_id: String,
    pub remote_url: String,
    pub status: String,
}

fn decode_hex(hex: &str) -> Result<Vec<u8>, String> {
    let clean = hex.trim();
    if clean.is_empty() || clean.len() % 2 != 0 {
        return Err("Ghost Admin API secret must be a valid even-length hex string.".into());
    }
    let mut out = Vec::with_capacity(clean.len() / 2);
    let bytes = clean.as_bytes();
    for i in (0..bytes.len()).step_by(2) {
        let pair = std::str::from_utf8(&bytes[i..i + 2])
            .map_err(|_| "Ghost Admin API secret contains non-ASCII characters.".to_string())?;
        let byte = u8::from_str_radix(pair, 16)
            .map_err(|_| format!("Ghost Admin API secret contains invalid hex '{}'.", pair))?;
        out.push(byte);
    }
    Ok(out)
}

fn sign_ghost_jwt(admin_api_key: &str) -> Result<String, String> {
    let Some((id, hex_secret)) = admin_api_key.trim().split_once(':') else {
        return Err("Invalid Ghost Admin API Key format. Expected '{id}:{hex_secret}'.".into());
    };
    if id.trim().is_empty() {
        return Err("Ghost Admin API Key ID must not be empty.".into());
    }
    let secret_bytes = decode_hex(hex_secret)?;

    let now = Utc::now().timestamp();
    let header = json!({
        "alg": "HS256",
        "typ": "JWT",
        "kid": id.trim(),
    });
    let payload = json!({
        "iat": now,
        "exp": now + 300,
        "aud": "/admin/",
    });

    let header_b64 = URL_SAFE_NO_PAD.encode(header.to_string().as_bytes());
    let payload_b64 = URL_SAFE_NO_PAD.encode(payload.to_string().as_bytes());
    let signing_input = format!("{}.{}", header_b64, payload_b64);

    let mut mac = HmacSha256::new_from_slice(&secret_bytes)
        .map_err(|e| format!("Failed to initialize Ghost JWT signer: {}", e))?;
    mac.update(signing_input.as_bytes());
    let signature = mac.finalize().into_bytes();
    let sig_b64 = URL_SAFE_NO_PAD.encode(signature);

    Ok(format!("{}.{}", signing_input, sig_b64))
}

fn normalize_github_repo(raw: &str) -> Result<String, String> {
    let trimmed = raw
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_end_matches(".git")
        .trim_matches('/');
    let mut parts = trimmed.split('/');
    let owner = parts.next().unwrap_or("");
    let name = parts.next().unwrap_or("");
    if owner.is_empty() || name.is_empty() || parts.next().is_some() {
        return Err(format!(
            "Invalid GitHub repository '{}'. Expected 'owner/repo'.",
            raw
        ));
    }
    Ok(format!("{}/{}", owner, name))
}

fn encode_github_path(file_path: &str) -> String {
    file_path
        .trim()
        .trim_start_matches('/')
        .split('/')
        .filter(|seg| !seg.is_empty())
        .map(|seg| urlencoding::encode(seg).into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

pub(crate) fn build_multipart_related(
    boundary: &str,
    metadata_json: &str,
    content_type: &str,
    content_bytes: &[u8],
) -> Vec<u8> {
    let mut body = Vec::with_capacity(metadata_json.len() + content_bytes.len() + 256);
    body.extend_from_slice(format!("--{}\r\n", boundary).as_bytes());
    body.extend_from_slice(b"Content-Type: application/json; charset=UTF-8\r\n\r\n");
    body.extend_from_slice(metadata_json.as_bytes());
    body.extend_from_slice(format!("\r\n--{}\r\n", boundary).as_bytes());
    body.extend_from_slice(format!("Content-Type: {}\r\n\r\n", content_type).as_bytes());
    body.extend_from_slice(content_bytes);
    body.extend_from_slice(format!("\r\n--{}--\r\n", boundary).as_bytes());
    body
}

/// Finds an existing top-level Google Drive folder by name (`'root' in parents`) or creates it if absent.
/// Automatically refreshes the Google OAuth access token once on HTTP 401.
pub(crate) async fn find_or_create_drive_folder(
    client: &Client,
    access_token: &mut String,
    folder_name: &str,
) -> Result<String, String> {
    let clean_name = folder_name.trim().trim_matches('/');
    if clean_name.is_empty() {
        return Err("Google Drive folder name must not be empty.".into());
    }

    let escaped_name = clean_name.replace('\\', "\\\\").replace('\'', "\\'");
    let query = format!(
        "name='{}' and mimeType='application/vnd.google-apps.folder' and 'root' in parents and trashed=false",
        escaped_name
    );
    let search_url = format!(
        "https://www.googleapis.com/drive/v3/files?q={}&fields=files(id,name)&spaces=drive",
        urlencoding::encode(&query)
    );

    let mut resp = client
        .get(&search_url)
        .bearer_auth(access_token.as_str())
        .header("user-agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| format!("Google Drive folder search network error: {}", e))?;

    if resp.status() == StatusCode::UNAUTHORIZED {
        *access_token = oauth::refresh_google_access_token().await?;
        resp = client
            .get(&search_url)
            .bearer_auth(access_token.as_str())
            .header("user-agent", USER_AGENT)
            .send()
            .await
            .map_err(|e| format!("Google Drive folder search retry error: {}", e))?;
    }

    let search_status = resp.status();
    let search_val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Google Drive search response: {}", e))?;

    if !search_status.is_success() {
        let msg = search_val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown Google Drive search error");
        return Err(format!(
            "Google Drive folder lookup failed ({}): {}",
            search_status, msg
        ));
    }

    if let Some(existing_id) = search_val["files"][0]["id"].as_str() {
        if !existing_id.is_empty() {
            return Ok(existing_id.to_string());
        }
    }

    let create_body = json!({
        "name": clean_name,
        "mimeType": "application/vnd.google-apps.folder",
        "parents": ["root"],
    });

    let mut create_resp = client
        .post("https://www.googleapis.com/drive/v3/files?fields=id,name")
        .bearer_auth(access_token.as_str())
        .header("user-agent", USER_AGENT)
        .json(&create_body)
        .send()
        .await
        .map_err(|e| format!("Google Drive folder create network error: {}", e))?;

    if create_resp.status() == StatusCode::UNAUTHORIZED {
        *access_token = oauth::refresh_google_access_token().await?;
        create_resp = client
            .post("https://www.googleapis.com/drive/v3/files?fields=id,name")
            .bearer_auth(access_token.as_str())
            .header("user-agent", USER_AGENT)
            .json(&create_body)
            .send()
            .await
            .map_err(|e| format!("Google Drive folder create retry error: {}", e))?;
    }

    let create_status = create_resp.status();
    let create_val: Value = create_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Google Drive folder response: {}", e))?;

    if !create_status.is_success() {
        let msg = create_val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown Google Drive folder creation error");
        return Err(format!(
            "Failed to create Google Drive folder '{}' ({}): {}",
            clean_name, create_status, msg
        ));
    }

    create_val["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .ok_or_else(|| "Google Drive folder creation response missing id.".to_string())
}

#[tauri::command]
pub async fn publish_to_ghost(
    site_url: String,
    admin_api_key: Option<String>,
    title: String,
    html: String,
    tags: Vec<String>,
    status: String,
    existing_id: Option<String>,
) -> Result<PublishResult, String> {
    let base_url = site_url.trim().trim_end_matches('/').to_string();
    if base_url.is_empty() {
        return Err("Ghost Site URL is required.".into());
    }

    let key = match admin_api_key.filter(|s| !s.trim().is_empty()) {
        Some(k) => k,
        None => secrets::load_secret(GHOST_KEY_SECRET)?
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                "Ghost Admin API Key is missing. Configure Ghost in Settings → Connections."
                    .to_string()
            })?,
    };

    let jwt = sign_ghost_jwt(&key)?;
    let auth_header = format!("Ghost {}", jwt);
    let ghost_status = if status.trim().eq_ignore_ascii_case("published") {
        "published"
    } else {
        "draft"
    };

    let tag_objects: Vec<Value> = tags
        .iter()
        .map(|t| t.trim())
        .filter(|t| !t.is_empty())
        .map(|t| json!({ "name": t }))
        .collect();

    let client = http_client();
    let clean_existing_id = existing_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let create_new_post = |client: &Client,
                           base_url: &str,
                           auth_header: &str,
                           title: &str,
                           html: &str,
                           ghost_status: &str,
                           tag_objects: &[Value]| {
        let post_url = format!("{}/ghost/api/admin/posts/?source=html", base_url);
        let payload = json!({
            "posts": [{
                "title": title,
                "html": html,
                "status": ghost_status,
                "tags": tag_objects,
            }]
        });
        client
            .post(post_url)
            .header("authorization", auth_header)
            .header("Accept-Version", "v5.0")
            .header("user-agent", USER_AGENT)
            .json(&payload)
            .send()
    };

    let resp = if let Some(ref post_id) = clean_existing_id {
        let fetch_url = format!("{}/ghost/api/admin/posts/{}/", base_url, post_id);
        let get_resp = client
            .get(&fetch_url)
            .header("authorization", &auth_header)
            .header("Accept-Version", "v5.0")
            .header("user-agent", USER_AGENT)
            .send()
            .await
            .map_err(|e| format!("Failed to fetch existing Ghost post: {}", e))?;

        let get_status = get_resp.status();
        if get_status == StatusCode::NOT_FOUND {
            // Remote post was deleted in Ghost; fall back cleanly to creating a new post
            create_new_post(
                &client,
                &base_url,
                &auth_header,
                &title,
                &html,
                ghost_status,
                &tag_objects,
            )
            .await
            .map_err(|e| format!("Ghost publish fallback network error: {}", e))?
        } else {
            let get_val: Value = get_resp
                .json()
                .await
                .map_err(|e| format!("Failed to parse existing Ghost post response: {}", e))?;

            if !get_status.is_success() {
                let msg = get_val["errors"][0]["message"]
                    .as_str()
                    .unwrap_or("Could not load existing Ghost post");
                return Err(format!("Ghost lookup error ({}): {}", get_status, msg));
            }

            let updated_at = get_val["posts"][0]["updated_at"]
                .as_str()
                .ok_or_else(|| "Existing Ghost post is missing updated_at timestamp.".to_string())?;

            let put_url = format!(
                "{}/ghost/api/admin/posts/{}/?source=html",
                base_url, post_id
            );
            let payload = json!({
                "posts": [{
                    "title": title,
                    "html": html,
                    "status": ghost_status,
                    "tags": tag_objects,
                    "updated_at": updated_at,
                }]
            });

            let put_resp = client
                .put(&put_url)
                .header("authorization", &auth_header)
                .header("Accept-Version", "v5.0")
                .header("user-agent", USER_AGENT)
                .json(&payload)
                .send()
                .await
                .map_err(|e| format!("Ghost update network error: {}", e))?;

            if put_resp.status() == StatusCode::NOT_FOUND {
                create_new_post(
                    &client,
                    &base_url,
                    &auth_header,
                    &title,
                    &html,
                    ghost_status,
                    &tag_objects,
                )
                .await
                .map_err(|e| format!("Ghost publish fallback network error: {}", e))?
            } else {
                put_resp
            }
        }
    } else {
        create_new_post(
            &client,
            &base_url,
            &auth_header,
            &title,
            &html,
            ghost_status,
            &tag_objects,
        )
        .await
        .map_err(|e| format!("Ghost publish network error: {}", e))?
    };

    let resp_status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Ghost response: {}", e))?;

    if !resp_status.is_success() {
        let msg = val["errors"][0]["message"]
            .as_str()
            .unwrap_or("Unknown Ghost Admin API error");
        return Err(format!("Ghost error ({}): {}", resp_status, msg));
    }

    let post = &val["posts"][0];
    let remote_id = post["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Ghost response did not include post id.".to_string())?
        .to_string();
    let final_status = if post["status"].as_str() == Some("published") {
        "published".to_string()
    } else {
        "draft".to_string()
    };
    let remote_url = if final_status == "published" {
        post["url"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("{}/ghost/#/editor/post/{}", base_url, remote_id))
    } else {
        format!("{}/ghost/#/editor/post/{}", base_url, remote_id)
    };

    Ok(PublishResult {
        provider: "ghost".into(),
        remote_id,
        remote_url,
        status: final_status,
    })
}

fn parse_pr_number(existing_id: Option<&str>) -> Option<u64> {
    let raw = existing_id?.trim();
    if let Some(rest) = raw.strip_prefix("pr-") {
        rest.parse::<u64>().ok()
    } else {
        raw.parse::<u64>().ok()
    }
}

#[tauri::command]
pub async fn publish_to_github(
    repo: String,
    branch: String,
    file_path: String,
    content: String,
    commit_message: String,
    open_pr: bool,
    token_override: Option<String>,
    existing_id: Option<String>,
) -> Result<PublishResult, String> {
    let full_repo = normalize_github_repo(&repo)?;
    let base_branch = if branch.trim().is_empty() {
        "main".to_string()
    } else {
        branch.trim().to_string()
    };
    let clean_path = file_path.trim().trim_start_matches('/').to_string();
    if clean_path.is_empty() {
        return Err("Target file path in GitHub repository is required.".into());
    }
    let encoded_path = encode_github_path(&clean_path);
    let message = if commit_message.trim().is_empty() {
        format!("Update {}", clean_path)
    } else {
        commit_message.trim().to_string()
    };

    let token = match token_override.filter(|s| !s.trim().is_empty()) {
        Some(t) => t,
        None => secrets::load_secret(oauth::GITHUB_ACCESS_TOKEN_KEY)?
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                "GitHub access token is missing. Connect GitHub in Settings → Connections."
                    .to_string()
            })?,
    };

    let client = http_client();

    // If updating via PR and an open PR already exists for `existing_id`, reuse its branch & PR!
    let mut reused_pr: Option<(u64, String, String)> = None; // (pr_number, pr_html_url, head_branch)
    if open_pr {
        if let Some(pr_num) = parse_pr_number(existing_id.as_deref()) {
            let pr_check_url = format!("https://api.github.com/repos/{}/pulls/{}", full_repo, pr_num);
            if let Ok(pr_resp) = client
                .get(&pr_check_url)
                .bearer_auth(&token)
                .header("user-agent", USER_AGENT)
                .header("accept", "application/vnd.github+json")
                .header("x-github-api-version", "2022-11-28")
                .send()
                .await
            {
                if pr_resp.status().is_success() {
                    if let Ok(pr_val) = pr_resp.json::<Value>().await {
                        if pr_val["state"].as_str() == Some("open") {
                            if let (Some(head_ref), Some(html_url)) = (
                                pr_val["head"]["ref"].as_str(),
                                pr_val["html_url"].as_str(),
                            ) {
                                reused_pr = Some((
                                    pr_num,
                                    html_url.to_string(),
                                    head_ref.to_string(),
                                ));
                            }
                        }
                    }
                }
            }
        }
    }

    let target_branch = if open_pr {
        if let Some((_, _, ref existing_head)) = reused_pr {
            existing_head.clone()
        } else {
            let ref_url = format!(
                "https://api.github.com/repos/{}/git/ref/heads/{}",
                full_repo,
                urlencoding::encode(&base_branch)
            );
            let ref_resp = client
                .get(&ref_url)
                .bearer_auth(&token)
                .header("user-agent", USER_AGENT)
                .header("accept", "application/vnd.github+json")
                .header("x-github-api-version", "2022-11-28")
                .send()
                .await
                .map_err(|e| format!("GitHub branch lookup network error: {}", e))?;

            let ref_status = ref_resp.status();
            let ref_val: Value = ref_resp
                .json()
                .await
                .map_err(|e| format!("Failed to parse GitHub ref response: {}", e))?;

            if !ref_status.is_success() {
                let msg = ref_val["message"]
                    .as_str()
                    .unwrap_or("Failed to resolve base branch");
                return Err(format!(
                    "GitHub branch '{}' lookup failed ({}): {}",
                    base_branch, ref_status, msg
                ));
            }

            let base_sha = ref_val["object"]["sha"]
                .as_str()
                .ok_or_else(|| "GitHub base branch ref missing commit SHA.".to_string())?;

            let pr_branch = format!("cadence/{}", Utc::now().timestamp());
            let create_ref_url = format!("https://api.github.com/repos/{}/git/refs", full_repo);
            let create_ref_resp = client
                .post(&create_ref_url)
                .bearer_auth(&token)
                .header("user-agent", USER_AGENT)
                .header("accept", "application/vnd.github+json")
                .header("x-github-api-version", "2022-11-28")
                .json(&json!({
                    "ref": format!("refs/heads/{}", pr_branch),
                    "sha": base_sha,
                }))
                .send()
                .await
                .map_err(|e| format!("GitHub branch creation network error: {}", e))?;

            let create_ref_status = create_ref_resp.status();
            if !create_ref_status.is_success() {
                let err_val: Value = create_ref_resp.json().await.unwrap_or(Value::Null);
                let msg = err_val["message"]
                    .as_str()
                    .unwrap_or("Failed to create PR branch");
                return Err(format!(
                    "GitHub branch creation failed ({}): {}",
                    create_ref_status, msg
                ));
            }

            pr_branch
        }
    } else {
        base_branch.clone()
    };

    // Check if the file already exists on target_branch to include its blob SHA
    let contents_url = format!(
        "https://api.github.com/repos/{}/contents/{}",
        full_repo, encoded_path
    );
    let get_resp = client
        .get(&format!(
            "{}?ref={}",
            contents_url,
            urlencoding::encode(&target_branch)
        ))
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("GitHub file lookup network error: {}", e))?;

    let existing_sha = if get_resp.status().is_success() {
        let get_val: Value = get_resp.json().await.unwrap_or(Value::Null);
        get_val["sha"].as_str().map(|s| s.to_string())
    } else if get_resp.status() == StatusCode::NOT_FOUND {
        None
    } else {
        let status = get_resp.status();
        let err_val: Value = get_resp.json().await.unwrap_or(Value::Null);
        let msg = err_val["message"]
            .as_str()
            .unwrap_or("Failed to check existing file in GitHub");
        return Err(format!("GitHub contents lookup failed ({}): {}", status, msg));
    };

    let mut put_body = json!({
        "message": message,
        "content": STANDARD.encode(content.as_bytes()),
        "branch": target_branch,
    });
    if let Some(sha) = existing_sha {
        put_body["sha"] = json!(sha);
    }

    let put_resp = client
        .put(&contents_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .json(&put_body)
        .send()
        .await
        .map_err(|e| format!("GitHub commit network error: {}", e))?;

    let put_status = put_resp.status();
    let put_val: Value = put_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub commit response: {}", e))?;

    if !put_status.is_success() {
        let msg = put_val["message"]
            .as_str()
            .unwrap_or("Failed to commit file to GitHub");
        return Err(format!("GitHub commit failed ({}): {}", put_status, msg));
    }

    let file_sha = put_val["content"]["sha"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let file_url = put_val["content"]["html_url"]
        .as_str()
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            format!(
                "https://github.com/{}/blob/{}/{}",
                full_repo, target_branch, encoded_path
            )
        });

    if open_pr {
        if let Some((pr_num, pr_html_url, _)) = reused_pr {
            return Ok(PublishResult {
                provider: "github".into(),
                remote_id: format!("pr-{}", pr_num),
                remote_url: pr_html_url,
                status: "draft".into(),
            });
        }

        let pr_url = format!("https://api.github.com/repos/{}/pulls", full_repo);
        let pr_resp = client
            .post(&pr_url)
            .bearer_auth(&token)
            .header("user-agent", USER_AGENT)
            .header("accept", "application/vnd.github+json")
            .header("x-github-api-version", "2022-11-28")
            .json(&json!({
                "title": message,
                "head": target_branch,
                "base": base_branch,
                "body": format!("Draft pushed from Cadence Studio (`{}`).", clean_path),
            }))
            .send()
            .await
            .map_err(|e| format!("GitHub PR creation network error: {}", e))?;

        let pr_status = pr_resp.status();
        let pr_val: Value = pr_resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse GitHub PR response: {}", e))?;

        if !pr_status.is_success() {
            let msg = pr_val["message"]
                .as_str()
                .unwrap_or("Failed to open pull request");
            return Err(format!("GitHub PR creation failed ({}): {}", pr_status, msg));
        }

        let pr_id = pr_val["number"]
            .as_u64()
            .map(|n| format!("pr-{}", n))
            .unwrap_or(file_sha);
        let pr_html_url = pr_val["html_url"]
            .as_str()
            .map(|s| s.to_string())
            .unwrap_or(file_url);

        return Ok(PublishResult {
            provider: "github".into(),
            remote_id: pr_id,
            remote_url: pr_html_url,
            status: "draft".into(),
        });
    }

    Ok(PublishResult {
        provider: "github".into(),
        remote_id: file_sha,
        remote_url: file_url,
        status: "published".into(),
    })
}

#[tauri::command]
pub async fn publish_to_google_docs(
    title: String,
    html: String,
    folder_name: Option<String>,
    existing_file_id: Option<String>,
) -> Result<PublishResult, String> {
    let clean_title = if title.trim().is_empty() {
        "Untitled Cadence Draft".to_string()
    } else {
        title.trim().to_string()
    };

    let client = http_client();
    let mut access_token = oauth::get_google_access_token().await?;

    let clean_existing = existing_file_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let folder_id = if clean_existing.is_none() {
        if let Some(ref fname) = folder_name.filter(|s| !s.trim().is_empty()) {
            Some(find_or_create_drive_folder(&client, &mut access_token, fname).await?)
        } else {
            None
        }
    } else {
        None
    };

    let boundary = format!(
        "cadence_gdoc_{}",
        Utc::now().timestamp_nanos_opt().unwrap_or(0)
    );
    let content_type_header = format!("multipart/related; boundary={}", boundary);

    let (is_update, upload_url, metadata) = if let Some(ref file_id) = clean_existing {
        let meta = json!({ "name": clean_title });
        let url = format!(
            "https://www.googleapis.com/upload/drive/v3/files/{}?uploadType=multipart&fields=id,name,webViewLink",
            urlencoding::encode(file_id)
        );
        (true, url, meta)
    } else {
        let mut meta = json!({
            "name": clean_title,
            "mimeType": "application/vnd.google-apps.document",
        });
        if let Some(fid) = folder_id {
            meta["parents"] = json!([fid]);
        }
        let url = "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink".to_string();
        (false, url, meta)
    };

    let body_bytes = build_multipart_related(
        &boundary,
        &metadata.to_string(),
        "text/html; charset=UTF-8",
        html.as_bytes(),
    );

    let send_upload = |token: &str| {
        let req = if is_update {
            client.patch(&upload_url)
        } else {
            client.post(&upload_url)
        };
        req.bearer_auth(token)
            .header("content-type", &content_type_header)
            .header("user-agent", USER_AGENT)
            .body(body_bytes.clone())
            .send()
    };

    let mut resp = send_upload(&access_token)
        .await
        .map_err(|e| format!("Google Docs upload network error: {}", e))?;

    if resp.status() == StatusCode::UNAUTHORIZED {
        access_token = oauth::refresh_google_access_token().await?;
        resp = send_upload(&access_token)
            .await
            .map_err(|e| format!("Google Docs upload retry error: {}", e))?;
    }

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Google Docs upload response: {}", e))?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown Google Drive upload error");
        return Err(format!("Google Docs upload failed ({}): {}", status, msg));
    }

    let file_id = val["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Google Drive response missing document id.".to_string())?
        .to_string();

    Ok(PublishResult {
        provider: "google".into(),
        remote_id: file_id.clone(),
        remote_url: format!("https://docs.google.com/document/d/{}/edit", file_id),
        status: "draft".into(),
    })
}

/// Resolves tag names into WordPress numeric tag IDs, creating missing tags when permitted.
async fn resolve_wordpress_tag_ids(
    client: &Client,
    base_url: &str,
    username: &str,
    password: &str,
    tags: &[String],
) -> Vec<i64> {
    let mut ids = Vec::new();
    for raw_tag in tags {
        let tag_name = raw_tag.trim();
        if tag_name.is_empty() {
            continue;
        }
        let search_url = format!(
            "{}/wp-json/wp/v2/tags?search={}&per_page=20",
            base_url,
            urlencoding::encode(tag_name)
        );
        let mut found_id: Option<i64> = None;
        if let Ok(resp) = client
            .get(&search_url)
            .basic_auth(username, Some(password))
            .header("user-agent", USER_AGENT)
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(Value::Array(items)) = resp.json::<Value>().await {
                    for item in items {
                        if item["name"]
                            .as_str()
                            .map(|n| n.eq_ignore_ascii_case(tag_name))
                            .unwrap_or(false)
                        {
                            found_id = item["id"].as_i64();
                            break;
                        }
                    }
                }
            }
        }

        if let Some(id) = found_id {
            ids.push(id);
            continue;
        }

        // Create tag if not found
        let create_url = format!("{}/wp-json/wp/v2/tags", base_url);
        if let Ok(resp) = client
            .post(&create_url)
            .basic_auth(username, Some(password))
            .header("user-agent", USER_AGENT)
            .json(&json!({ "name": tag_name }))
            .send()
            .await
        {
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(id) = val["id"]
                    .as_i64()
                    .or_else(|| val["data"]["term_id"].as_i64())
                {
                    ids.push(id);
                }
            }
        }
    }
    ids
}

#[tauri::command]
pub async fn publish_to_wordpress(
    site_url: String,
    username: String,
    app_password: Option<String>,
    title: String,
    html: String,
    status: String,
    existing_id: Option<String>,
    tags: Option<Vec<String>>,
) -> Result<PublishResult, String> {
    let base_url = site_url.trim().trim_end_matches('/').to_string();
    let clean_user = username.trim().to_string();
    if base_url.is_empty() {
        return Err("WordPress Site URL is required.".into());
    }
    if clean_user.is_empty() {
        return Err("WordPress username is required.".into());
    }

    let password = match app_password.filter(|s| !s.trim().is_empty()) {
        Some(p) => p,
        None => secrets::load_secret(WORDPRESS_PASSWORD_SECRET)?
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                "WordPress Application Password is missing. Configure WordPress in Settings → Connections."
                    .to_string()
            })?,
    };

    let wp_status = if status.trim().eq_ignore_ascii_case("published")
        || status.trim().eq_ignore_ascii_case("publish")
    {
        "publish"
    } else {
        "draft"
    };

    let endpoint = match existing_id.filter(|s| !s.trim().is_empty()) {
        Some(id) => format!("{}/wp-json/wp/v2/posts/{}", base_url, id.trim()),
        None => format!("{}/wp-json/wp/v2/posts", base_url),
    };

    let client = http_client();
    let mut payload = json!({
        "title": title,
        "content": html,
        "status": wp_status,
    });

    if let Some(ref tag_list) = tags {
        if !tag_list.is_empty() {
            let tag_ids = resolve_wordpress_tag_ids(
                &client,
                &base_url,
                &clean_user,
                password.trim(),
                tag_list,
            )
            .await;
            if !tag_ids.is_empty() {
                payload["tags"] = json!(tag_ids);
            }
        }
    }

    let resp = client
        .post(&endpoint)
        .basic_auth(&clean_user, Some(password.trim()))
        .header("user-agent", USER_AGENT)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("WordPress publish network error: {}", e))?;

    let resp_status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse WordPress response: {}", e))?;

    if !resp_status.is_success() {
        let msg = val["message"]
            .as_str()
            .unwrap_or("Unknown WordPress REST API error");
        return Err(format!("WordPress error ({}): {}", resp_status, msg));
    }

    let remote_id = val["id"]
        .as_i64()
        .map(|n| n.to_string())
        .or_else(|| val["id"].as_str().map(|s| s.to_string()))
        .ok_or_else(|| "WordPress response missing post id.".to_string())?;

    let final_status = if val["status"].as_str() == Some("publish") {
        "published".to_string()
    } else {
        "draft".to_string()
    };

    let remote_url = if final_status == "published" {
        val["link"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                format!(
                    "{}/wp-admin/post.php?post={}&action=edit",
                    base_url, remote_id
                )
            })
    } else {
        format!(
            "{}/wp-admin/post.php?post={}&action=edit",
            base_url, remote_id
        )
    };

    Ok(PublishResult {
        provider: "wordpress".into(),
        remote_id,
        remote_url,
        status: final_status,
    })
}

use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::{DateTime, Utc};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;
use walkdir::WalkDir;

use crate::oauth;
use crate::publish;
use crate::secrets;

const USER_AGENT: &str = "Cadence-Writer/0.1";
const MAX_SNAPSHOTS_PER_DOC: usize = 50;

static ACTIVE_WATCHER: OnceLock<Mutex<Option<RecommendedWatcher>>> = OnceLock::new();

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotRecord {
    pub id: String,
    pub doc_path: String,
    pub label: String,
    pub source: String,
    pub created_at: String,
    pub word_count: usize,
    pub content: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BackupResult {
    pub ok: bool,
    pub provider: String,
    pub detail: String,
    pub timestamp: String,
    pub file_count: usize,
    pub remote_url: Option<String>,
}

struct CollectedWorkspaceFile {
    rel_path: String,
    bytes: Vec<u8>,
    updated_at: String,
}

fn safe_doc_slug(doc_path: &str) -> String {
    let normalized = doc_path.trim().replace('\\', "/");
    let mut slug = String::new();
    let mut prev_underscore = false;

    for ch in normalized.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' {
            slug.push(ch.to_ascii_lowercase());
            prev_underscore = false;
        } else if !prev_underscore {
            slug.push('_');
            prev_underscore = true;
        }
    }

    let trimmed = slug.trim_matches('_');
    let base = if trimmed.is_empty() {
        "untitled"
    } else if trimmed.len() > 48 {
        &trimmed[..48]
    } else {
        trimmed
    };

    let digest = Sha256::digest(normalized.as_bytes());
    let mut short_hash = String::with_capacity(8);
    for b in &digest[..4] {
        short_hash.push_str(&format!("{:02x}", b));
    }

    format!("{}_{}", base, short_hash)
}

fn is_supported_doc(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_lowercase();
    name.ends_with(".md")
        || name.ends_with(".fountain")
        || name.ends_with(".av.md")
        || name.ends_with(".txt")
}

fn should_skip_dir(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules" || name == "target" || name == "dist"
}

fn collect_workspace_files(root: &Path) -> Result<Vec<CollectedWorkspaceFile>, String> {
    if !root.exists() {
        return Err(format!("Workspace directory does not exist: {}", root.display()));
    }

    let mut files = Vec::new();
    let walker = WalkDir::new(root).into_iter().filter_entry(|entry| {
        if entry.depth() == 0 {
            return true;
        }
        let name = entry.file_name().to_str().unwrap_or("");
        if entry.file_type().is_dir() {
            !should_skip_dir(name)
        } else {
            !name.starts_with('.')
        }
    });

    for entry in walker.flatten() {
        if entry.depth() == 0 || entry.file_type().is_dir() {
            continue;
        }
        let path = entry.path();
        if !is_supported_doc(path) {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel_path = rel.to_string_lossy().replace('\\', "/");
        let bytes = fs::read(path)
            .map_err(|e| format!("Failed to read workspace file '{}': {}", rel_path, e))?;
        let updated_at = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .map(|t| {
                let dt: DateTime<Utc> = t.into();
                dt.to_rfc3339()
            })
            .unwrap_or_else(|| Utc::now().to_rfc3339());

        files.push(CollectedWorkspaceFile {
            rel_path,
            bytes,
            updated_at,
        });
    }

    // Include Cadence sidecar metadata if present
    let meta_path = root.join(".cadence").join("meta.json");
    if meta_path.is_file() {
        if let Ok(bytes) = fs::read(&meta_path) {
            let updated_at = fs::metadata(&meta_path)
                .ok()
                .and_then(|m| m.modified().ok())
                .map(|t| {
                    let dt: DateTime<Utc> = t.into();
                    dt.to_rfc3339()
                })
                .unwrap_or_else(|| Utc::now().to_rfc3339());
            files.push(CollectedWorkspaceFile {
                rel_path: ".cadence/meta.json".into(),
                bytes,
                updated_at,
            });
        }
    }

    files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    Ok(files)
}

#[tauri::command]
pub fn create_local_snapshot(
    root: String,
    doc_path: String,
    label: String,
    content: String,
) -> Result<SnapshotRecord, String> {
    let root_path = PathBuf::from(&root);
    let slug = safe_doc_slug(&doc_path);
    let snap_dir = root_path.join(".cadence").join("snapshots").join(&slug);
    fs::create_dir_all(&snap_dir)
        .map_err(|e| format!("Failed to create snapshots directory: {}", e))?;

    let now = Utc::now();
    let ts_ms = now.timestamp_millis();
    let clean_label = if label.trim().is_empty() {
        "Snapshot".to_string()
    } else {
        label.trim().to_string()
    };

    let record = SnapshotRecord {
        id: format!("snap-{}", ts_ms),
        doc_path: doc_path.clone(),
        label: clean_label,
        source: "local".into(),
        created_at: now.to_rfc3339(),
        word_count: content.split_whitespace().count(),
        content,
    };

    let json_text = serde_json::to_string_pretty(&record)
        .map_err(|e| format!("Failed to serialize snapshot: {}", e))?;
    let file_path = snap_dir.join(format!("{}.json", ts_ms));
    fs::write(&file_path, json_text)
        .map_err(|e| format!("Failed to write snapshot file: {}", e))?;

    // Prune older snapshots beyond MAX_SNAPSHOTS_PER_DOC (50)
    if let Ok(entries) = fs::read_dir(&snap_dir) {
        let mut json_files: Vec<(String, PathBuf)> = entries
            .flatten()
            .filter_map(|entry| {
                let p = entry.path();
                let name = p.file_name()?.to_str()?.to_string();
                if name.ends_with(".json") {
                    Some((name, p))
                } else {
                    None
                }
            })
            .collect();

        // Filenames are `<timestamp_ms>.json`, so reverse sort keeps newest first
        json_files.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, old_path) in json_files.into_iter().skip(MAX_SNAPSHOTS_PER_DOC) {
            let _ = fs::remove_file(old_path);
        }
    }

    Ok(record)
}

#[tauri::command]
pub fn list_local_snapshots(root: String, doc_path: String) -> Result<Vec<SnapshotRecord>, String> {
    let root_path = PathBuf::from(&root);
    let slug = safe_doc_slug(&doc_path);
    let snap_dir = root_path.join(".cadence").join("snapshots").join(&slug);
    if !snap_dir.exists() {
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(&snap_dir)
        .map_err(|e| format!("Failed to read snapshots directory: {}", e))?;

    let mut records = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(record) = serde_json::from_str::<SnapshotRecord>(&raw) {
                records.push(record);
            }
        }
    }

    records.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(records)
}

#[tauri::command]
pub async fn backup_workspace_to_github(
    root: String,
    repo: String,
    message: String,
) -> Result<BackupResult, String> {
    let token = secrets::load_secret(oauth::GITHUB_ACCESS_TOKEN_KEY)?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            "GitHub access token is missing. Connect GitHub in Settings → Connections.".to_string()
        })?;

    let root_path = PathBuf::from(&root);
    let files = collect_workspace_files(&root_path)?;
    let now_iso = Utc::now().to_rfc3339();

    if files.is_empty() {
        return Ok(BackupResult {
            ok: true,
            provider: "github".into(),
            detail: "No workspace documents found to back up.".into(),
            timestamp: now_iso,
            file_count: 0,
            remote_url: None,
        });
    }

    let client = Client::new();
    let cleaned_input = repo
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_end_matches(".git")
        .trim_matches('/');

    let (full_repo, repo_short_name) = if cleaned_input.is_empty() {
        let user_resp = client
            .get("https://api.github.com/user")
            .bearer_auth(&token)
            .header("user-agent", USER_AGENT)
            .header("accept", "application/vnd.github+json")
            .send()
            .await
            .map_err(|e| format!("GitHub user lookup network error: {}", e))?;
        let user_val: Value = user_resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse GitHub user profile: {}", e))?;
        let login = user_val["login"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Could not determine GitHub username.".to_string())?;
        (
            format!("{}/cadence-vault", login),
            "cadence-vault".to_string(),
        )
    } else if let Some((_, name)) = cleaned_input.split_once('/') {
        (cleaned_input.to_string(), name.to_string())
    } else {
        let user_resp = client
            .get("https://api.github.com/user")
            .bearer_auth(&token)
            .header("user-agent", USER_AGENT)
            .header("accept", "application/vnd.github+json")
            .send()
            .await
            .map_err(|e| format!("GitHub user lookup network error: {}", e))?;
        let user_val: Value = user_resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse GitHub user profile: {}", e))?;
        let login = user_val["login"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Could not determine GitHub username.".to_string())?;
        (
            format!("{}/{}", login, cleaned_input),
            cleaned_input.to_string(),
        )
    };

    // Ensure the target repository exists; if 404, create a private backup repository
    let repo_url = format!("https://api.github.com/repos/{}", full_repo);
    let repo_resp = client
        .get(&repo_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("GitHub repository check network error: {}", e))?;

    let default_branch = if repo_resp.status() == StatusCode::NOT_FOUND {
        let create_resp = client
            .post("https://api.github.com/user/repos")
            .bearer_auth(&token)
            .header("user-agent", USER_AGENT)
            .header("accept", "application/vnd.github+json")
            .header("x-github-api-version", "2022-11-28")
            .json(&json!({
                "name": repo_short_name,
                "private": true,
                "auto_init": true,
                "description": "Cadence Studio private workspace backup",
            }))
            .send()
            .await
            .map_err(|e| format!("GitHub private repo creation network error: {}", e))?;

        let create_status = create_resp.status();
        let create_val: Value = create_resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse GitHub repo creation response: {}", e))?;

        if !create_status.is_success() {
            let msg = create_val["message"]
                .as_str()
                .unwrap_or("Failed to create private backup repository");
            return Err(format!(
                "GitHub private repo creation failed ({}): {}",
                create_status, msg
            ));
        }

        create_val["default_branch"]
            .as_str()
            .unwrap_or("main")
            .to_string()
    } else if repo_resp.status().is_success() {
        let repo_val: Value = repo_resp.json().await.unwrap_or(Value::Null);
        repo_val["default_branch"]
            .as_str()
            .unwrap_or("main")
            .to_string()
    } else {
        let status = repo_resp.status();
        let err_val: Value = repo_resp.json().await.unwrap_or(Value::Null);
        let msg = err_val["message"]
            .as_str()
            .unwrap_or("Failed to access GitHub backup repository");
        return Err(format!("GitHub repo error ({}): {}", status, msg));
    };

    // Resolve current HEAD commit SHA (or initialize empty repo if needed)
    let ref_url = format!(
        "https://api.github.com/repos/{}/git/ref/heads/{}",
        full_repo,
        urlencoding::encode(&default_branch)
    );
    let mut ref_resp = client
        .get(&ref_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("GitHub HEAD ref lookup network error: {}", e))?;

    if ref_resp.status() == StatusCode::CONFLICT || ref_resp.status() == StatusCode::NOT_FOUND {
        // Bootstrap an empty repository with a README so Git Data API accepts blobs/trees
        let init_url = format!(
            "https://api.github.com/repos/{}/contents/README.md",
            full_repo
        );
        let _ = client
            .put(&init_url)
            .bearer_auth(&token)
            .header("user-agent", USER_AGENT)
            .header("accept", "application/vnd.github+json")
            .header("x-github-api-version", "2022-11-28")
            .json(&json!({
                "message": "Initialize Cadence backup vault",
                "content": STANDARD.encode(b"# Cadence Backup Vault\n"),
                "branch": default_branch,
            }))
            .send()
            .await;

        ref_resp = client
            .get(&ref_url)
            .bearer_auth(&token)
            .header("user-agent", USER_AGENT)
            .header("accept", "application/vnd.github+json")
            .header("x-github-api-version", "2022-11-28")
            .send()
            .await
            .map_err(|e| format!("GitHub HEAD ref retry error: {}", e))?;
    }

    let ref_status = ref_resp.status();
    let ref_val: Value = ref_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub ref response: {}", e))?;

    if !ref_status.is_success() {
        let msg = ref_val["message"]
            .as_str()
            .unwrap_or("Failed to resolve backup branch HEAD");
        return Err(format!("GitHub ref error ({}): {}", ref_status, msg));
    }

    let parent_sha = ref_val["object"]["sha"]
        .as_str()
        .ok_or_else(|| "GitHub ref missing HEAD commit SHA.".to_string())?
        .to_string();

    // 1. Create Git blobs for each collected workspace file
    let blobs_url = format!("https://api.github.com/repos/{}/git/blobs", full_repo);
    let mut tree_entries = Vec::with_capacity(files.len());
    for file in &files {
        let blob_resp = client
            .post(&blobs_url)
            .bearer_auth(&token)
            .header("user-agent", USER_AGENT)
            .header("accept", "application/vnd.github+json")
            .header("x-github-api-version", "2022-11-28")
            .json(&json!({
                "content": STANDARD.encode(&file.bytes),
                "encoding": "base64",
            }))
            .send()
            .await
            .map_err(|e| format!("GitHub blob upload error for '{}': {}", file.rel_path, e))?;

        let blob_status = blob_resp.status();
        let blob_val: Value = blob_resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse GitHub blob response: {}", e))?;

        if !blob_status.is_success() {
            let msg = blob_val["message"]
                .as_str()
                .unwrap_or("Blob creation failed");
            return Err(format!(
                "GitHub blob error for '{}' ({}): {}",
                file.rel_path, blob_status, msg
            ));
        }

        let blob_sha = blob_val["sha"]
            .as_str()
            .ok_or_else(|| format!("GitHub blob response missing SHA for '{}'.", file.rel_path))?;

        tree_entries.push(json!({
            "path": file.rel_path,
            "mode": "100644",
            "type": "blob",
            "sha": blob_sha,
        }));
    }

    // 2. Create Git tree
    let trees_url = format!("https://api.github.com/repos/{}/git/trees", full_repo);
    let tree_resp = client
        .post(&trees_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .json(&json!({ "tree": tree_entries }))
        .send()
        .await
        .map_err(|e| format!("GitHub tree creation network error: {}", e))?;

    let tree_status = tree_resp.status();
    let tree_val: Value = tree_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub tree response: {}", e))?;

    if !tree_status.is_success() {
        let msg = tree_val["message"]
            .as_str()
            .unwrap_or("Tree creation failed");
        return Err(format!("GitHub tree error ({}): {}", tree_status, msg));
    }

    let tree_sha = tree_val["sha"]
        .as_str()
        .ok_or_else(|| "GitHub tree response missing SHA.".to_string())?;

    // 3. Create single clean commit
    let commit_msg = if message.trim().is_empty() {
        format!("Cadence workspace backup ({})", Utc::now().format("%Y-%m-%d %H:%M UTC"))
    } else {
        message.trim().to_string()
    };

    let commits_url = format!("https://api.github.com/repos/{}/git/commits", full_repo);
    let commit_resp = client
        .post(&commits_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .json(&json!({
            "message": commit_msg,
            "tree": tree_sha,
            "parents": [parent_sha],
        }))
        .send()
        .await
        .map_err(|e| format!("GitHub commit creation network error: {}", e))?;

    let commit_status = commit_resp.status();
    let commit_val: Value = commit_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub commit response: {}", e))?;

    if !commit_status.is_success() {
        let msg = commit_val["message"]
            .as_str()
            .unwrap_or("Commit creation failed");
        return Err(format!("GitHub commit error ({}): {}", commit_status, msg));
    }

    let new_commit_sha = commit_val["sha"]
        .as_str()
        .ok_or_else(|| "GitHub commit response missing SHA.".to_string())?
        .to_string();

    // 4. Advance branch ref to the new commit
    let update_ref_url = format!(
        "https://api.github.com/repos/{}/git/refs/heads/{}",
        full_repo,
        urlencoding::encode(&default_branch)
    );
    let patch_resp = client
        .patch(&update_ref_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .json(&json!({
            "sha": new_commit_sha,
            "force": false,
        }))
        .send()
        .await
        .map_err(|e| format!("GitHub ref update network error: {}", e))?;

    let patch_status = patch_resp.status();
    if !patch_status.is_success() {
        let err_val: Value = patch_resp.json().await.unwrap_or(Value::Null);
        let msg = err_val["message"]
            .as_str()
            .unwrap_or("Failed to update branch ref");
        return Err(format!("GitHub ref update error ({}): {}", patch_status, msg));
    }

    let short_sha = &new_commit_sha[..new_commit_sha.len().min(7)];
    let file_count = files.len();

    Ok(BackupResult {
        ok: true,
        provider: "github".into(),
        detail: format!(
            "Backed up {} file{} to {} ({})",
            file_count,
            if file_count == 1 { "" } else { "s" },
            full_repo,
            short_sha
        ),
        timestamp: Utc::now().to_rfc3339(),
        file_count,
        remote_url: Some(format!(
            "https://github.com/{}/commit/{}",
            full_repo, new_commit_sha
        )),
    })
}

#[tauri::command]
pub async fn backup_workspace_to_drive(
    root: String,
    folder_name: String,
) -> Result<BackupResult, String> {
    let root_path = PathBuf::from(&root);
    let files = collect_workspace_files(&root_path)?;
    let now = Utc::now();

    let clean_folder = if folder_name.trim().trim_matches('/').is_empty() {
        "Cadence Backups".to_string()
    } else {
        folder_name.trim().trim_matches('/').to_string()
    };

    let client = Client::new();
    let mut access_token = oauth::get_google_access_token().await?;
    let folder_id =
        publish::find_or_create_drive_folder(&client, &mut access_token, &clean_folder).await?;

    let serialized_files: Vec<Value> = files
        .iter()
        .map(|f| {
            json!({
                "path": f.rel_path,
                "updatedAt": f.updated_at,
                "size": f.bytes.len(),
                "content": String::from_utf8_lossy(&f.bytes),
            })
        })
        .collect();

    let archive = json!({
        "version": 1,
        "exportedAt": now.to_rfc3339(),
        "fileCount": serialized_files.len(),
        "files": serialized_files,
    });
    let archive_bytes = serde_json::to_vec_pretty(&archive)
        .map_err(|e| format!("Failed to serialize Drive backup archive: {}", e))?;

    let filename = format!("cadence-backup-{}.json", now.format("%Y-%m-%d-%H%M%S"));
    let metadata = json!({
        "name": filename,
        "mimeType": "application/json",
        "parents": [folder_id],
    });

    let boundary = format!(
        "cadence_drive_backup_{}",
        now.timestamp_nanos_opt().unwrap_or(0)
    );
    let content_type_header = format!("multipart/related; boundary={}", boundary);
    let body_bytes = publish::build_multipart_related(
        &boundary,
        &metadata.to_string(),
        "application/json; charset=UTF-8",
        &archive_bytes,
    );

    let upload_url =
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink";

    let mut resp = client
        .post(upload_url)
        .bearer_auth(&access_token)
        .header("content-type", &content_type_header)
        .header("user-agent", USER_AGENT)
        .body(body_bytes.clone())
        .send()
        .await
        .map_err(|e| format!("Google Drive backup upload network error: {}", e))?;

    if resp.status() == StatusCode::UNAUTHORIZED {
        access_token = oauth::refresh_google_access_token().await?;
        resp = client
            .post(upload_url)
            .bearer_auth(&access_token)
            .header("content-type", &content_type_header)
            .header("user-agent", USER_AGENT)
            .body(body_bytes)
            .send()
            .await
            .map_err(|e| format!("Google Drive backup upload retry error: {}", e))?;
    }

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Google Drive backup response: {}", e))?;

    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .unwrap_or("Unknown Google Drive backup error");
        return Err(format!("Google Drive backup failed ({}): {}", status, msg));
    }

    let file_id = val["id"].as_str().unwrap_or("");
    let remote_url = val["webViewLink"]
        .as_str()
        .map(|s| s.to_string())
        .or_else(|| {
            if file_id.is_empty() {
                None
            } else {
                Some(format!("https://drive.google.com/file/d/{}/view", file_id))
            }
        });

    let file_count = files.len();

    Ok(BackupResult {
        ok: true,
        provider: "drive".into(),
        detail: format!(
            "Uploaded {} ({} file{}) to Google Drive /{}",
            filename,
            file_count,
            if file_count == 1 { "" } else { "s" },
            clean_folder
        ),
        timestamp: Utc::now().to_rfc3339(),
        file_count,
        remote_url,
    })
}

fn should_ignore_watched_rel(rel: &Path) -> bool {
    for comp in rel.components() {
        if let Component::Normal(os_str) = comp {
            let name = os_str.to_string_lossy();
            if name == ".cadence"
                || name == ".git"
                || name == "node_modules"
                || name == "target"
                || name == "dist"
                || name.starts_with('.')
            {
                return true;
            }
        }
    }
    false
}

#[tauri::command]
pub fn start_workspace_watcher(app: tauri::AppHandle, root: String) -> Result<(), String> {
    let root_path = PathBuf::from(&root);
    if !root_path.exists() {
        fs::create_dir_all(&root_path)
            .map_err(|e| format!("Failed to prepare workspace directory for watching: {}", e))?;
    }
    let canonical_root = fs::canonicalize(&root_path).ok();

    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher: RecommendedWatcher =
        notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let _ = tx.send(res);
        })
        .map_err(|e| format!("Failed to initialize filesystem watcher: {}", e))?;

    watcher
        .watch(&root_path, RecursiveMode::Recursive)
        .map_err(|e| format!("Failed to watch workspace '{}': {}", root, e))?;

    // Replace any previously active watcher so switching folders does not leak watchers
    let slot = ACTIVE_WATCHER.get_or_init(|| Mutex::new(None));
    {
        let mut guard = slot
            .lock()
            .map_err(|_| "Workspace watcher lock was poisoned.".to_string())?;
        *guard = Some(watcher);
    }

    std::thread::spawn(move || {
        let started_at = Instant::now();
        let startup_grace = Duration::from_secs(3);
        let mut recent_emits: HashMap<String, Instant> = HashMap::new();
        let debounce_window = Duration::from_millis(500);

        while let Ok(event_res) = rx.recv() {
            let Ok(event) = event_res else {
                continue;
            };

            let now = Instant::now();
            if now.duration_since(started_at) < startup_grace {
                continue;
            }

            match event.kind {
                EventKind::Modify(notify::event::ModifyKind::Metadata(_)) => continue,
                EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_) => {}
                _ => continue,
            }

            for path in event.paths {
                let rel_opt = path.strip_prefix(&root_path).ok().or_else(|| {
                    canonical_root
                        .as_ref()
                        .and_then(|c| path.strip_prefix(c).ok())
                });

                let Some(rel) = rel_opt else {
                    continue;
                };

                if should_ignore_watched_rel(rel) {
                    continue;
                }

                if !is_supported_doc(&path) {
                    continue;
                }

                let rel_str = rel.to_string_lossy().replace('\\', "/");
                if rel_str.is_empty() {
                    continue;
                }

                if let Some(last) = recent_emits.get(&rel_str) {
                    if now.duration_since(*last) < debounce_window {
                        continue;
                    }
                }
                recent_emits.insert(rel_str.clone(), now);

                let _ = app.emit("cadence://external-change", rel_str);
            }
        }
    });

    Ok(())
}

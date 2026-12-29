use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::{DateTime, Utc};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::Sha1;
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
use crate::remote_server::RemoteServerManager;
use crate::secrets;
use crate::workspace::{atomic_write_bytes, is_supported_doc, resolve_safe_path, safe_doc_slug};

const USER_AGENT: &str = "Cadence-Writer/1.5";
const MAX_AUTO_SNAPSHOTS_PER_DOC: usize = 50;
const MAX_DRIVE_BACKUPS: usize = 30;

static ACTIVE_WATCHER: OnceLock<Mutex<Option<RecommendedWatcher>>> = OnceLock::new();

fn http_client() -> Client {
    Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_else(|_| Client::new())
}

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
    #[serde(default)]
    pub content_hash: Option<String>,
    #[serde(default)]
    pub pinned: bool,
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

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CloudBackupEntry {
    pub id: String,
    pub provider: String,
    pub label: String,
    pub created_at: String,
    pub url: Option<String>,
    pub size: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CloudRestoreResult {
    pub ok: bool,
    pub provider: String,
    pub restored_files: Vec<String>,
    pub detail: String,
}

struct CollectedWorkspaceFile {
    rel_path: String,
    bytes: Vec<u8>,
    updated_at: String,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

/// Computes the exact Git object SHA-1 hash for a blob: `SHA1("blob <len>\0<bytes>")`.
pub fn git_blob_sha1(bytes: &[u8]) -> String {
    let header = format!("blob {}\0", bytes.len());
    let mut hasher = Sha1::new();
    hasher.update(header.as_bytes());
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

fn is_auto_snapshot_label(label: &str) -> bool {
    let lower = label.trim().to_lowercase();
    lower.is_empty()
        || lower == "snapshot"
        || lower == "auto-snapshot"
        || lower == "auto-save"
        || lower == "before ai edit"
        || lower == "before publish"
        || lower == "before restore"
        || lower.starts_with("conflict safety copy")
}

fn is_named_milestone(record: &SnapshotRecord) -> bool {
    record.pinned || !is_auto_snapshot_label(&record.label)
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

fn workspace_payload_hash(files: &[CollectedWorkspaceFile]) -> String {
    let mut hasher = Sha256::new();
    for f in files {
        hasher.update(f.rel_path.as_bytes());
        hasher.update(b"\0");
        hasher.update(&(f.bytes.len() as u64).to_le_bytes());
        hasher.update(&f.bytes);
        hasher.update(b"\n");
    }
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{:02x}", b)).collect()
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

    let raw_label = label.trim();
    let is_milestone = !is_auto_snapshot_label(raw_label);
    let clean_label = if raw_label.is_empty() {
        "Snapshot".to_string()
    } else {
        raw_label.to_string()
    };

    let new_hash = sha256_hex(content.as_bytes());

    // Load existing snapshots to deduplicate consecutive identical content
    let mut existing_files: Vec<(String, PathBuf, SnapshotRecord)> = Vec::new();
    if let Ok(entries) = fs::read_dir(&snap_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            let Some(name) = p.file_name().and_then(|n| n.to_str()).map(|s| s.to_string()) else {
                continue;
            };
            if !name.ends_with(".json") {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&p) {
                if let Ok(rec) = serde_json::from_str::<SnapshotRecord>(&raw) {
                    existing_files.push((name, p, rec));
                }
            }
        }
    }
    existing_files.sort_by(|a, b| b.0.cmp(&a.0));

    if let Some((_, _, latest)) = existing_files.first() {
        let latest_hash = latest
            .content_hash
            .clone()
            .unwrap_or_else(|| sha256_hex(latest.content.as_bytes()));
        if latest_hash == new_hash {
            // Skip duplicate consecutive snapshot unless caller is naming a brand-new distinct milestone
            if !is_milestone || latest.label == clean_label {
                return Ok(latest.clone());
            }
        }
    }

    let now = Utc::now();
    let ts_ms = now.timestamp_millis();
    let record = SnapshotRecord {
        id: format!("snap-{}", ts_ms),
        doc_path: doc_path.clone(),
        label: clean_label,
        source: "local".into(),
        created_at: now.to_rfc3339(),
        word_count: content.split_whitespace().count(),
        content,
        content_hash: Some(new_hash),
        pinned: is_milestone,
    };

    let json_text = serde_json::to_string_pretty(&record)
        .map_err(|e| format!("Failed to serialize snapshot: {}", e))?;
    let file_name = format!("{}.json", ts_ms);
    let file_path = snap_dir.join(&file_name);
    atomic_write_bytes(&file_path, json_text.as_bytes())
        .map_err(|e| format!("Failed to write snapshot file: {}", e))?;

    existing_files.insert(0, (file_name, file_path, record.clone()));

    // Rolling 50-snapshot eviction: ONLY evict non-milestone auto snapshots; protect named milestones!
    let mut auto_seen = 0usize;
    for (_, path, rec) in existing_files {
        if is_named_milestone(&rec) {
            continue;
        }
        auto_seen += 1;
        if auto_seen > MAX_AUTO_SNAPSHOTS_PER_DOC {
            let _ = fs::remove_file(path);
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
            if let Ok(mut record) = serde_json::from_str::<SnapshotRecord>(&raw) {
                if !record.pinned && !is_auto_snapshot_label(&record.label) {
                    record.pinned = true;
                }
                records.push(record);
            }
        }
    }

    records.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(records)
}

#[tauri::command]
pub fn delete_local_snapshot(
    root: String,
    doc_path: String,
    snapshot_id: String,
) -> Result<bool, String> {
    let clean_id = snapshot_id.trim();
    if clean_id.is_empty() {
        return Err("Snapshot ID must not be empty.".into());
    }
    let root_path = PathBuf::from(&root);
    let slug = safe_doc_slug(&doc_path);
    let snap_dir = root_path.join(".cadence").join("snapshots").join(&slug);
    if !snap_dir.is_dir() {
        return Ok(false);
    }

    // Fast path: snap-<ts_ms> -> <ts_ms>.json
    if let Some(ts_part) = clean_id.strip_prefix("snap-") {
        if ts_part.chars().all(|c| c.is_ascii_digit()) {
            let direct = snap_dir.join(format!("{}.json", ts_part));
            if direct.is_file() {
                fs::remove_file(&direct)
                    .map_err(|e| format!("Failed to delete snapshot: {}", e))?;
                return Ok(true);
            }
        }
    }

    // Fallback scan by record.id
    if let Ok(entries) = fs::read_dir(&snap_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(rec) = serde_json::from_str::<SnapshotRecord>(&raw) {
                    if rec.id == clean_id {
                        fs::remove_file(&path)
                            .map_err(|e| format!("Failed to delete snapshot: {}", e))?;
                        return Ok(true);
                    }
                }
            }
        }
    }

    Ok(false)
}

async fn resolve_github_repo_target(
    client: &Client,
    token: &str,
    repo: &str,
) -> Result<(String, String, String, String), String> {
    // Returns (full_repo, owner, repo_short_name, authed_login)
    let user_resp = client
        .get("https://api.github.com/user")
        .bearer_auth(token)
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
        .ok_or_else(|| "Could not determine GitHub username.".to_string())?
        .to_string();

    let cleaned_input = repo
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_end_matches(".git")
        .trim_matches('/');

    if cleaned_input.is_empty() {
        Ok((
            format!("{}/cadence-vault", login),
            login.clone(),
            "cadence-vault".to_string(),
            login,
        ))
    } else if let Some((owner, name)) = cleaned_input.split_once('/') {
        Ok((
            format!("{}/{}", owner, name),
            owner.to_string(),
            name.to_string(),
            login,
        ))
    } else {
        Ok((
            format!("{}/{}", login, cleaned_input),
            login.clone(),
            cleaned_input.to_string(),
            login,
        ))
    }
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

    let client = http_client();
    let (full_repo, owner, repo_short_name, authed_login) =
        resolve_github_repo_target(&client, &token, &repo).await?;

    // Ensure target repository exists; if 404, create under personal account or org!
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
        let create_endpoint = if owner.eq_ignore_ascii_case(&authed_login) {
            "https://api.github.com/user/repos".to_string()
        } else {
            format!(
                "https://api.github.com/orgs/{}/repos",
                urlencoding::encode(&owner)
            )
        };
        let create_resp = client
            .post(&create_endpoint)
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

    // Resolve current HEAD commit SHA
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

    // Fetch parent commit -> base_tree SHA + existing recursive tree map so we NEVER wipe untracked files
    // and ONLY upload changed blobs!
    let commit_get_url = format!(
        "https://api.github.com/repos/{}/git/commits/{}",
        full_repo, parent_sha
    );
    let commit_get_resp = client
        .get(&commit_get_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("GitHub parent commit lookup error: {}", e))?;
    let commit_get_val: Value = commit_get_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub parent commit: {}", e))?;
    let base_tree_sha = commit_get_val["tree"]["sha"]
        .as_str()
        .ok_or_else(|| "GitHub parent commit missing tree SHA.".to_string())?
        .to_string();

    let mut existing_blobs: HashMap<String, String> = HashMap::new();
    let existing_tree_url = format!(
        "https://api.github.com/repos/{}/git/trees/{}?recursive=1",
        full_repo, base_tree_sha
    );
    if let Ok(tr_resp) = client
        .get(&existing_tree_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .send()
        .await
    {
        if tr_resp.status().is_success() {
            if let Ok(tr_val) = tr_resp.json::<Value>().await {
                if let Some(items) = tr_val["tree"].as_array() {
                    for item in items {
                        if item["type"].as_str() == Some("blob") {
                            if let (Some(p), Some(sha)) =
                                (item["path"].as_str(), item["sha"].as_str())
                            {
                                existing_blobs.insert(p.to_string(), sha.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    // 1. Upload Git blobs ONLY for new or modified files (using exact git blob SHA-1)
    let blobs_url = format!("https://api.github.com/repos/{}/git/blobs", full_repo);
    let mut tree_entries = Vec::new();
    let mut uploaded_count = 0usize;

    for file in &files {
        let local_sha = git_blob_sha1(&file.bytes);
        if existing_blobs.get(&file.rel_path).map(|s| s.as_str()) == Some(local_sha.as_str()) {
            continue;
        }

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
        uploaded_count += 1;
    }

    // Skip creating an empty commit when nothing changed!
    if tree_entries.is_empty() {
        let short_sha = &parent_sha[..parent_sha.len().min(7)];
        return Ok(BackupResult {
            ok: true,
            provider: "github".into(),
            detail: format!(
                "Workspace already up to date in {} ({} — 0 changes)",
                full_repo, short_sha
            ),
            timestamp: Utc::now().to_rfc3339(),
            file_count: files.len(),
            remote_url: Some(format!(
                "https://github.com/{}/commit/{}",
                full_repo, parent_sha
            )),
        });
    }

    // 2. Create Git tree layered onto `base_tree` (preserves untracked & multi-device files)
    let trees_url = format!("https://api.github.com/repos/{}/git/trees", full_repo);
    let tree_resp = client
        .post(&trees_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .json(&json!({
            "base_tree": base_tree_sha,
            "tree": tree_entries,
        }))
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
        format!(
            "Cadence workspace backup ({})",
            Utc::now().format("%Y-%m-%d %H:%M UTC")
        )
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

    Ok(BackupResult {
        ok: true,
        provider: "github".into(),
        detail: format!(
            "Backed up {} changed file{} to {} ({})",
            uploaded_count,
            if uploaded_count == 1 { "" } else { "s" },
            full_repo,
            short_sha
        ),
        timestamp: Utc::now().to_rfc3339(),
        file_count: uploaded_count,
        remote_url: Some(format!(
            "https://github.com/{}/commit/{}",
            full_repo, new_commit_sha
        )),
    })
}

async fn list_drive_backup_files_raw(
    client: &Client,
    access_token: &mut String,
    folder_id: &str,
    limit: usize,
) -> Result<Vec<Value>, String> {
    let query = format!(
        "'{}' in parents and name contains 'cadence-backup-' and trashed=false",
        folder_id.replace('\'', "\\'")
    );
    let url = format!(
        "https://www.googleapis.com/drive/v3/files?q={}&orderBy=createdTime%20desc&pageSize={}&fields=files(id,name,createdTime,size,webViewLink,appProperties)",
        urlencoding::encode(&query),
        limit.clamp(1, 100)
    );

    let mut resp = client
        .get(&url)
        .bearer_auth(access_token.as_str())
        .header("user-agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| format!("Google Drive list backups error: {}", e))?;

    if resp.status() == StatusCode::UNAUTHORIZED {
        *access_token = oauth::refresh_google_access_token().await?;
        resp = client
            .get(&url)
            .bearer_auth(access_token.as_str())
            .header("user-agent", USER_AGENT)
            .send()
            .await
            .map_err(|e| format!("Google Drive list backups retry error: {}", e))?;
    }

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Drive backups list: {}", e))?;
    if !status.is_success() {
        let msg = val["error"]["message"]
            .as_str()
            .unwrap_or("Failed to list Google Drive backups");
        return Err(format!("Google Drive error ({}): {}", status, msg));
    }

    Ok(val["files"].as_array().cloned().unwrap_or_default())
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

    let payload_hash = workspace_payload_hash(&files);

    let client = http_client();
    let mut access_token = oauth::get_google_access_token().await?;
    let folder_id =
        publish::find_or_create_drive_folder(&client, &mut access_token, &clean_folder).await?;

    // Check existing backups to skip identical uploads and prune > MAX_DRIVE_BACKUPS
    let existing = list_drive_backup_files_raw(&client, &mut access_token, &folder_id, 60)
        .await
        .unwrap_or_default();

    if let Some(latest) = existing.first() {
        let latest_hash = latest["appProperties"]["cadenceHash"].as_str();
        if latest_hash == Some(payload_hash.as_str()) {
            let remote_url = latest["webViewLink"].as_str().map(|s| s.to_string());
            return Ok(BackupResult {
                ok: true,
                provider: "drive".into(),
                detail: format!(
                    "Google Drive /{} is already up to date (0 changes).",
                    clean_folder
                ),
                timestamp: now.to_rfc3339(),
                file_count: files.len(),
                remote_url,
            });
        }
    }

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
        "contentHash": payload_hash,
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
        "appProperties": {
            "cadenceHash": payload_hash,
        }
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

    // Prune older Drive backups beyond latest 30 (we just added 1, so keep 29 of `existing`)
    for old_file in existing.iter().skip(MAX_DRIVE_BACKUPS.saturating_sub(1)) {
        if let Some(old_id) = old_file["id"].as_str().filter(|s| !s.is_empty()) {
            let del_url = format!(
                "https://www.googleapis.com/drive/v3/files/{}",
                urlencoding::encode(old_id)
            );
            let _ = client
                .delete(&del_url)
                .bearer_auth(&access_token)
                .header("user-agent", USER_AGENT)
                .send()
                .await;
        }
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

// ================= CLOUD RESTORE COMMANDS =================

#[tauri::command]
pub async fn list_github_backups(
    repo: String,
    limit: Option<usize>,
) -> Result<Vec<CloudBackupEntry>, String> {
    let token = secrets::load_secret(oauth::GITHUB_ACCESS_TOKEN_KEY)?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            "GitHub access token is missing. Connect GitHub in Settings → Connections.".to_string()
        })?;

    let client = http_client();
    let (full_repo, _, _, _) = resolve_github_repo_target(&client, &token, &repo).await?;
    let per_page = limit.unwrap_or(20).clamp(1, 50);

    let url = format!(
        "https://api.github.com/repos/{}/commits?per_page={}",
        full_repo, per_page
    );
    let resp = client
        .get(&url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("GitHub backup list network error: {}", e))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub commits: {}", e))?;
    if !status.is_success() {
        let msg = val["message"]
            .as_str()
            .unwrap_or("Failed to list GitHub backups");
        return Err(format!("GitHub backup list error ({}): {}", status, msg));
    }

    let mut entries = Vec::new();
    if let Some(arr) = val.as_array() {
        for item in arr {
            let Some(sha) = item["sha"].as_str() else {
                continue;
            };
            let msg = item["commit"]["message"]
                .as_str()
                .and_then(|m| m.lines().next())
                .unwrap_or("Backup commit")
                .to_string();
            let date = item["commit"]["committer"]["date"]
                .as_str()
                .or_else(|| item["commit"]["author"]["date"].as_str())
                .unwrap_or("")
                .to_string();
            let html_url = item["html_url"].as_str().map(|s| s.to_string());
            entries.push(CloudBackupEntry {
                id: sha.to_string(),
                provider: "github".into(),
                label: msg,
                created_at: date,
                url: html_url,
                size: None,
            });
        }
    }

    Ok(entries)
}

#[tauri::command]
pub async fn restore_github_backup(
    root: String,
    repo: String,
    commit_sha: String,
    doc_path: Option<String>,
) -> Result<CloudRestoreResult, String> {
    let token = secrets::load_secret(oauth::GITHUB_ACCESS_TOKEN_KEY)?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            "GitHub access token is missing. Connect GitHub in Settings → Connections.".to_string()
        })?;
    let clean_sha = commit_sha.trim();
    if clean_sha.is_empty() {
        return Err("Commit SHA is required to restore from GitHub.".into());
    }

    let client = http_client();
    let (full_repo, _, _, _) = resolve_github_repo_target(&client, &token, &repo).await?;

    let commit_url = format!(
        "https://api.github.com/repos/{}/git/commits/{}",
        full_repo,
        urlencoding::encode(clean_sha)
    );
    let commit_resp = client
        .get(&commit_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("GitHub commit fetch error: {}", e))?;
    let commit_val: Value = commit_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub commit: {}", e))?;
    let tree_sha = commit_val["tree"]["sha"]
        .as_str()
        .ok_or_else(|| "GitHub commit missing tree SHA.".to_string())?;

    let tree_url = format!(
        "https://api.github.com/repos/{}/git/trees/{}?recursive=1",
        full_repo, tree_sha
    );
    let tree_resp = client
        .get(&tree_url)
        .bearer_auth(&token)
        .header("user-agent", USER_AGENT)
        .header("accept", "application/vnd.github+json")
        .header("x-github-api-version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("GitHub tree fetch error: {}", e))?;
    let tree_val: Value = tree_resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse GitHub tree: {}", e))?;

    let target_filter = doc_path
        .map(|p| p.trim().replace('\\', "/").trim_start_matches('/').to_string())
        .filter(|p| !p.is_empty());

    let root_path = PathBuf::from(&root);
    let mut restored_files = Vec::new();

    let items = tree_val["tree"].as_array().cloned().unwrap_or_default();
    for item in items {
        if item["type"].as_str() != Some("blob") {
            continue;
        }
        let Some(path_str) = item["path"].as_str() else {
            continue;
        };
        let Some(blob_sha) = item["sha"].as_str() else {
            continue;
        };

        if let Some(ref only_doc) = target_filter {
            if path_str != only_doc {
                continue;
            }
        } else if path_str != ".cadence/meta.json" && !is_supported_doc(Path::new(path_str)) {
            continue;
        }

        let blob_url = format!(
            "https://api.github.com/repos/{}/git/blobs/{}",
            full_repo, blob_sha
        );
        let blob_resp = client
            .get(&blob_url)
            .bearer_auth(&token)
            .header("user-agent", USER_AGENT)
            .header("accept", "application/vnd.github+json")
            .header("x-github-api-version", "2022-11-28")
            .send()
            .await
            .map_err(|e| format!("Failed to fetch blob for '{}': {}", path_str, e))?;
        let blob_val: Value = blob_resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse blob for '{}': {}", path_str, e))?;

        let raw_b64 = blob_val["content"]
            .as_str()
            .unwrap_or("")
            .replace(['\r', '\n', ' '], "");
        let bytes = STANDARD
            .decode(raw_b64)
            .map_err(|e| format!("Failed to decode blob for '{}': {}", path_str, e))?;

        let dest = resolve_safe_path(&root_path, path_str)?;
        // Auto-snapshot current local file before overwriting
        if dest.is_file() && is_supported_doc(&dest) {
            if let Ok(prev) = fs::read_to_string(&dest) {
                let _ = create_local_snapshot(
                    root.clone(),
                    path_str.to_string(),
                    "Before restore".into(),
                    prev,
                );
            }
        }
        atomic_write_bytes(&dest, &bytes)?;
        restored_files.push(path_str.to_string());
    }

    if restored_files.is_empty() {
        return Err("No matching files were found in that GitHub backup commit.".into());
    }

    let short_sha = &clean_sha[..clean_sha.len().min(7)];
    Ok(CloudRestoreResult {
        ok: true,
        provider: "github".into(),
        detail: format!(
            "Restored {} file{} from GitHub commit {}",
            restored_files.len(),
            if restored_files.len() == 1 { "" } else { "s" },
            short_sha
        ),
        restored_files,
    })
}

#[tauri::command]
pub async fn list_drive_backups(
    folder_name: String,
    limit: Option<usize>,
) -> Result<Vec<CloudBackupEntry>, String> {
    let clean_folder = if folder_name.trim().trim_matches('/').is_empty() {
        "Cadence Backups".to_string()
    } else {
        folder_name.trim().trim_matches('/').to_string()
    };

    let client = http_client();
    let mut access_token = oauth::get_google_access_token().await?;
    let folder_id =
        publish::find_or_create_drive_folder(&client, &mut access_token, &clean_folder).await?;
    let files =
        list_drive_backup_files_raw(&client, &mut access_token, &folder_id, limit.unwrap_or(20))
            .await?;

    let mut entries = Vec::new();
    for f in files {
        let Some(id) = f["id"].as_str() else {
            continue;
        };
        let name = f["name"].as_str().unwrap_or("Backup archive").to_string();
        let created_at = f["createdTime"].as_str().unwrap_or("").to_string();
        let url = f["webViewLink"].as_str().map(|s| s.to_string());
        let size = f["size"]
            .as_str()
            .and_then(|s| s.parse::<u64>().ok())
            .or_else(|| f["size"].as_u64());
        entries.push(CloudBackupEntry {
            id: id.to_string(),
            provider: "drive".into(),
            label: name,
            created_at,
            url,
            size,
        });
    }

    Ok(entries)
}

#[tauri::command]
pub async fn restore_drive_backup(
    root: String,
    file_id: String,
    doc_path: Option<String>,
) -> Result<CloudRestoreResult, String> {
    let clean_id = file_id.trim();
    if clean_id.is_empty() {
        return Err("Google Drive backup file ID is required.".into());
    }

    let client = http_client();
    let mut access_token = oauth::get_google_access_token().await?;
    let download_url = format!(
        "https://www.googleapis.com/drive/v3/files/{}?alt=media",
        urlencoding::encode(clean_id)
    );

    let mut resp = client
        .get(&download_url)
        .bearer_auth(&access_token)
        .header("user-agent", USER_AGENT)
        .send()
        .await
        .map_err(|e| format!("Google Drive download error: {}", e))?;

    if resp.status() == StatusCode::UNAUTHORIZED {
        access_token = oauth::refresh_google_access_token().await?;
        resp = client
            .get(&download_url)
            .bearer_auth(&access_token)
            .header("user-agent", USER_AGENT)
            .send()
            .await
            .map_err(|e| format!("Google Drive download retry error: {}", e))?;
    }

    let status = resp.status();
    let archive: Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Drive backup archive: {}", e))?;
    if !status.is_success() {
        let msg = archive["error"]["message"]
            .as_str()
            .unwrap_or("Failed to download Google Drive backup");
        return Err(format!("Google Drive restore error ({}): {}", status, msg));
    }

    let target_filter = doc_path
        .map(|p| p.trim().replace('\\', "/").trim_start_matches('/').to_string())
        .filter(|p| !p.is_empty());

    let root_path = PathBuf::from(&root);
    let mut restored_files = Vec::new();

    if let Some(files) = archive["files"].as_array() {
        for f in files {
            let Some(path_str) = f["path"].as_str() else {
                continue;
            };
            let Some(content) = f["content"].as_str() else {
                continue;
            };

            if let Some(ref only_doc) = target_filter {
                if path_str != only_doc {
                    continue;
                }
            } else if path_str != ".cadence/meta.json" && !is_supported_doc(Path::new(path_str)) {
                continue;
            }

            let dest = resolve_safe_path(&root_path, path_str)?;
            if dest.is_file() && is_supported_doc(&dest) {
                if let Ok(prev) = fs::read_to_string(&dest) {
                    let _ = create_local_snapshot(
                        root.clone(),
                        path_str.to_string(),
                        "Before restore".into(),
                        prev,
                    );
                }
            }
            atomic_write_bytes(&dest, content.as_bytes())?;
            restored_files.push(path_str.to_string());
        }
    }

    if restored_files.is_empty() {
        return Err("No matching files were found in that Google Drive backup archive.".into());
    }

    Ok(CloudRestoreResult {
        ok: true,
        provider: "drive".into(),
        detail: format!(
            "Restored {} file{} from Google Drive backup",
            restored_files.len(),
            if restored_files.len() == 1 { "" } else { "s" }
        ),
        restored_files,
    })
}

// ================= WORKSPACE WATCHER =================

enum WatchedChange {
    Doc(String),
    Meta(String),
    Folder(String),
}

fn classify_watched_path(rel: &Path, full_path: &Path) -> Option<WatchedChange> {
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    if rel_str.is_empty() {
        return None;
    }

    // Explicitly watch `.cadence/meta.json` (ignoring temp files, snapshots, trash, sessions)
    if rel_str == ".cadence/meta.json" {
        return Some(WatchedChange::Meta(rel_str));
    }

    // Ignore all other hidden files/dirs and build artifacts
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
                return None;
            }
        }
    }

    if is_supported_doc(full_path) {
        return Some(WatchedChange::Doc(rel_str));
    }

    // Watch folder creations/removals (if path is a dir, or has no file extension on Remove)
    if full_path.is_dir() || (!full_path.exists() && full_path.extension().is_none()) {
        return Some(WatchedChange::Folder(rel_str));
    }

    None
}

#[tauri::command]
pub fn start_workspace_watcher(
    app: tauri::AppHandle,
    remote: tauri::State<'_, RemoteServerManager>,
    root: String,
) -> Result<(), String> {
    let root_path = PathBuf::from(&root);
    if !root_path.exists() {
        fs::create_dir_all(&root_path)
            .map_err(|e| format!("Failed to prepare workspace directory for watching: {}", e))?;
    }
    let canonical_root = fs::canonicalize(&root_path).ok();
    let remote_mgr = remote.inner().clone();

    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher: RecommendedWatcher =
        notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let _ = tx.send(res);
        })
        .map_err(|e| format!("Failed to initialize filesystem watcher: {}", e))?;

    watcher
        .watch(&root_path, RecursiveMode::Recursive)
        .map_err(|e| format!("Failed to watch workspace '{}': {}", root, e))?;

    let slot = ACTIVE_WATCHER.get_or_init(|| Mutex::new(None));
    {
        let mut guard = slot.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(watcher);
    }

    std::thread::spawn(move || {
        let started_at = Instant::now();
        let startup_grace = Duration::from_millis(600);
        let mut recent_emits: HashMap<String, Instant> = HashMap::new();
        let debounce_window = Duration::from_millis(350);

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

                let Some(change) = classify_watched_path(rel, &path) else {
                    continue;
                };

                let (kind_str, rel_str) = match &change {
                    WatchedChange::Doc(p) => ("doc", p.as_str()),
                    WatchedChange::Meta(p) => ("meta", p.as_str()),
                    WatchedChange::Folder(p) => ("folder", p.as_str()),
                };

                let dedup_key = format!("{}:{}", kind_str, rel_str);
                if let Some(last) = recent_emits.get(&dedup_key) {
                    if now.duration_since(*last) < debounce_window {
                        continue;
                    }
                }
                recent_emits.insert(dedup_key, now);

                let _ = app.emit(
                    "cadence://workspace-changed",
                    json!({ "kind": kind_str, "path": rel_str }),
                );

                match change {
                    WatchedChange::Doc(ref p) => {
                        // Backwards-compatible event for doc changes
                        let _ = app.emit("cadence://external-change", p.clone());
                        remote_mgr.broadcast_ws_event(
                            json!({
                                "type": "doc-updated",
                                "path": p,
                                "source": "External Disk"
                            })
                            .to_string(),
                        );
                    }
                    WatchedChange::Meta(_) => {
                        remote_mgr.broadcast_ws_event(
                            json!({
                                "type": "meta-updated",
                                "source": "External Disk"
                            })
                            .to_string(),
                        );
                    }
                    WatchedChange::Folder(ref p) => {
                        remote_mgr.broadcast_ws_event(
                            json!({
                                "type": "workspace-changed",
                                "path": p,
                                "source": "External Disk"
                            })
                            .to_string(),
                        );
                    }
                }
            }
        }
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_exact_git_blob_sha1() {
        // Known git hash for "hello\n": `printf "hello\n" | git hash-object --stdin`
        assert_eq!(
            git_blob_sha1(b"hello\n"),
            "ce013625030ba8dba906f756967f9e9ca394464a"
        );
    }

    #[test]
    fn deduplicates_snapshots_and_protects_named_milestones() {
        let ts = Utc::now().timestamp_nanos_opt().unwrap_or(0);
        let root = std::env::temp_dir().join(format!("cadence_snap_test_{}", ts));
        fs::create_dir_all(&root).unwrap();
        let root_str = root.to_string_lossy().to_string();

        let s1 = create_local_snapshot(
            root_str.clone(),
            "Essays/A.md".into(),
            "Auto-snapshot".into(),
            "Same text".into(),
        )
        .unwrap();
        let s2 = create_local_snapshot(
            root_str.clone(),
            "Essays/A.md".into(),
            "Auto-snapshot".into(),
            "Same text".into(),
        )
        .unwrap();
        assert_eq!(s1.id, s2.id);

        let milestone = create_local_snapshot(
            root_str.clone(),
            "Essays/A.md".into(),
            "Draft 1 Lock".into(),
            "Same text".into(),
        )
        .unwrap();
        assert!(milestone.pinned);
        assert_eq!(milestone.label, "Draft 1 Lock");

        let deleted = delete_local_snapshot(
            root_str.clone(),
            "Essays/A.md".into(),
            milestone.id,
        )
        .unwrap();
        assert!(deleted);

        let _ = fs::remove_dir_all(root);
    }
}

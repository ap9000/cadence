use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::{DateTime, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use walkdir::WalkDir;

const MAX_ASSET_BYTES: usize = 25 * 1024 * 1024; // 25 MB safety limit

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntry {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub updated_at: String,
    pub size: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub root: String,
    pub entries: Vec<WorkspaceEntry>,
    pub sidecar_meta: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TrashedEntry {
    pub id: String,
    pub original_path: String,
    pub name: String,
    pub is_dir: bool,
    pub deleted_at: String,
    pub size: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceAssetResult {
    pub rel_path: String,
    pub mime_type: String,
    pub size: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReadAssetResult {
    pub rel_path: String,
    pub mime_type: String,
    pub data_base64: String,
    pub data_url: String,
    pub size: u64,
}

/// Computes the deterministic snapshot directory slug for a workspace document path.
/// Shared by `workspace.rs` (for rename migration) and `backup.rs` (for snapshot storage).
pub fn safe_doc_slug(doc_path: &str) -> String {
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

/// Canonicalizes a path or, if it does not yet exist, canonicalizes its deepest
/// existing ancestor and appends the remaining relative segments.
fn canonicalize_root(root: &Path) -> Result<PathBuf, String> {
    if root.exists() {
        return fs::canonicalize(root)
            .map_err(|e| format!("Failed to canonicalize workspace root: {}", e));
    }
    let mut cur = root.to_path_buf();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while !cur.exists() {
        if let Some(name) = cur.file_name() {
            tail.push(name.to_os_string());
        } else {
            break;
        }
        if !cur.pop() {
            break;
        }
    }
    let mut base = if cur.exists() {
        fs::canonicalize(&cur)
            .map_err(|e| format!("Failed to canonicalize workspace ancestor: {}", e))?
    } else {
        cur
    };
    for seg in tail.into_iter().rev() {
        base.push(seg);
    }
    Ok(base)
}

/// Validates that `rel_path` stays strictly inside `root` without path traversal
/// or symlink escapes. Canonicalizes `root` and verifies every existing ancestor
/// (and target symlink, including dangling symlinks) stays inside `canon_root`.
pub fn resolve_safe_path(root: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let cleaned = rel_path.trim().replace('\\', "/");
    if cleaned.is_empty() {
        return Err("Relative path must not be empty.".into());
    }
    if cleaned.starts_with('/') {
        return Err(format!("Absolute path not allowed: {}", rel_path));
    }

    let rel = Path::new(&cleaned);
    let mut normal_segments: Vec<&std::ffi::OsStr> = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => normal_segments.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Invalid relative path: {}", rel_path));
            }
        }
    }

    if normal_segments.is_empty() {
        return Err(format!("Invalid relative path: {}", rel_path));
    }

    let canon_root = canonicalize_root(root)?;
    let mut current = canon_root.clone();

    for seg in &normal_segments {
        current.push(seg);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    // Reject dangling symlinks or symlinks that resolve outside workspace root
                    let resolved = fs::canonicalize(&current).map_err(|_| {
                        format!("Broken or unsafe symlink rejected: {}", rel_path)
                    })?;
                    if !resolved.starts_with(&canon_root) {
                        return Err(format!(
                            "Symlink escapes workspace root: {}",
                            rel_path
                        ));
                    }
                    current = resolved;
                } else if meta.is_dir() {
                    let resolved = fs::canonicalize(&current).map_err(|e| {
                        format!("Failed to validate directory '{}': {}", rel_path, e)
                    })?;
                    if !resolved.starts_with(&canon_root) {
                        return Err(format!(
                            "Path escapes workspace root: {}",
                            rel_path
                        ));
                    }
                    current = resolved;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Remaining segments do not exist yet; current prefix is already verified inside canon_root
                continue;
            }
            Err(e) => {
                return Err(format!("Failed to inspect path '{}': {}", rel_path, e));
            }
        }
    }

    if !current.starts_with(&canon_root) {
        return Err(format!("Resolved path escapes workspace root: {}", rel_path));
    }

    Ok(current)
}

/// Atomically writes `bytes` to `target` using a temp file in the same directory,
/// `sync_all()`, and `fs::rename()`.
pub fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Target path has no parent directory: {}", target.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create parent directory: {}", e))?;

    let mut rand_bytes = [0u8; 6];
    rand::thread_rng().fill_bytes(&mut rand_bytes);
    let suffix: String = rand_bytes.iter().map(|b| format!("{:02x}", b)).collect();
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp_path = parent.join(format!(
        ".{}.cadence_tmp_{}_{}",
        file_name,
        std::process::id(),
        suffix
    ));

    let write_res = (|| -> Result<(), String> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|e| format!("Failed to create temp file: {}", e))?;
        file.write_all(bytes)
            .map_err(|e| format!("Failed to write temp file: {}", e))?;
        file.sync_all()
            .map_err(|e| format!("Failed to sync temp file: {}", e))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    // On Windows fs::rename does not overwrite existing files atomically if destination exists,
    // while on Unix rename(2) atomically replaces destination.
    #[cfg(windows)]
    {
        if target.exists() {
            let _ = fs::remove_file(target);
        }
    }

    if let Err(e) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to finalize atomic write: {}", e));
    }

    Ok(())
}

pub fn is_supported_doc(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_lowercase();
    name.ends_with(".md")
        || name.ends_with(".mdx")
        || name.ends_with(".markdown")
        || name.ends_with(".fountain")
        || name.ends_with(".av.md")
        || name.ends_with(".txt")
}

fn should_skip_dir(name: &str) -> bool {
    name.starts_with('.')
        || name == "node_modules"
        || name == "target"
        || name == "dist"
}

fn dir_size(path: &Path) -> u64 {
    if path.is_file() {
        return fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    }
    WalkDir::new(path)
        .into_iter()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

fn move_entry_fs(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create destination folder: {}", e))?;
    }
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    // Cross-device fallback: copy then remove
    if src.is_dir() {
        for entry in WalkDir::new(src).into_iter().flatten() {
            let rel = entry
                .path()
                .strip_prefix(src)
                .map_err(|e| format!("Failed to compute relative copy path: {}", e))?;
            let target = dst.join(rel);
            if entry.file_type().is_dir() {
                fs::create_dir_all(&target)
                    .map_err(|e| format!("Failed to copy directory: {}", e))?;
            } else {
                if let Some(p) = target.parent() {
                    fs::create_dir_all(p)
                        .map_err(|e| format!("Failed to create copy parent: {}", e))?;
                }
                fs::copy(entry.path(), &target)
                    .map_err(|e| format!("Failed to copy file: {}", e))?;
            }
        }
        fs::remove_dir_all(src).map_err(|e| format!("Failed to clean up moved folder: {}", e))?;
    } else {
        fs::copy(src, dst).map_err(|e| format!("Failed to copy file: {}", e))?;
        fs::remove_file(src).map_err(|e| format!("Failed to clean up moved file: {}", e))?;
    }
    Ok(())
}

fn migrate_doc_snapshots(root_path: &Path, old_rel: &str, new_rel: &str) {
    let old_slug = safe_doc_slug(old_rel);
    let new_slug = safe_doc_slug(new_rel);
    if old_slug == new_slug {
        return;
    }
    let snaps_root = root_path.join(".cadence").join("snapshots");
    let old_dir = snaps_root.join(&old_slug);
    if !old_dir.is_dir() {
        return;
    }
    let new_dir = snaps_root.join(&new_slug);
    let _ = fs::create_dir_all(&new_dir);

    if let Ok(entries) = fs::read_dir(&old_dir) {
        for entry in entries.flatten() {
            let src_file = entry.path();
            if src_file.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Some(fname) = src_file.file_name() else {
                continue;
            };
            let dst_file = new_dir.join(fname);
            if let Ok(raw) = fs::read_to_string(&src_file) {
                if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("docPath".into(), Value::String(new_rel.to_string()));
                    }
                    if let Ok(updated) = serde_json::to_string_pretty(&val) {
                        if atomic_write_bytes(&dst_file, updated.as_bytes()).is_ok() {
                            let _ = fs::remove_file(&src_file);
                            continue;
                        }
                    }
                }
            }
            let _ = move_entry_fs(&src_file, &dst_file);
        }
    }
    let _ = fs::remove_dir(&old_dir);
}

fn migrate_sidecar_meta_paths(root_path: &Path, old_rel: &str, new_rel: &str, is_dir: bool) {
    let meta_path = root_path.join(".cadence").join("meta.json");
    let Ok(raw) = fs::read_to_string(&meta_path) else {
        return;
    };
    let Ok(mut val) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let Some(docs_obj) = val.get_mut("docs").and_then(|d| d.as_object_mut()) else {
        return;
    };

    let mut changed = false;
    if is_dir {
        let prefix = format!("{}/", old_rel.trim_matches('/'));
        let new_prefix = format!("{}/", new_rel.trim_matches('/'));
        let matching_keys: Vec<String> = docs_obj
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        for key in matching_keys {
            if let Some(entry) = docs_obj.remove(&key) {
                let suffix = &key[prefix.len()..];
                docs_obj.insert(format!("{}{}", new_prefix, suffix), entry);
                changed = true;
            }
        }
    } else if let Some(entry) = docs_obj.remove(old_rel) {
        docs_obj.insert(new_rel.to_string(), entry);
        changed = true;
    }

    if changed {
        if let Ok(updated) = serde_json::to_string_pretty(&val) {
            let _ = atomic_write_bytes(&meta_path, updated.as_bytes());
        }
    }
}

#[tauri::command]
pub fn list_workspace_files(root: String) -> Result<WorkspaceSnapshot, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.exists() {
        fs::create_dir_all(&root_path)
            .map_err(|e| format!("Failed to create workspace directory: {}", e))?;
    }
    let canon_root = canonicalize_root(&root_path)?;

    let mut entries = Vec::new();
    let walker = WalkDir::new(&canon_root).into_iter().filter_entry(|entry| {
        if entry.depth() == 0 {
            return true;
        }
        let name = entry.file_name().to_str().unwrap_or("");
        if entry.file_type().is_symlink() {
            // Skip symlinks pointing outside workspace root
            if let Ok(resolved) = fs::canonicalize(entry.path()) {
                if !resolved.starts_with(&canon_root) {
                    return false;
                }
            } else {
                return false;
            }
        }
        if entry.file_type().is_dir() {
            !should_skip_dir(name)
        } else {
            !name.starts_with('.')
        }
    });

    for entry in walker.flatten() {
        if entry.depth() == 0 {
            continue;
        }
        let path = entry.path();
        let is_dir = entry.file_type().is_dir();
        if !is_dir && !is_supported_doc(path) {
            continue;
        }
        let rel = match path.strip_prefix(&canon_root) {
            Ok(p) => p.to_string_lossy().replace('\\', "/"),
            Err(_) => continue,
        };
        let meta = entry.metadata().ok();
        let updated_at = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .map(|t| {
                let dt: DateTime<Utc> = t.into();
                dt.to_rfc3339()
            })
            .unwrap_or_else(|| Utc::now().to_rfc3339());
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let name = entry.file_name().to_string_lossy().to_string();

        entries.push(WorkspaceEntry {
            path: rel,
            name,
            is_dir,
            updated_at,
            size,
        });
    }

    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.path.to_lowercase().cmp(&b.path.to_lowercase()),
    });

    let cadence_dir = root_path.join(".cadence");
    let sidecar_path = cadence_dir.join("meta.json");
    let sidecar_meta = match fs::read_to_string(&sidecar_path) {
        Ok(raw) => {
            if serde_json::from_str::<Value>(&raw).is_ok() {
                Some(raw)
            } else {
                // Preserve corrupt sidecar metadata instead of letting defaults overwrite it silently
                let ts = Utc::now().timestamp();
                let backup_path = cadence_dir.join(format!("meta.json.corrupt.{}", ts));
                let _ = atomic_write_bytes(&backup_path, raw.as_bytes());
                None
            }
        }
        Err(_) => None,
    };

    Ok(WorkspaceSnapshot {
        root,
        entries,
        sidecar_meta,
    })
}

#[tauri::command]
pub fn read_document(root: String, rel_path: String) -> Result<String, String> {
    let target = resolve_safe_path(Path::new(&root), &rel_path)?;
    fs::read_to_string(&target).map_err(|e| format!("Failed to read {}: {}", rel_path, e))
}

#[tauri::command]
pub fn write_document(root: String, rel_path: String, content: String) -> Result<(), String> {
    let target = resolve_safe_path(Path::new(&root), &rel_path)?;
    atomic_write_bytes(&target, content.as_bytes())
        .map_err(|e| format!("Failed to save {}: {}", rel_path, e))
}

#[tauri::command]
pub fn create_folder(root: String, rel_path: String) -> Result<(), String> {
    let target = resolve_safe_path(Path::new(&root), &rel_path)?;
    fs::create_dir_all(&target).map_err(|e| format!("Failed to create folder {}: {}", rel_path, e))
}

#[tauri::command]
pub fn rename_entry(root: String, old_rel: String, new_rel: String) -> Result<(), String> {
    let root_path = Path::new(&root);
    let clean_old = old_rel.trim().replace('\\', "/").trim_matches('/').to_string();
    let clean_new = new_rel.trim().replace('\\', "/").trim_matches('/').to_string();

    if clean_old.is_empty() || clean_new.is_empty() {
        return Err("Source and destination paths must not be empty.".into());
    }
    if clean_old == clean_new {
        return Ok(());
    }

    let src = resolve_safe_path(root_path, &clean_old)?;
    if !src.exists() {
        return Err(format!("Source entry does not exist: {}", old_rel));
    }
    let dst = resolve_safe_path(root_path, &clean_new)?;
    let is_dir = src.is_dir();

    // Prevent moving a folder inside itself
    if is_dir && clean_new.starts_with(&format!("{}/", clean_old)) {
        return Err("Cannot move a folder inside itself.".into());
    }

    // Prevent accidental overwrite of a different existing file/folder (allow case-only renames)
    if dst.exists() && !clean_old.eq_ignore_ascii_case(&clean_new) {
        return Err(format!("Destination already exists: {}", new_rel));
    }

    // Collect child doc paths prior to directory move so we can migrate their snapshots
    let child_docs: Vec<String> = if is_dir {
        WalkDir::new(&src)
            .into_iter()
            .flatten()
            .filter(|e| e.file_type().is_file() && is_supported_doc(e.path()))
            .filter_map(|e| e.path().strip_prefix(&src).ok().map(|p| p.to_string_lossy().replace('\\', "/")))
            .collect()
    } else {
        Vec::new()
    };

    move_entry_fs(&src, &dst)
        .map_err(|e| format!("Failed to rename {} to {}: {}", old_rel, new_rel, e))?;

    // Migrate snapshots & sidecar metadata
    if is_dir {
        for sub in child_docs {
            let old_doc = format!("{}/{}", clean_old, sub);
            let new_doc = format!("{}/{}", clean_new, sub);
            migrate_doc_snapshots(root_path, &old_doc, &new_doc);
        }
    } else {
        migrate_doc_snapshots(root_path, &clean_old, &clean_new);
    }
    migrate_sidecar_meta_paths(root_path, &clean_old, &clean_new, is_dir);

    Ok(())
}

/// Safely moves a file or folder into `.cadence/trash/<ts>_<name>` with a JSON manifest
/// so it can be listed and restored cross-platform and over Remote Companion mode.
#[tauri::command]
pub fn delete_entry(root: String, rel_path: String) -> Result<TrashedEntry, String> {
    let root_path = Path::new(&root);
    let clean_rel = rel_path.trim().replace('\\', "/").trim_matches('/').to_string();
    let target = resolve_safe_path(root_path, &clean_rel)?;

    if !target.exists() {
        return Err(format!("Entry does not exist: {}", rel_path));
    }

    let is_dir = target.is_dir();
    let size = dir_size(&target);
    let orig_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("untitled")
        .to_string();

    let safe_name: String = orig_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect();

    let now = Utc::now();
    let trash_id = format!("{}_{}", now.timestamp_millis(), safe_name.trim());
    let trash_dir = root_path.join(".cadence").join("trash");
    fs::create_dir_all(&trash_dir)
        .map_err(|e| format!("Failed to create .cadence/trash directory: {}", e))?;

    let trash_target = trash_dir.join(&trash_id);
    move_entry_fs(&target, &trash_target)
        .map_err(|e| format!("Failed to move {} to trash: {}", rel_path, e))?;

    let entry = TrashedEntry {
        id: trash_id.clone(),
        original_path: clean_rel,
        name: orig_name,
        is_dir,
        deleted_at: now.to_rfc3339(),
        size,
    };

    let manifest_path = trash_dir.join(format!("{}.cadence-trash.json", trash_id));
    if let Ok(json_str) = serde_json::to_string_pretty(&entry) {
        let _ = atomic_write_bytes(&manifest_path, json_str.as_bytes());
    }

    Ok(entry)
}

#[tauri::command]
pub fn list_trash(root: String) -> Result<Vec<TrashedEntry>, String> {
    let trash_dir = Path::new(&root).join(".cadence").join("trash");
    if !trash_dir.is_dir() {
        return Ok(Vec::new());
    }

    let mut entries = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();

    if let Ok(read_dir) = fs::read_dir(&trash_dir) {
        for item in read_dir.flatten() {
            let path = item.path();
            let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if fname.ends_with(".cadence-trash.json") {
                if let Ok(raw) = fs::read_to_string(&path) {
                    if let Ok(entry) = serde_json::from_str::<TrashedEntry>(&raw) {
                        if trash_dir.join(&entry.id).exists() {
                            seen_ids.insert(entry.id.clone());
                            entries.push(entry);
                        }
                    }
                }
            }
        }
    }

    // Also include any bare trashed items without a manifest file
    if let Ok(read_dir) = fs::read_dir(&trash_dir) {
        for item in read_dir.flatten() {
            let path = item.path();
            let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if fname.ends_with(".cadence-trash.json") || fname.starts_with('.') {
                continue;
            }
            if seen_ids.contains(fname) {
                continue;
            }
            let meta = item.metadata().ok();
            let deleted_at = meta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .map(|t| {
                    let dt: DateTime<Utc> = t.into();
                    dt.to_rfc3339()
                })
                .unwrap_or_else(|| Utc::now().to_rfc3339());
            let orig_name = fname
                .split_once('_')
                .map(|(_, rest)| rest.to_string())
                .unwrap_or_else(|| fname.to_string());
            entries.push(TrashedEntry {
                id: fname.to_string(),
                original_path: orig_name.clone(),
                name: orig_name,
                is_dir: path.is_dir(),
                deleted_at,
                size: dir_size(&path),
            });
        }
    }

    entries.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    Ok(entries)
}

#[tauri::command]
pub fn restore_trashed_entry(
    root: String,
    trash_id: String,
    target_rel_path: Option<String>,
) -> Result<String, String> {
    let clean_id = trash_id.trim();
    if clean_id.is_empty()
        || clean_id.contains('/')
        || clean_id.contains('\\')
        || clean_id.contains("..")
    {
        return Err("Invalid trash entry id.".into());
    }

    let root_path = Path::new(&root);
    let trash_dir = root_path.join(".cadence").join("trash");
    let trashed_path = trash_dir.join(clean_id);
    if !trashed_path.exists() {
        return Err(format!("Trash item '{}' was not found.", clean_id));
    }

    let manifest_path = trash_dir.join(format!("{}.cadence-trash.json", clean_id));
    let manifest_orig = fs::read_to_string(&manifest_path)
        .ok()
        .and_then(|s| serde_json::from_str::<TrashedEntry>(&s).ok())
        .map(|e| e.original_path);

    let desired_rel = target_rel_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or(manifest_orig)
        .unwrap_or_else(|| {
            clean_id
                .split_once('_')
                .map(|(_, rest)| rest.to_string())
                .unwrap_or_else(|| clean_id.to_string())
        });

    let mut final_rel = desired_rel.replace('\\', "/").trim_matches('/').to_string();
    let mut dest = resolve_safe_path(root_path, &final_rel)?;

    // Avoid overwriting an existing file/folder if one was recreated at the same path
    if dest.exists() {
        let ts = Utc::now().format("%Y%m%d-%H%M%S");
        if trashed_path.is_dir() {
            final_rel = format!("{} (restored {})", final_rel, ts);
        } else if let Some(dot_idx) = final_rel.rfind('.') {
            let (stem, ext) = final_rel.split_at(dot_idx);
            final_rel = format!("{} (restored {}){}", stem, ts, ext);
        } else {
            final_rel = format!("{} (restored {})", final_rel, ts);
        }
        dest = resolve_safe_path(root_path, &final_rel)?;
    }

    move_entry_fs(&trashed_path, &dest)
        .map_err(|e| format!("Failed to restore '{}': {}", clean_id, e))?;
    let _ = fs::remove_file(&manifest_path);

    Ok(final_rel)
}

fn normalize_asset_rel_path(rel_path: &str) -> Result<String, String> {
    let cleaned = rel_path.trim().replace('\\', "/").trim_start_matches('/').to_string();
    if cleaned.is_empty() {
        return Err("Asset path must not be empty.".into());
    }
    let prefixed = if cleaned.starts_with("assets/") {
        cleaned
    } else {
        format!("assets/{}", cleaned)
    };
    // Ensure path stays strictly inside assets/
    let rel = Path::new(&prefixed);
    let mut comps = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => comps.push(seg.to_string_lossy().into_owned()),
            Component::CurDir => {}
            _ => return Err(format!("Invalid asset path: {}", rel_path)),
        }
    }
    if comps.len() < 2 || comps[0] != "assets" {
        return Err(format!("Asset path must be inside assets/: {}", rel_path));
    }
    Ok(comps.join("/"))
}

fn strip_data_url_prefix(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.starts_with("data:") {
        if let Some((_, b64)) = trimmed.split_once(",") {
            return b64.trim();
        }
    }
    trimmed
}

#[tauri::command]
pub fn save_workspace_asset(
    root: String,
    rel_path: String,
    data_base64: String,
) -> Result<WorkspaceAssetResult, String> {
    let normalized = normalize_asset_rel_path(&rel_path)?;
    let target = resolve_safe_path(Path::new(&root), &normalized)?;

    let b64_clean = strip_data_url_prefix(&data_base64);
    let bytes = STANDARD
        .decode(b64_clean)
        .map_err(|e| format!("Invalid base64 asset data: {}", e))?;

    if bytes.len() > MAX_ASSET_BYTES {
        return Err(format!(
            "Asset exceeds maximum size of {} MB.",
            MAX_ASSET_BYTES / (1024 * 1024)
        ));
    }

    atomic_write_bytes(&target, &bytes)
        .map_err(|e| format!("Failed to save asset '{}': {}", normalized, e))?;

    let mime_type = mime_guess::from_path(&target)
        .first_or_octet_stream()
        .as_ref()
        .to_string();

    Ok(WorkspaceAssetResult {
        rel_path: normalized,
        mime_type,
        size: bytes.len() as u64,
    })
}

#[tauri::command]
pub fn read_workspace_asset(root: String, rel_path: String) -> Result<ReadAssetResult, String> {
    let cleaned = rel_path.trim().replace('\\', "/").trim_start_matches('/').to_string();
    let target = resolve_safe_path(Path::new(&root), &cleaned)?;
    if !target.is_file() {
        return Err(format!("Asset not found: {}", rel_path));
    }

    let bytes = fs::read(&target).map_err(|e| format!("Failed to read asset '{}': {}", rel_path, e))?;
    if bytes.len() > MAX_ASSET_BYTES {
        return Err("Asset exceeds maximum readable size (25 MB).".into());
    }

    let mime_type = mime_guess::from_path(&target)
        .first_or_octet_stream()
        .as_ref()
        .to_string();
    let data_base64 = STANDARD.encode(&bytes);
    let data_url = format!("data:{};base64,{}", mime_type, data_base64);

    Ok(ReadAssetResult {
        rel_path: cleaned,
        mime_type,
        data_base64,
        data_url,
        size: bytes.len() as u64,
    })
}

#[tauri::command]
pub fn write_sidecar_meta(root: String, json_content: String) -> Result<(), String> {
    // Reject invalid JSON so we never corrupt .cadence/meta.json
    serde_json::from_str::<Value>(&json_content)
        .map_err(|e| format!("Refusing to write invalid sidecar metadata JSON: {}", e))?;
    let target = Path::new(&root).join(".cadence").join("meta.json");
    atomic_write_bytes(&target, json_content.as_bytes())
        .map_err(|e| format!("Failed to write sidecar metadata: {}", e))
}

#[tauri::command]
pub fn get_default_workspace_path() -> Result<String, String> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map_err(|_| "Could not determine user home directory".to_string())?;
    let path = PathBuf::from(home).join("Documents").join("Cadence");
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn reveal_in_file_manager(root: String, rel_path: Option<String>) -> Result<(), String> {
    let root_path = Path::new(&root);
    let target = match rel_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(rel) => resolve_safe_path(root_path, rel)?,
        None => root_path.to_path_buf(),
    };
    if !target.exists() {
        return Err(format!("Path does not exist: {}", target.display()));
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if target.is_file() {
            cmd.arg("-R").arg(&target);
        } else {
            cmd.arg(&target);
        }
        cmd.spawn()
            .map_err(|e| format!("Failed to open Finder: {}", e))?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("explorer");
        if target.is_file() {
            cmd.arg(format!("/select,{}", target.display()));
        } else {
            cmd.arg(&target);
        }
        cmd.spawn()
            .map_err(|e| format!("Failed to open Explorer: {}", e))?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if target.is_dir() {
            target.as_path()
        } else {
            target.parent().unwrap_or(root_path)
        };
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("Failed to open file manager: {}", e))?;
        return Ok(());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(prefix: &str) -> PathBuf {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{}_{}", prefix, ts));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn resolve_safe_path_blocks_traversal_and_symlink_escape() {
        let root = make_temp_dir("cadence_ws_safe");
        let outside = make_temp_dir("cadence_ws_outside");
        fs::write(outside.join("secret.txt"), "top secret").unwrap();

        assert!(resolve_safe_path(&root, "../etc/passwd").is_err());
        assert!(resolve_safe_path(&root, "/etc/passwd").is_err());
        assert!(resolve_safe_path(&root, "Essays/New.md").is_ok());

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(&outside, root.join("escape_link")).unwrap();
            assert!(resolve_safe_path(&root, "escape_link/secret.txt").is_err());
            assert!(resolve_safe_path(&root, "escape_link").is_err());

            fs::create_dir_all(root.join("Notes")).unwrap();
            symlink(root.join("Notes"), root.join("NotesAlias")).unwrap();
            assert!(resolve_safe_path(&root, "NotesAlias/file.md").is_ok());
        }

        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(outside);
    }

    #[test]
    fn trash_and_restore_roundtrip() {
        let root = make_temp_dir("cadence_ws_trash");
        let root_str = root.to_string_lossy().to_string();

        write_document(root_str.clone(), "Essays/Draft.md".into(), "# Draft\nHello".into()).unwrap();
        let trashed = delete_entry(root_str.clone(), "Essays/Draft.md".into()).unwrap();
        assert!(!root.join("Essays/Draft.md").exists());

        let items = list_trash(root_str.clone()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, trashed.id);

        let restored_path = restore_trashed_entry(root_str.clone(), trashed.id, None).unwrap();
        assert_eq!(restored_path, "Essays/Draft.md");
        assert_eq!(
            read_document(root_str.clone(), "Essays/Draft.md".into()).unwrap(),
            "# Draft\nHello"
        );

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn corrupt_meta_creates_backup_on_read() {
        let root = make_temp_dir("cadence_ws_corrupt_meta");
        fs::create_dir_all(root.join(".cadence")).unwrap();
        fs::write(root.join(".cadence/meta.json"), "{ invalid json").unwrap();

        let snap = list_workspace_files(root.to_string_lossy().to_string()).unwrap();
        assert!(snap.sidecar_meta.is_none());

        let has_corrupt_backup = fs::read_dir(root.join(".cadence"))
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with("meta.json.corrupt."));
        assert!(has_corrupt_backup);

        let _ = fs::remove_dir_all(root);
    }
}

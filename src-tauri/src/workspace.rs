use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Component, Path, PathBuf};
use walkdir::WalkDir;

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

/// Validates that `rel_path` stays strictly inside `root` without path traversal.
pub fn resolve_safe_path(root: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let cleaned = rel_path.trim().trim_start_matches('/');
    let rel = Path::new(cleaned);
    for comp in rel.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Invalid relative path: {}", rel_path));
            }
            _ => {}
        }
    }
    Ok(root.join(rel))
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
    name.starts_with('.')
        || name == "node_modules"
        || name == "target"
        || name == "dist"
}

#[tauri::command]
pub fn list_workspace_files(root: String) -> Result<WorkspaceSnapshot, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.exists() {
        fs::create_dir_all(&root_path)
            .map_err(|e| format!("Failed to create workspace directory: {}", e))?;
    }

    let mut entries = Vec::new();
    let walker = WalkDir::new(&root_path).into_iter().filter_entry(|entry| {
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
        if entry.depth() == 0 {
            continue;
        }
        let path = entry.path();
        let is_dir = entry.file_type().is_dir();
        if !is_dir && !is_supported_doc(path) {
            continue;
        }
        let rel = match path.strip_prefix(&root_path) {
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

    let sidecar_path = root_path.join(".cadence").join("meta.json");
    let sidecar_meta = fs::read_to_string(sidecar_path).ok();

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
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent folder: {}", e))?;
    }
    fs::write(&target, content).map_err(|e| format!("Failed to save {}: {}", rel_path, e))
}

#[tauri::command]
pub fn create_folder(root: String, rel_path: String) -> Result<(), String> {
    let target = resolve_safe_path(Path::new(&root), &rel_path)?;
    fs::create_dir_all(&target).map_err(|e| format!("Failed to create folder {}: {}", rel_path, e))
}

#[tauri::command]
pub fn rename_entry(root: String, old_rel: String, new_rel: String) -> Result<(), String> {
    let root_path = Path::new(&root);
    let src = resolve_safe_path(root_path, &old_rel)?;
    let dst = resolve_safe_path(root_path, &new_rel)?;
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to prepare target directory: {}", e))?;
    }
    fs::rename(&src, &dst).map_err(|e| format!("Failed to rename {} to {}: {}", old_rel, new_rel, e))
}

#[tauri::command]
pub fn delete_entry(root: String, rel_path: String) -> Result<(), String> {
    let target = resolve_safe_path(Path::new(&root), &rel_path)?;
    if target.is_dir() {
        fs::remove_dir_all(&target)
            .map_err(|e| format!("Failed to delete folder {}: {}", rel_path, e))
    } else {
        fs::remove_file(&target).map_err(|e| format!("Failed to delete file {}: {}", rel_path, e))
    }
}

#[tauri::command]
pub fn write_sidecar_meta(root: String, json_content: String) -> Result<(), String> {
    let dir = Path::new(&root).join(".cadence");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create .cadence dir: {}", e))?;
    fs::write(dir.join("meta.json"), json_content)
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

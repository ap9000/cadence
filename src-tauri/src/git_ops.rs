use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

use crate::local_tools::{augmented_path_env, resolve_binary};
use crate::workspace::resolve_safe_path;

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitRepoStatus {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub dirty_count: usize,
    pub ahead: u32,
    pub behind: u32,
    pub changed_files: Vec<String>,
    pub git_available: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitResult {
    pub ok: bool,
    pub sha: String,
    pub summary: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitEntry {
    pub sha: String,
    pub short_sha: String,
    pub message: String,
    pub author: String,
    pub date: String,
}

async fn run_git(git_bin: &Path, root: &Path, args: &[&str]) -> Result<(bool, String, String), String> {
    let mut cmd = Command::new(git_bin);
    cmd.arg("-C")
        .arg(root)
        .args(args)
        .env("PATH", augmented_path_env())
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null());

    let out = tokio::time::timeout(Duration::from_secs(15), cmd.output())
        .await
        .map_err(|_| "Git command timed out.".to_string())?
        .map_err(|e| format!("Failed to invoke git: {}", e))?;

    Ok((
        out.status.success(),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    ))
}

fn parse_porcelain_branch_header(header: &str) -> (Option<String>, u32, u32) {
    // Examples:
    // "## main...origin/main [ahead 2, behind 1]"
    // "## No commits yet on main"
    // "## HEAD (no branch)"
    let rest = header.trim_start_matches("##").trim();
    if let Some(after) = rest.strip_prefix("No commits yet on ") {
        return (Some(after.trim().to_string()), 0, 0);
    }

    let mut ahead: u32 = 0;
    let mut behind: u32 = 0;
    let branch_part = if let Some((before_bracket, inside)) = rest.split_once(" [") {
        let bracket = inside.trim_end_matches(']');
        for token in bracket.split(',') {
            let t = token.trim();
            if let Some(n) = t.strip_prefix("ahead ") {
                ahead = n.trim().parse().unwrap_or(0);
            } else if let Some(n) = t.strip_prefix("behind ") {
                behind = n.trim().parse().unwrap_or(0);
            }
        }
        before_bracket
    } else {
        rest
    };

    let branch = branch_part
        .split("...")
        .next()
        .unwrap_or(branch_part)
        .trim();
    let branch_opt = if branch.is_empty() || branch.starts_with("HEAD") {
        Some("HEAD".to_string())
    } else {
        Some(branch.to_string())
    };
    (branch_opt, ahead, behind)
}

#[tauri::command]
pub async fn git_workspace_status(root: String) -> Result<GitRepoStatus, String> {
    let root_path = Path::new(&root);
    let Some(git_bin) = resolve_binary("git", None).await else {
        return Ok(GitRepoStatus {
            is_repo: false,
            branch: None,
            dirty_count: 0,
            ahead: 0,
            behind: 0,
            changed_files: vec![],
            git_available: false,
        });
    };

    if !root_path.exists() {
        return Ok(GitRepoStatus {
            is_repo: false,
            branch: None,
            dirty_count: 0,
            ahead: 0,
            behind: 0,
            changed_files: vec![],
            git_available: true,
        });
    }

    // Check if root is inside a git repository
    let (ok, stdout, _) = run_git(&git_bin, root_path, &["rev-parse", "--is-inside-work-tree"]).await?;
    if !ok || stdout.trim() != "true" {
        return Ok(GitRepoStatus {
            is_repo: false,
            branch: None,
            dirty_count: 0,
            ahead: 0,
            behind: 0,
            changed_files: vec![],
            git_available: true,
        });
    }

    let (status_ok, status_out, _) =
        run_git(&git_bin, root_path, &["status", "--porcelain=v1", "-b"]).await?;
    if !status_ok {
        return Ok(GitRepoStatus {
            is_repo: true,
            branch: None,
            dirty_count: 0,
            ahead: 0,
            behind: 0,
            changed_files: vec![],
            git_available: true,
        });
    }

    let mut branch: Option<String> = None;
    let mut ahead: u32 = 0;
    let mut behind: u32 = 0;
    let mut changed_files: Vec<String> = Vec::new();

    for (idx, line) in status_out.lines().enumerate() {
        if idx == 0 && line.starts_with("##") {
            let (b, a, bh) = parse_porcelain_branch_header(line);
            branch = b;
            ahead = a;
            behind = bh;
            continue;
        }
        if line.len() >= 4 {
            let file_part = line[3..].trim();
            // Handle rename lines like "old.md -> new.md"
            let clean = file_part
                .split(" -> ")
                .last()
                .unwrap_or(file_part)
                .trim_matches('"')
                .to_string();
            if !clean.is_empty() {
                changed_files.push(clean);
            }
        }
    }

    let dirty_count = changed_files.len();
    Ok(GitRepoStatus {
        is_repo: true,
        branch,
        dirty_count,
        ahead,
        behind,
        changed_files,
        git_available: true,
    })
}

#[tauri::command]
pub async fn git_commit_workspace(
    root: String,
    message: String,
    paths: Option<Vec<String>>,
) -> Result<GitCommitResult, String> {
    let root_path = Path::new(&root);
    let git_bin = resolve_binary("git", None)
        .await
        .ok_or_else(|| "Git is not installed on this machine.".to_string())?;

    let (is_repo, rev_out, _) =
        run_git(&git_bin, root_path, &["rev-parse", "--is-inside-work-tree"]).await?;
    if !is_repo || rev_out.trim() != "true" {
        return Err("This workspace folder is not a Git repository.".into());
    }

    let clean_msg = if message.trim().is_empty() {
        format!(
            "Cadence checkpoint ({})",
            chrono::Utc::now().format("%Y-%m-%d %H:%M UTC")
        )
    } else {
        message.trim().to_string()
    };

    // Stage selected paths (validated) or all workspace changes
    let selected_paths: Vec<String> = paths
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.trim().replace('\\', "/"))
        .filter(|p| !p.is_empty())
        .collect();

    if selected_paths.is_empty() {
        let (add_ok, _, add_err) = run_git(&git_bin, root_path, &["add", "-A"]).await?;
        if !add_ok {
            return Err(format!("Failed to stage changes: {}", add_err.trim()));
        }
    } else {
        for rel in &selected_paths {
            let _ = resolve_safe_path(root_path, rel)?;
        }
        let mut add_args: Vec<&str> = vec!["add", "--"];
        for rel in &selected_paths {
            add_args.push(rel.as_str());
        }
        let (add_ok, _, add_err) = run_git(&git_bin, root_path, &add_args).await?;
        if !add_ok {
            return Err(format!("Failed to stage selected paths: {}", add_err.trim()));
        }
    }

    let (commit_ok, commit_out, commit_err) =
        run_git(&git_bin, root_path, &["commit", "-m", &clean_msg]).await?;

    if !commit_ok {
        let combined = format!("{}\n{}", commit_out, commit_err);
        if combined.to_lowercase().contains("nothing to commit")
            || combined.to_lowercase().contains("nothing added to commit")
        {
            return Ok(GitCommitResult {
                ok: true,
                sha: String::new(),
                summary: "Working tree is clean — nothing to commit.".into(),
            });
        }
        return Err(format!("Git commit failed: {}", combined.trim()));
    }

    let (_, sha_out, _) = run_git(&git_bin, root_path, &["rev-parse", "--short", "HEAD"]).await?;
    let sha = sha_out.trim().to_string();

    Ok(GitCommitResult {
        ok: true,
        sha: sha.clone(),
        summary: format!("Committed {} — {}", sha, clean_msg),
    })
}

#[tauri::command]
pub async fn git_file_history(
    root: String,
    rel_path: String,
    limit: Option<usize>,
) -> Result<Vec<GitCommitEntry>, String> {
    let root_path = Path::new(&root);
    let _ = resolve_safe_path(root_path, &rel_path)?;

    let Some(git_bin) = resolve_binary("git", None).await else {
        return Ok(Vec::new());
    };

    let (is_repo, rev_out, _) =
        run_git(&git_bin, root_path, &["rev-parse", "--is-inside-work-tree"]).await?;
    if !is_repo || rev_out.trim() != "true" {
        return Ok(Vec::new());
    }

    let max_count = limit.unwrap_or(25).clamp(1, 200).to_string();
    let clean_rel = rel_path.trim().replace('\\', "/").trim_start_matches('/').to_string();
    let (ok, stdout, _) = run_git(
        &git_bin,
        root_path,
        &[
            "log",
            "-n",
            &max_count,
            "--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI",
            "--",
            &clean_rel,
        ],
    )
    .await?;

    if !ok {
        return Ok(Vec::new());
    }

    let mut entries = Vec::new();
    for line in stdout.lines() {
        let parts: Vec<&str> = line.split('\x1f').collect();
        if parts.len() >= 5 {
            entries.push(GitCommitEntry {
                sha: parts[0].to_string(),
                short_sha: parts[1].to_string(),
                message: parts[2].to_string(),
                author: parts[3].to_string(),
                date: parts[4].to_string(),
            });
        }
    }

    Ok(entries)
}

#[tauri::command]
pub async fn git_show_file(
    root: String,
    rel_path: String,
    commit_sha: String,
) -> Result<String, String> {
    let root_path = Path::new(&root);
    let _ = resolve_safe_path(root_path, &rel_path)?;
    let clean_sha = commit_sha.trim();
    if clean_sha.is_empty()
        || !clean_sha
            .chars()
            .all(|c| c.is_ascii_hexdigit() || c == '~' || c == '^')
    {
        return Err("Invalid git commit reference.".into());
    }

    let git_bin = resolve_binary("git", None)
        .await
        .ok_or_else(|| "Git is not installed on this machine.".to_string())?;
    let clean_rel = rel_path.trim().replace('\\', "/").trim_start_matches('/').to_string();
    let spec = format!("{}:{}", clean_sha, clean_rel);
    let (ok, stdout, stderr) = run_git(&git_bin, root_path, &["show", &spec]).await?;
    if !ok {
        return Err(format!("Failed to read file at {}: {}", clean_sha, stderr.trim()));
    }
    Ok(stdout)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitSyncResult {
    pub ok: bool,
    pub message: String,
}

#[tauri::command]
pub async fn git_pull_workspace(root: String) -> Result<GitSyncResult, String> {
    let root_path = Path::new(&root);
    let git_bin = resolve_binary("git", None)
        .await
        .ok_or_else(|| "Git is not installed on this machine.".to_string())?;
    let (ok, stdout, stderr) =
        run_git(&git_bin, root_path, &["pull", "--rebase", "--autostash"]).await?;
    if !ok {
        return Err(format!(
            "Git pull failed: {}",
            if !stderr.trim().is_empty() {
                stderr.trim()
            } else {
                stdout.trim()
            }
        ));
    }
    let summary = stdout.lines().next().unwrap_or("Up to date.").trim().to_string();
    Ok(GitSyncResult {
        ok: true,
        message: if summary.is_empty() { "Pulled latest changes.".into() } else { summary },
    })
}

#[tauri::command]
pub async fn git_push_workspace(root: String) -> Result<GitSyncResult, String> {
    let root_path = Path::new(&root);
    let git_bin = resolve_binary("git", None)
        .await
        .ok_or_else(|| "Git is not installed on this machine.".to_string())?;
    let (ok, stdout, stderr) = run_git(&git_bin, root_path, &["push"]).await?;
    if !ok {
        return Err(format!(
            "Git push failed: {}",
            if !stderr.trim().is_empty() {
                stderr.trim()
            } else {
                stdout.trim()
            }
        ));
    }
    let msg = stderr
        .lines()
        .chain(stdout.lines())
        .find(|l| !l.trim().is_empty())
        .unwrap_or("Pushed to remote.")
        .trim()
        .to_string();
    Ok(GitSyncResult { ok: true, message: msg })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_git_branch_headers() {
        assert_eq!(
            parse_porcelain_branch_header("## main...origin/main [ahead 3, behind 1]"),
            (Some("main".into()), 3, 1)
        );
        assert_eq!(
            parse_porcelain_branch_header("## No commits yet on main"),
            (Some("main".into()), 0, 0)
        );
        assert_eq!(
            parse_porcelain_branch_header("## feature/draft-2"),
            (Some("feature/draft-2".into()), 0, 0)
        );
    }
}

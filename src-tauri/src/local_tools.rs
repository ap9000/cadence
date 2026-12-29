use chrono::Utc;
use reqwest::Client;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

use crate::oauth::OPENROUTER_API_KEY_KEY;
use crate::secrets;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalToolStatus {
    pub id: String,
    pub kind: String, // "ai-cli" | "ai-server" | "integration-cli" | "export-cli"
    pub label: String,
    pub installed: bool,
    pub ready: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub account_label: Option<String>,
    pub models: Vec<String>,
    pub hint: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalToolsReport {
    pub tools: Vec<LocalToolStatus>,
    pub openrouter_connected: bool,
    pub openrouter_label: Option<String>,
    pub scanned_at: String,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// Collects candidate binary search directories, including common macOS/Linux/Windows
/// user install paths that GUI apps launched from Finder/Dock do not inherit in PATH.
pub fn candidate_bin_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<PathBuf> = HashSet::new();

    let mut push_dir = |p: PathBuf| {
        if !p.as_os_str().is_empty() && seen.insert(p.clone()) {
            dirs.push(p);
        }
    };

    if let Some(existing_path) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&existing_path) {
            push_dir(p);
        }
    }

    #[cfg(unix)]
    {
        for static_dir in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/local/sbin",
            "/opt/antigravity/bin",
            "/Applications/Tailscale.app/Contents/MacOS",
            "/usr/bin",
            "/bin",
        ] {
            push_dir(PathBuf::from(static_dir));
        }

        if let Some(home) = home_dir() {
            for rel in [
                ".local/bin",
                ".antigravity/bin",
                ".claude/local",
                ".npm-global/bin",
                ".bun/bin",
                ".cargo/bin",
                ".volta/bin",
                ".asdf/shims",
                ".mise/shims",
                "bin",
                "go/bin",
            ] {
                push_dir(home.join(rel));
            }

            // Include NVM Node versions (newest first) so globally installed CLIs & `node` resolve
            let nvm_root = home.join(".nvm/versions/node");
            if let Ok(entries) = std::fs::read_dir(&nvm_root) {
                let mut versions: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path().join("bin"))
                    .filter(|p| p.is_dir())
                    .collect();
                versions.sort();
                versions.reverse();
                for bin_dir in versions {
                    push_dir(bin_dir);
                }
            }

            // fnm default / multishell installations
            let fnm_root = home.join(".local/share/fnm/node-versions");
            if let Ok(entries) = std::fs::read_dir(&fnm_root) {
                let mut versions: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path().join("installation/bin"))
                    .filter(|p| p.is_dir())
                    .collect();
                versions.sort();
                versions.reverse();
                for bin_dir in versions {
                    push_dir(bin_dir);
                }
            }
        }
    }

    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
            push_dir(appdata.join("npm"));
        }
        if let Some(local_appdata) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            push_dir(local_appdata.join("Programs"));
            push_dir(local_appdata.join("Microsoft\\WinGet\\Links"));
        }
        if let Some(home) = home_dir() {
            push_dir(home.join(".local\\bin"));
            push_dir(home.join(".cargo\\bin"));
            push_dir(home.join(".bun\\bin"));
            push_dir(home.join(".volta\\bin"));
        }
        if let Some(pf) = std::env::var_os("ProgramFiles").map(PathBuf::from) {
            push_dir(pf.join("GitHub CLI"));
            push_dir(pf.join("Git\\cmd"));
            push_dir(pf.join("nodejs"));
            push_dir(pf.join("Tailscale"));
        }
    }

    dirs
}

/// Returns an augmented PATH string so spawned Node/Python/Homebrew CLIs can find their runtime
/// even when Cadence is launched as a macOS `.app` bundle with a minimal default PATH.
pub fn augmented_path_env() -> String {
    let dirs = candidate_bin_dirs();
    std::env::join_paths(dirs)
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|_| std::env::var("PATH").unwrap_or_default())
}

pub fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Resolves a CLI executable by optional user override path, augmented search dirs,
/// and (on Unix) a fallback login-shell lookup.
pub async fn resolve_binary(name: &str, custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(raw) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if is_executable_file(&p) {
            return Some(p);
        }
    }

    let dirs = candidate_bin_dirs();
    #[cfg(windows)]
    let candidates = [
        format!("{}.exe", name),
        format!("{}.cmd", name),
        format!("{}.bat", name),
        name.to_string(),
    ];
    #[cfg(not(windows))]
    let candidates = [name.to_string()];

    for dir in &dirs {
        for cand in &candidates {
            let full = dir.join(cand);
            if is_executable_file(&full) {
                return Some(full);
            }
        }
    }

    #[cfg(unix)]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
        let cmd_str = format!("command -v {}", name);
        let fut = Command::new(shell).args(["-lc", &cmd_str]).output();
        if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_millis(1200), fut).await {
            if out.status.success() {
                let resolved = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if let Some(line) = resolved.lines().last() {
                    let p = PathBuf::from(line.trim());
                    if is_executable_file(&p) {
                        return Some(p);
                    }
                }
            }
        }
    }

    None
}

async fn probe_version(bin: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .env("PATH", augmented_path_env())
        .stdin(std::process::Stdio::null());
    let fut = cmd.output();
    if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_millis(1500), fut).await {
        let text = if !out.stdout.is_empty() {
            String::from_utf8_lossy(&out.stdout).into_owned()
        } else {
            String::from_utf8_lossy(&out.stderr).into_owned()
        };
        let first_line = text.lines().find(|l| !l.trim().is_empty())?.trim();
        if !first_line.is_empty() {
            return Some(first_line.chars().take(64).collect());
        }
    }
    None
}

async fn probe_ai_cli(
    id: &str,
    bin_name: &str,
    label: &str,
    ready_hint: &str,
    missing_hint: &str,
    models: Vec<String>,
) -> LocalToolStatus {
    match resolve_binary(bin_name, None).await {
        Some(path) => {
            let version = probe_version(&path, &["--version"]).await;
            LocalToolStatus {
                id: id.into(),
                kind: "ai-cli".into(),
                label: label.into(),
                installed: true,
                ready: true,
                path: Some(path.to_string_lossy().into_owned()),
                version,
                account_label: Some("Local CLI session".into()),
                models,
                hint: ready_hint.into(),
            }
        }
        None => LocalToolStatus {
            id: id.into(),
            kind: "ai-cli".into(),
            label: label.into(),
            installed: false,
            ready: false,
            path: None,
            version: None,
            account_label: None,
            models,
            hint: missing_hint.into(),
        },
    }
}

async fn probe_simple_cli(
    id: &str,
    bin_name: &str,
    kind: &str,
    label: &str,
    ready_hint: &str,
    missing_hint: &str,
) -> LocalToolStatus {
    match resolve_binary(bin_name, None).await {
        Some(path) => {
            let version = probe_version(&path, &["--version"]).await;
            LocalToolStatus {
                id: id.into(),
                kind: kind.into(),
                label: label.into(),
                installed: true,
                ready: true,
                path: Some(path.to_string_lossy().into_owned()),
                version,
                account_label: None,
                models: vec![],
                hint: ready_hint.into(),
            }
        }
        None => LocalToolStatus {
            id: id.into(),
            kind: kind.into(),
            label: label.into(),
            installed: false,
            ready: false,
            path: None,
            version: None,
            account_label: None,
            models: vec![],
            hint: missing_hint.into(),
        },
    }
}

async fn probe_ollama(client: &Client, custom_url: Option<&str>) -> LocalToolStatus {
    let binary = resolve_binary("ollama", None).await;
    let base = custom_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:11434")
        .trim_end_matches('/');
    let display_host = base
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .to_string();
    let url = format!("{}/api/tags", base);
    let resp = tokio::time::timeout(Duration::from_millis(1200), client.get(&url).send()).await;

    if let Ok(Ok(r)) = resp {
        if r.status().is_success() {
            if let Ok(val) = r.json::<Value>().await {
                let models: Vec<String> = val["models"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|m| m["name"].as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                let ready = !models.is_empty();
                let hint = if ready {
                    format!(
                        "{} local model{} ready · 100% offline",
                        models.len(),
                        if models.len() == 1 { "" } else { "s" }
                    )
                } else {
                    "Ollama is running with no models pulled yet (run `ollama pull llama3.2`)."
                        .into()
                };
                return LocalToolStatus {
                    id: "ollama".into(),
                    kind: "ai-server".into(),
                    label: "Ollama (Local)".into(),
                    installed: true,
                    ready,
                    path: binary.map(|p| p.to_string_lossy().into_owned()),
                    version: None,
                    account_label: Some(display_host),
                    models,
                    hint,
                };
            }
        }
    }

    if let Some(bin) = binary {
        LocalToolStatus {
            id: "ollama".into(),
            kind: "ai-server".into(),
            label: "Ollama (Local)".into(),
            installed: true,
            ready: false,
            path: Some(bin.to_string_lossy().into_owned()),
            version: None,
            account_label: None,
            models: vec![],
            hint: format!(
                "Installed — start Ollama at {} to use local models.",
                display_host
            ),
        }
    } else {
        LocalToolStatus {
            id: "ollama".into(),
            kind: "ai-server".into(),
            label: "Ollama (Local)".into(),
            installed: false,
            ready: false,
            path: None,
            version: None,
            account_label: None,
            models: vec![],
            hint: "Install Ollama for private, zero-key offline models.".into(),
        }
    }
}

async fn probe_lmstudio(client: &Client, custom_url: Option<&str>) -> LocalToolStatus {
    let base = custom_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:1234")
        .trim_end_matches('/');
    let display_host = base
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .to_string();
    let url = if base.ends_with("/v1") {
        format!("{}/models", base)
    } else {
        format!("{}/v1/models", base)
    };
    let resp = tokio::time::timeout(Duration::from_millis(1200), client.get(&url).send()).await;

    if let Ok(Ok(r)) = resp {
        if r.status().is_success() {
            if let Ok(val) = r.json::<Value>().await {
                let models: Vec<String> = val["data"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|m| m["id"].as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                let ready = !models.is_empty();
                let hint = if ready {
                    format!(
                        "{} local model{} loaded on LM Studio",
                        models.len(),
                        if models.len() == 1 { "" } else { "s" }
                    )
                } else {
                    "LM Studio server is up — load a model inside LM Studio.".into()
                };
                return LocalToolStatus {
                    id: "lmstudio".into(),
                    kind: "ai-server".into(),
                    label: "LM Studio (Local)".into(),
                    installed: true,
                    ready,
                    path: None,
                    version: None,
                    account_label: Some(display_host),
                    models,
                    hint,
                };
            }
        }
    }

    LocalToolStatus {
        id: "lmstudio".into(),
        kind: "ai-server".into(),
        label: "LM Studio (Local)".into(),
        installed: false,
        ready: false,
        path: None,
        version: None,
        account_label: None,
        models: vec![],
        hint: format!(
            "Start LM Studio's local server at {} to auto-connect.",
            display_host
        ),
    }
}

pub fn parse_gh_account(output: &str) -> Option<String> {
    for line in output.lines() {
        let trimmed = line.trim();
        if let Some(idx) = trimmed.find("account ") {
            let rest = &trimmed[idx + "account ".len()..];
            let handle = rest.split_whitespace().next().unwrap_or("").trim();
            if !handle.is_empty() {
                return Some(handle.to_string());
            }
        }
        if let Some(idx) = trimmed.find(" as ") {
            let rest = &trimmed[idx + " as ".len()..];
            let handle = rest.split_whitespace().next().unwrap_or("").trim();
            if !handle.is_empty() {
                return Some(handle.to_string());
            }
        }
    }
    None
}

async fn probe_gh_cli() -> LocalToolStatus {
    let Some(path) = resolve_binary("gh", None).await else {
        return LocalToolStatus {
            id: "gh".into(),
            kind: "integration-cli".into(),
            label: "GitHub CLI (gh)".into(),
            installed: false,
            ready: false,
            path: None,
            version: None,
            account_label: None,
            models: vec![],
            hint: "Install GitHub CLI (`brew install gh`) and run `gh auth login` for 1-click GitHub connect.".into(),
        };
    };

    let version = probe_version(&path, &["--version"]).await;
    let mut cmd = Command::new(&path);
    cmd.args(["auth", "status"])
        .env("PATH", augmented_path_env())
        .stdin(std::process::Stdio::null());

    if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_millis(1800), cmd.output()).await {
        let combined = format!(
            "{}\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        if out.status.success() {
            let handle = parse_gh_account(&combined).unwrap_or_else(|| "signed-in".into());
            return LocalToolStatus {
                id: "gh".into(),
                kind: "integration-cli".into(),
                label: "GitHub CLI (gh)".into(),
                installed: true,
                ready: true,
                path: Some(path.to_string_lossy().into_owned()),
                version,
                account_label: Some(handle.clone()),
                models: vec![],
                hint: format!(
                    "Signed in as @{} — ready for 1-click GitHub connection.",
                    handle
                ),
            };
        }
    }

    LocalToolStatus {
        id: "gh".into(),
        kind: "integration-cli".into(),
        label: "GitHub CLI (gh)".into(),
        installed: true,
        ready: false,
        path: Some(path.to_string_lossy().into_owned()),
        version,
        account_label: None,
        models: vec![],
        hint: "Installed — run `gh auth login` in your terminal to sign in.".into(),
    }
}

#[tauri::command]
pub async fn detect_local_tools(
    ollama_url: Option<String>,
    lmstudio_url: Option<String>,
) -> Result<LocalToolsReport, String> {
    let client = Client::builder()
        .timeout(Duration::from_millis(1500))
        .build()
        .unwrap_or_else(|_| Client::new());

    let (agy, claude, codex, gemini, ollama, lmstudio, gh, pandoc, typst, git) = tokio::join!(
        probe_ai_cli(
            "agy-cli",
            "agy",
            "Antigravity CLI (agy)",
            "Reuses your local agy login in read-only headless mode — no API key needed.",
            "Install Antigravity CLI (agy) and sign in once to use it automatically.",
            vec!["default".into()],
        ),
        probe_ai_cli(
            "claude-cli",
            "claude",
            "Claude Code CLI",
            "Reuses your local claude login in tool-free print mode — no API key needed.",
            "Install Claude Code CLI (claude) and sign in once to use it automatically.",
            vec!["default".into(), "sonnet".into(), "opus".into(), "haiku".into()],
        ),
        probe_ai_cli(
            "codex-cli",
            "codex",
            "Codex CLI",
            "Reuses your local codex login in read-only exec mode — no API key needed.",
            "Install OpenAI Codex CLI (codex) and sign in once to use it automatically.",
            vec!["default".into(), "gpt-5".into(), "o4-mini".into(), "o3".into()],
        ),
        probe_ai_cli(
            "gemini-cli",
            "gemini",
            "Gemini CLI",
            "Reuses your local gemini CLI session in headless mode — no API key needed.",
            "Install Gemini CLI (gemini) and sign in once to use it automatically.",
            vec!["default".into(), "gemini-2.5-pro".into(), "gemini-2.5-flash".into()],
        ),
        probe_ollama(&client, ollama_url.as_deref()),
        probe_lmstudio(&client, lmstudio_url.as_deref()),
        probe_gh_cli(),
        probe_simple_cli(
            "pandoc",
            "pandoc",
            "export-cli",
            "Pandoc",
            "Available for enhanced PDF and document conversion exports.",
            "Optional: install Pandoc (`brew install pandoc`) for academic/LaTeX exports.",
        ),
        probe_simple_cli(
            "typst",
            "typst",
            "export-cli",
            "Typst",
            "Available for native publication-grade PDF typesetting.",
            "Optional: install Typst (`brew install typst`) for native headless PDF exports.",
        ),
        probe_simple_cli(
            "git",
            "git",
            "integration-cli",
            "Git",
            "Available for local workspace Git status, commits, and file history.",
            "Install Git to enable native repository status and commit history inside Cadence.",
        ),
    );

    let openrouter_connected = secrets::load_secret(OPENROUTER_API_KEY_KEY)
        .ok()
        .flatten()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
        || secrets::load_ai_api_key("openrouter")
            .ok()
            .flatten()
            .is_some();

    let openrouter_label = if openrouter_connected {
        Some("Connected via Keychain".into())
    } else {
        None
    };

    Ok(LocalToolsReport {
        tools: vec![
            agy, claude, codex, gemini, ollama, lmstudio, gh, pandoc, typst, git,
        ],
        openrouter_connected,
        openrouter_label,
        scanned_at: Utc::now().to_rfc3339(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_modern_and_legacy_gh_status() {
        let modern =
            "github.com\n  ✓ Logged in to github.com account ap9000 (keyring)\n  - Active account: true";
        assert_eq!(parse_gh_account(modern).as_deref(), Some("ap9000"));

        let legacy =
            "github.com\n  ✓ Logged in to github.com as octocat (/Users/me/.config/gh/hosts.yml)";
        assert_eq!(parse_gh_account(legacy).as_deref(), Some("octocat"));
    }
}

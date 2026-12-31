use axum::body::Body;
use axum::extract::{Path as AxumPath, State};
use axum::http::{header as axum_header, StatusCode};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use reqwest::header;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Url};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::oneshot;

use crate::{oauth, secrets};

const GITHUB_OWNER: &str = "ap9000";
const GITHUB_REPO: &str = "cadence";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterCheckResult {
    pub supported: bool,
    pub current_version: String,
    pub available: bool,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub release_url: String,
    pub signed_ready: bool,
    pub auth_required: bool,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub phase: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
}

/// Drops its shutdown sender when the updater operation finishes, cleanly closing the loopback proxy.
struct ProxyGuard {
    shutdown: Option<oneshot::Sender<()>>,
}

impl Drop for ProxyGuard {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
    }
}

#[derive(Clone)]
struct PrivateAssetProxyState {
    manifest_json: String,
    assets: HashMap<String, String>,
    token: String,
    client: reqwest::Client,
}

/// Resolves a GitHub access token for private-repo release checks/downloads:
/// 1. Cadence's OS Keychain GitHub OAuth token (Settings -> Connections)
/// 2. Local `gh auth token` CLI (checking standard Homebrew/macOS locations too)
pub fn resolve_github_token() -> Option<String> {
    if let Ok(Some(tok)) = secrets::load_secret(oauth::GITHUB_ACCESS_TOKEN_KEY) {
        let trimmed = tok.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }

    let candidates = [
        "gh",
        "/opt/homebrew/bin/gh",
        "/usr/local/bin/gh",
        "/usr/bin/gh",
    ];
    for bin in candidates {
        if let Ok(out) = std::process::Command::new(bin)
            .args(["auth", "token"])
            .output()
        {
            if out.status.success() {
                let tok = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !tok.is_empty() {
                    return Some(tok);
                }
            }
        }
    }

    None
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .user_agent(format!("Cadence/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

/// Rewrites platform download URLs inside Tauri's `latest.json` manifest to route
/// through our ephemeral loopback proxy while leaving cryptographic signatures untouched.
pub fn rewrite_manifest_for_proxy(
    manifest_raw: &str,
    asset_map: &HashMap<String, String>,
    base_url: &str,
) -> Result<String, String> {
    let mut parsed: Value = serde_json::from_str(manifest_raw)
        .map_err(|e| format!("Invalid latest.json manifest: {e}"))?;

    if let Some(platforms) = parsed.get_mut("platforms").and_then(|v| v.as_object_mut()) {
        for (_target, entry) in platforms.iter_mut() {
            if let Some(orig_url) = entry
                .get("url")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
            {
                let filename = orig_url
                    .rsplit('/')
                    .next()
                    .unwrap_or("")
                    .split('?')
                    .next()
                    .unwrap_or("");
                let decoded = urlencoding::decode(filename)
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| filename.to_string());
                let matched_name = if asset_map.contains_key(&decoded) {
                    Some(decoded)
                } else if asset_map.contains_key(filename) {
                    Some(filename.to_string())
                } else {
                    None
                };

                if let Some(name) = matched_name {
                    let encoded = urlencoding::encode(&name);
                    let proxied = format!("{}/asset/{}", base_url.trim_end_matches('/'), encoded);
                    if let Some(obj) = entry.as_object_mut() {
                        obj.insert("url".to_string(), Value::String(proxied));
                    }
                }
            }
        }
    }

    serde_json::to_string(&parsed).map_err(|e| format!("Failed to serialize manifest: {e}"))
}

async fn serve_manifest(State(state): State<Arc<PrivateAssetProxyState>>) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(axum_header::CONTENT_TYPE, "application/json")
        .body(Body::from(state.manifest_json.clone()))
        .unwrap_or_else(|_| Response::new(Body::empty()))
}

async fn serve_private_asset(
    AxumPath(encoded_name): AxumPath<String>,
    State(state): State<Arc<PrivateAssetProxyState>>,
) -> Response {
    let name = urlencoding::decode(&encoded_name)
        .map(|c| c.into_owned())
        .unwrap_or(encoded_name);
    let Some(api_url) = state.assets.get(&name) else {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::from("Asset not found"))
            .unwrap_or_else(|_| Response::new(Body::empty()));
    };

    let resp = state
        .client
        .get(api_url)
        .header(header::AUTHORIZATION, format!("Bearer {}", state.token))
        .header(header::ACCEPT, "application/octet-stream")
        .send()
        .await;

    match resp {
        Ok(upstream) if upstream.status().is_success() => {
            let content_len = upstream.content_length();
            match upstream.bytes().await {
                Ok(bytes) => {
                    let mut builder = Response::builder()
                        .status(StatusCode::OK)
                        .header(axum_header::CONTENT_TYPE, "application/octet-stream");
                    if let Some(len) = content_len {
                        builder = builder.header(axum_header::CONTENT_LENGTH, len.to_string());
                    }
                    builder
                        .body(Body::from(bytes))
                        .unwrap_or_else(|_| Response::new(Body::empty()))
                }
                Err(e) => Response::builder()
                    .status(StatusCode::BAD_GATEWAY)
                    .body(Body::from(format!("Asset download failed: {e}")))
                    .unwrap_or_else(|_| Response::new(Body::empty())),
            }
        }
        Ok(upstream) => Response::builder()
            .status(StatusCode::BAD_GATEWAY)
            .body(Body::from(format!("GitHub returned {}", upstream.status())))
            .unwrap_or_else(|_| Response::new(Body::empty())),
        Err(e) => Response::builder()
            .status(StatusCode::BAD_GATEWAY)
            .body(Body::from(format!("Network error: {e}")))
            .unwrap_or_else(|_| Response::new(Body::empty())),
    }
}

struct ResolvedUpdate {
    update: Option<Update>,
    release_url: String,
    fallback_version: Option<String>,
    fallback_notes: Option<String>,
    fallback_pub_date: Option<String>,
    signed_ready: bool,
    auth_required: bool,
    message: Option<String>,
    _proxy_guard: Option<ProxyGuard>,
}

async fn resolve_signed_update(app: &AppHandle) -> Result<ResolvedUpdate, String> {
    let default_release_url = format!("https://github.com/{GITHUB_OWNER}/{GITHUB_REPO}/releases");

    // 1. Try public GitHub Releases updater endpoint first (works automatically with zero auth once public)
    if let Ok(updater) = app.updater() {
        if let Ok(maybe_update) = updater.check().await {
            let release_url = maybe_update
                .as_ref()
                .map(|u| {
                    format!(
                        "https://github.com/{GITHUB_OWNER}/{GITHUB_REPO}/releases/tag/v{}",
                        u.version.trim_start_matches(['v', 'V'])
                    )
                })
                .unwrap_or_else(|| default_release_url.clone());
            return Ok(ResolvedUpdate {
                update: maybe_update,
                release_url,
                fallback_version: None,
                fallback_notes: None,
                fallback_pub_date: None,
                signed_ready: true,
                auth_required: false,
                message: None,
                _proxy_guard: None,
            });
        }
    }

    // 2. Fallback for private repo: authenticate with OS Keychain GitHub token or local `gh` CLI
    let Some(token) = resolve_github_token() else {
        return Ok(ResolvedUpdate {
            update: None,
            release_url: default_release_url,
            fallback_version: None,
            fallback_notes: None,
            fallback_pub_date: None,
            signed_ready: false,
            auth_required: true,
            message: Some(
                "Connect GitHub in Settings → Connections (or sign in via `gh auth login`) to check private releases."
                    .to_string(),
            ),
            _proxy_guard: None,
        });
    };

    let client = build_http_client()?;
    let release_resp = client
        .get(format!(
            "https://api.github.com/repos/{GITHUB_OWNER}/{GITHUB_REPO}/releases/latest"
        ))
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub Releases: {e}"))?;

    if !release_resp.status().is_success() {
        return Err(format!(
            "GitHub Releases returned HTTP {}",
            release_resp.status()
        ));
    }

    let release_json: Value = release_resp
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub release payload: {e}"))?;

    let release_url = release_json
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or(&default_release_url)
        .to_string();
    let tag_version = release_json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim_start_matches(['v', 'V']).to_string());
    let release_notes = release_json
        .get("body")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let published_at = release_json
        .get("published_at")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let mut asset_map: HashMap<String, String> = HashMap::new();
    if let Some(assets) = release_json.get("assets").and_then(|v| v.as_array()) {
        for asset in assets {
            if let (Some(name), Some(api_url)) = (
                asset.get("name").and_then(|v| v.as_str()),
                asset.get("url").and_then(|v| v.as_str()),
            ) {
                asset_map.insert(name.to_string(), api_url.to_string());
            }
        }
    }

    // If the latest release predates signed `latest.json` (e.g. <= v2.4.3), report version gracefully
    let Some(manifest_api_url) = asset_map.get("latest.json").cloned() else {
        return Ok(ResolvedUpdate {
            update: None,
            release_url,
            fallback_version: tag_version,
            fallback_notes: release_notes,
            fallback_pub_date: published_at,
            signed_ready: false,
            auth_required: false,
            message: Some("Latest release does not include a signed updater manifest yet.".into()),
            _proxy_guard: None,
        });
    };

    let manifest_resp = client
        .get(&manifest_api_url)
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::ACCEPT, "application/octet-stream")
        .send()
        .await
        .map_err(|e| format!("Failed to fetch signed updater manifest: {e}"))?;

    if !manifest_resp.status().is_success() {
        return Err(format!(
            "Failed to download latest.json (HTTP {})",
            manifest_resp.status()
        ));
    }

    let manifest_raw = manifest_resp
        .text()
        .await
        .map_err(|e| format!("Invalid latest.json content: {e}"))?;

    // Spin up a 1-shot loopback proxy on an ephemeral port so tauri-plugin-updater downloads
    // authenticated private release assets while still verifying the real Ed25519 signature.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind local updater proxy: {e}"))?;
    let addr = listener
        .local_addr()
        .map_err(|e| format!("Failed to read proxy address: {e}"))?;
    let base_url = format!("http://127.0.0.1:{}", addr.port());
    let rewritten_manifest = rewrite_manifest_for_proxy(&manifest_raw, &asset_map, &base_url)?;

    let proxy_state = Arc::new(PrivateAssetProxyState {
        manifest_json: rewritten_manifest,
        assets: asset_map,
        token,
        client,
    });

    let router = Router::new()
        .route("/latest.json", get(serve_manifest))
        .route("/asset/{name}", get(serve_private_asset))
        .with_state(proxy_state);

    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await;
    });

    let manifest_url = Url::parse(&format!("{base_url}/latest.json"))
        .map_err(|e| format!("Invalid proxy URL: {e}"))?;

    let updater = app
        .updater_builder()
        .endpoints(vec![manifest_url])
        .map_err(|e| format!("Updater endpoint error: {e}"))?
        .build()
        .map_err(|e| format!("Updater init error: {e}"))?;

    let maybe_update = updater
        .check()
        .await
        .map_err(|e| format!("Signed update check failed: {e}"))?;

    Ok(ResolvedUpdate {
        update: maybe_update,
        release_url,
        fallback_version: tag_version,
        fallback_notes: release_notes,
        fallback_pub_date: published_at,
        signed_ready: true,
        auth_required: false,
        message: None,
        _proxy_guard: Some(ProxyGuard {
            shutdown: Some(shutdown_tx),
        }),
    })
}

fn is_newer_semver(candidate: &str, current: &str) -> bool {
    let parse = |v: &str| -> Vec<u64> {
        v.trim_start_matches(['v', 'V'])
            .split(['.', '-', '+'])
            .take(3)
            .map(|p| p.parse::<u64>().unwrap_or(0))
            .collect()
    };
    let a = parse(candidate);
    let b = parse(current);
    for i in 0..3 {
        let av = *a.get(i).unwrap_or(&0);
        let bv = *b.get(i).unwrap_or(&0);
        if av != bv {
            return av > bv;
        }
    }
    false
}

#[tauri::command]
pub async fn updater_check(app: AppHandle) -> Result<UpdaterCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let resolved = resolve_signed_update(&app).await?;

    if let Some(update) = resolved.update {
        return Ok(UpdaterCheckResult {
            supported: true,
            current_version: current,
            available: true,
            version: Some(update.version.clone()),
            notes: update.body.clone(),
            pub_date: update.date.map(|d| d.to_string()),
            release_url: resolved.release_url,
            signed_ready: true,
            auth_required: false,
            message: None,
        });
    }

    // If latest.json wasn't present on an older release, still accurately report whether a newer tag exists
    if let Some(ref latest) = resolved.fallback_version {
        if is_newer_semver(latest, &current) {
            return Ok(UpdaterCheckResult {
                supported: true,
                current_version: current,
                available: true,
                version: Some(latest.clone()),
                notes: resolved.fallback_notes,
                pub_date: resolved.fallback_pub_date,
                release_url: resolved.release_url,
                signed_ready: false,
                auth_required: resolved.auth_required,
                message: resolved.message,
            });
        }
    }

    Ok(UpdaterCheckResult {
        supported: true,
        current_version: current,
        available: false,
        version: resolved.fallback_version,
        notes: resolved.fallback_notes,
        pub_date: resolved.fallback_pub_date,
        release_url: resolved.release_url,
        signed_ready: resolved.signed_ready,
        auth_required: resolved.auth_required,
        message: resolved.message,
    })
}

#[tauri::command]
pub async fn updater_install_and_restart(app: AppHandle) -> Result<(), String> {
    let resolved = resolve_signed_update(&app).await?;
    let Some(update) = resolved.update else {
        return Err(
            resolved
                .message
                .unwrap_or_else(|| "No signed update is currently available.".to_string()),
        );
    };

    let _ = app.emit(
        "cadence-update-progress",
        UpdateProgressEvent {
            phase: "downloading".to_string(),
            downloaded: 0,
            total: None,
            percent: Some(0),
        },
    );

    let downloaded = Arc::new(AtomicU64::new(0));
    let downloaded_for_cb = Arc::clone(&downloaded);
    let app_for_chunk = app.clone();
    let app_for_finish = app.clone();

    update
        .download_and_install(
            move |chunk_len, content_len| {
                let total_dl =
                    downloaded_for_cb.fetch_add(chunk_len as u64, Ordering::Relaxed) + chunk_len as u64;
                let percent = content_len
                    .filter(|&t| t > 0)
                    .map(|t| ((total_dl.saturating_mul(100)) / t).min(100) as u8);
                let _ = app_for_chunk.emit(
                    "cadence-update-progress",
                    UpdateProgressEvent {
                        phase: "downloading".to_string(),
                        downloaded: total_dl,
                        total: content_len,
                        percent,
                    },
                );
            },
            move || {
                let _ = app_for_finish.emit(
                    "cadence-update-progress",
                    UpdateProgressEvent {
                        phase: "installing".to_string(),
                        downloaded: downloaded.load(Ordering::Relaxed),
                        total: None,
                        percent: Some(100),
                    },
                );
            },
        )
        .await
        .map_err(|e| format!("Failed to install signed update: {e}"))?;

    // Drop loopback proxy before restarting
    drop(resolved._proxy_guard);
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_latest_json_urls_while_preserving_signatures() {
        let raw = r#"{
            "version": "2.4.4",
            "notes": "Signed updater test",
            "platforms": {
                "darwin-aarch64": {
                    "signature": "SIG_AARCH64_KEEP_ME",
                    "url": "https://github.com/ap9000/cadence/releases/download/v2.4.4/Cadence_aarch64.app.tar.gz"
                }
            }
        }"#;
        let mut assets = HashMap::new();
        assets.insert(
            "Cadence_aarch64.app.tar.gz".to_string(),
            "https://api.github.com/repos/ap9000/cadence/releases/assets/12345".to_string(),
        );
        let rewritten =
            rewrite_manifest_for_proxy(raw, &assets, "http://127.0.0.1:54321").expect("rewrite ok");
        let v: Value = serde_json::from_str(&rewritten).expect("valid json");
        assert_eq!(
            v["platforms"]["darwin-aarch64"]["signature"].as_str(),
            Some("SIG_AARCH64_KEEP_ME")
        );
        assert_eq!(
            v["platforms"]["darwin-aarch64"]["url"].as_str(),
            Some("http://127.0.0.1:54321/asset/Cadence_aarch64.app.tar.gz")
        );
    }

    #[test]
    fn compares_semver_versions_accurately() {
        assert!(is_newer_semver("2.4.4", "2.4.3"));
        assert!(is_newer_semver("v2.5.0", "2.4.9"));
        assert!(!is_newer_semver("2.4.3", "2.4.3"));
        assert!(!is_newer_semver("2.4.2", "2.4.3"));
    }
}

mod ai;
mod backup;
mod dock_menu;
mod export;
mod git_ops;
mod local_tools;
mod mcp;
mod memory_hub;
mod oauth;
mod pkm;
mod publish;
mod remote_server;
mod secrets;
mod spellcheck;
mod updater;
mod workspace;

use dock_menu::NativeShellState;
use mcp::McpServerManager;
use remote_server::RemoteServerManager;

pub fn run_mcp_stdio(args: &[String]) {
    mcp::run_stdio_cli(args);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(RemoteServerManager::new())
        .manage(McpServerManager::new())
        .manage(NativeShellState::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            dock_menu::init_native_shell(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            workspace::list_workspace_files,
            workspace::read_document,
            workspace::write_document,
            workspace::create_folder,
            workspace::rename_entry,
            workspace::delete_entry,
            workspace::list_trash,
            workspace::restore_trashed_entry,
            workspace::save_workspace_asset,
            workspace::read_workspace_asset,
            workspace::write_sidecar_meta,
            workspace::get_default_workspace_path,
            workspace::reveal_in_file_manager,
            ai::ai_complete,
            ai::ai_complete_stream,
            ai::ai_cancel,
            ai::fetch_provider_models,
            local_tools::detect_local_tools,
            secrets::save_secret,
            secrets::get_secret,
            secrets::delete_secret,
            secrets::save_ai_api_key,
            secrets::has_ai_api_key,
            secrets::delete_ai_api_key,
            secrets::list_ai_key_status,
            oauth::oauth_start_google,
            oauth::oauth_start_github_device,
            oauth::oauth_poll_github_device,
            oauth::oauth_connect_github_cli,
            oauth::oauth_start_openrouter,
            oauth::oauth_disconnect,
            publish::publish_to_ghost,
            publish::publish_to_github,
            publish::publish_to_google_docs,
            publish::publish_to_wordpress,
            backup::create_local_snapshot,
            backup::list_local_snapshots,
            backup::delete_local_snapshot,
            backup::backup_workspace_to_github,
            backup::backup_workspace_to_drive,
            backup::list_github_backups,
            backup::restore_github_backup,
            backup::list_drive_backups,
            backup::restore_drive_backup,
            backup::start_workspace_watcher,
            export::export_document_file,
            git_ops::git_workspace_status,
            git_ops::git_commit_workspace,
            git_ops::git_pull_workspace,
            git_ops::git_push_workspace,
            git_ops::git_file_history,
            git_ops::git_show_file,
            remote_server::remote_start_server,
            remote_server::remote_stop_server,
            remote_server::remote_get_status,
            remote_server::remote_regenerate_pairing,
            remote_server::remote_revoke_device,
            remote_server::remote_revoke_all_devices,
            remote_server::remote_sync_ai_bridge,
            remote_server::remote_notify_desktop_save,
            remote_server::broadcast_teleprompter_state,
            remote_server::set_window_content_protected,
            mcp::mcp_get_status,
            mcp::mcp_start_server,
            mcp::mcp_stop_server,
            mcp::mcp_set_safety_mode,
            mcp::mcp_regenerate_token,
            mcp::mcp_sync_active_context,
            mcp::check_latest_release,
            dock_menu::sync_recent_documents,
            dock_menu::set_menubar_tray_enabled,
            dock_menu::set_global_quick_capture_hotkey,
            pkm::scan_vault_tasks,
            pkm::scan_unlinked_mentions,
            memory_hub::memory_hub_status,
            memory_hub::memory_hub_init,
            memory_hub::memory_hub_rebuild_index,
            memory_hub::memory_hub_search,
            memory_hub::memory_hub_trace,
            memory_hub::memory_hub_link_local_repo,
            memory_hub::memory_hub_link_github_repo,
            memory_hub::memory_hub_sync_repo,
            memory_hub::memory_hub_unlink_repo,
            spellcheck::spellcheck_text,
            spellcheck::spellcheck_learn_word,
            spellcheck::spellcheck_ignore_word,
            updater::updater_check,
            updater::updater_install_and_restart,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Cadence");

    app.run(|_app_handle, _event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = _event {
            for url in urls {
                if let Ok(path_buf) = url.to_file_path() {
                    if let Some(path_str) = path_buf.to_str() {
                        dock_menu::emit_native_action(
                            _app_handle,
                            "open-external",
                            Some(path_str.to_string()),
                        );
                        break;
                    }
                }
            }
        }
    });
}

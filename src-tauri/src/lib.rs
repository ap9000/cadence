mod ai;
mod backup;
mod export;
mod git_ops;
mod local_tools;
mod oauth;
mod publish;
mod remote_server;
mod secrets;
mod workspace;

use remote_server::RemoteServerManager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(RemoteServerManager::new())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running Cadence");
}

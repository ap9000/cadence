mod ai;
mod backup;
mod oauth;
mod publish;
mod secrets;
mod workspace;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            workspace::list_workspace_files,
            workspace::read_document,
            workspace::write_document,
            workspace::create_folder,
            workspace::rename_entry,
            workspace::delete_entry,
            workspace::write_sidecar_meta,
            workspace::get_default_workspace_path,
            ai::ai_complete,
            secrets::save_secret,
            secrets::get_secret,
            secrets::delete_secret,
            oauth::oauth_start_google,
            oauth::oauth_start_github_device,
            oauth::oauth_poll_github_device,
            oauth::oauth_disconnect,
            publish::publish_to_ghost,
            publish::publish_to_github,
            publish::publish_to_google_docs,
            publish::publish_to_wordpress,
            backup::create_local_snapshot,
            backup::list_local_snapshots,
            backup::backup_workspace_to_github,
            backup::backup_workspace_to_drive,
            backup::start_workspace_watcher,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Cadence");
}

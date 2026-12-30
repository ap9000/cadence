use serde::{Deserialize, Serialize};
#[cfg(target_os = "macos")]
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, Runtime};

const TRAY_ID: &str = "cadence-menubar-tray";
const RECENT_PREFIX: &str = "tray-recent:";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentDocItem {
    pub title: String,
    pub path: String,
    #[serde(default)]
    pub abs_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeActionPayload {
    pub kind: String,
    pub path: Option<String>,
}

#[derive(Default)]
pub struct NativeShellState {
    recent: Mutex<Vec<RecentDocItem>>,
    tray_enabled: Mutex<bool>,
    hotkey_enabled: Mutex<bool>,
}

impl NativeShellState {
    pub fn new() -> Self {
        Self {
            recent: Mutex::new(Vec::new()),
            tray_enabled: Mutex::new(false),
            hotkey_enabled: Mutex::new(false),
        }
    }
}

static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

pub fn focus_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn emit_native_action<R: Runtime>(app: &AppHandle<R>, kind: &str, path: Option<String>) {
    focus_main_window(app);
    let _ = app.emit(
        "cadence-native-action",
        NativeActionPayload {
            kind: kind.to_string(),
            path,
        },
    );
}

#[cfg(target_os = "macos")]
mod macos_bridge {
    use std::ffi::{CStr, CString};
    use std::os::raw::{c_char, c_int};

    extern "C" {
        fn cadence_macos_install_dock_menu(
            callback: extern "C" fn(kind: *const c_char, payload: *const c_char),
        );
        fn cadence_macos_set_recent_files(
            titles: *const *const c_char,
            paths: *const *const c_char,
            count: usize,
        );
        fn cadence_macos_note_recent_file(abs_path: *const c_char);
        fn cadence_macos_set_global_hotkey(enabled: c_int) -> c_int;
    }

    extern "C" fn on_dock_callback(kind: *const c_char, payload: *const c_char) {
        if kind.is_null() {
            return;
        }
        let kind_str = unsafe { CStr::from_ptr(kind) }.to_string_lossy().into_owned();
        let payload_opt = if payload.is_null() {
            None
        } else {
            let s = unsafe { CStr::from_ptr(payload) }.to_string_lossy().into_owned();
            if s.is_empty() { None } else { Some(s) }
        };
        if let Some(app) = super::APP_HANDLE.get() {
            super::emit_native_action(app, &kind_str, payload_opt);
        }
    }

    pub fn install() {
        unsafe {
            cadence_macos_install_dock_menu(on_dock_callback);
        }
    }

    pub fn set_recent_files(items: &[super::RecentDocItem]) {
        let mut c_titles = Vec::with_capacity(items.len());
        let mut c_paths = Vec::with_capacity(items.len());
        for item in items.iter().take(10) {
            if let (Ok(t), Ok(p)) = (
                CString::new(item.title.as_str()),
                CString::new(item.path.as_str()),
            ) {
                c_titles.push(t);
                c_paths.push(p);
            }
        }
        let title_ptrs: Vec<*const c_char> = c_titles.iter().map(|s| s.as_ptr()).collect();
        let path_ptrs: Vec<*const c_char> = c_paths.iter().map(|s| s.as_ptr()).collect();
        unsafe {
            cadence_macos_set_recent_files(
                title_ptrs.as_ptr(),
                path_ptrs.as_ptr(),
                title_ptrs.len(),
            );
        }
    }

    pub fn note_recent_file(abs_path: &str) {
        if let Ok(c_path) = CString::new(abs_path) {
            unsafe {
                cadence_macos_note_recent_file(c_path.as_ptr());
            }
        }
    }

    pub fn set_global_hotkey(enabled: bool) -> bool {
        unsafe { cadence_macos_set_global_hotkey(if enabled { 1 } else { 0 }) == 1 }
    }
}

pub fn init_native_shell(app: &AppHandle) {
    let _ = APP_HANDLE.set(app.clone());
    #[cfg(target_os = "macos")]
    macos_bridge::install();
}

fn build_tray_menu<R: Runtime>(
    app: &AppHandle<R>,
    recent: &[RecentDocItem],
) -> tauri::Result<Menu<R>> {
    let menu = Menu::new(app)?;

    let capture = MenuItem::with_id(app, "tray-quick-capture", "Quick Capture…", true, None::<&str>)?;
    let daily = MenuItem::with_id(app, "tray-daily-note", "Today's Daily Note", true, None::<&str>)?;
    let new_note = MenuItem::with_id(app, "tray-new-note", "New Note", true, None::<&str>)?;
    menu.append(&capture)?;
    menu.append(&daily)?;
    menu.append(&new_note)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;

    if !recent.is_empty() {
        let recent_sub = Submenu::new(app, "Recent Files", true)?;
        for (idx, item) in recent.iter().take(8).enumerate() {
            let id = format!("{RECENT_PREFIX}{idx}");
            let row = MenuItem::with_id(app, id, &item.title, true, None::<&str>)?;
            recent_sub.append(&row)?;
        }
        menu.append(&recent_sub)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }

    let show_item = MenuItem::with_id(app, "tray-show", "Show Cadence", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "tray-quit", "Quit Cadence", true, None::<&str>)?;
    menu.append(&show_item)?;
    menu.append(&quit_item)?;

    Ok(menu)
}

fn ensure_tray(app: &AppHandle, recent: &[RecentDocItem]) -> Result<(), String> {
    let menu = build_tray_menu(app, recent).map_err(|e| format!("Tray menu error: {e}"))?;
    if let Some(existing) = app.tray_by_id(TRAY_ID) {
        existing
            .set_menu(Some(menu))
            .map_err(|e| format!("Could not update tray menu: {e}"))?;
        return Ok(());
    }

    let icon_bytes = include_bytes!("../icons/32x32.png");
    let icon = Image::from_bytes(icon_bytes).map_err(|e| format!("Tray icon load failed: {e}"))?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Cadence — Quick Capture & Recent Files")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app_handle, event| {
            let id = event.id().as_ref();
            match id {
                "tray-quick-capture" => emit_native_action(app_handle, "quick-capture", None),
                "tray-daily-note" => emit_native_action(app_handle, "daily-note", None),
                "tray-new-note" => emit_native_action(app_handle, "new-note", None),
                "tray-show" => focus_main_window(app_handle),
                "tray-quit" => app_handle.exit(0),
                other if other.starts_with(RECENT_PREFIX) => {
                    if let Ok(idx) = other[RECENT_PREFIX.len()..].parse::<usize>() {
                        if let Some(state) = app_handle.try_state::<NativeShellState>() {
                            let target = state
                                .recent
                                .lock()
                                .ok()
                                .and_then(|list| list.get(idx).map(|r| r.path.clone()));
                            if let Some(path) = target {
                                emit_native_action(app_handle, "open", Some(path));
                            }
                        }
                    }
                }
                _ => {}
            }
        });

    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_templated(icon);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.icon(icon);
    }

    let _tray: TrayIcon = builder
        .build(app)
        .map_err(|e| format!("Could not create menu bar icon: {e}"))?;
    Ok(())
}

fn remove_tray(app: &AppHandle) {
    let _ = app.remove_tray_by_id(TRAY_ID);
}

#[tauri::command]
pub fn sync_recent_documents(
    app: AppHandle,
    state: tauri::State<'_, NativeShellState>,
    items: Vec<RecentDocItem>,
    root_path: Option<String>,
) -> Result<(), String> {
    let capped: Vec<RecentDocItem> = items
        .into_iter()
        .filter(|i| !i.title.trim().is_empty() && !i.path.trim().is_empty())
        .take(10)
        .collect();

    if let Ok(mut guard) = state.recent.lock() {
        *guard = capped.clone();
    }

    #[cfg(target_os = "macos")]
    {
        macos_bridge::set_recent_files(&capped);
        if let Some(first) = capped.first() {
            if let Some(abs) = first.abs_path.as_deref() {
                macos_bridge::note_recent_file(abs);
            } else if let Some(root) = root_path.as_deref() {
                let joined = PathBuf::from(root).join(&first.path);
                if joined.exists() {
                    if let Some(s) = joined.to_str() {
                        macos_bridge::note_recent_file(s);
                    }
                }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = root_path;

    let tray_on = state
        .tray_enabled
        .lock()
        .map(|g| *g)
        .unwrap_or(false);
    if tray_on {
        let _ = ensure_tray(&app, &capped);
    }

    Ok(())
}

#[tauri::command]
pub fn set_menubar_tray_enabled(
    app: AppHandle,
    state: tauri::State<'_, NativeShellState>,
    enabled: bool,
) -> Result<bool, String> {
    if let Ok(mut guard) = state.tray_enabled.lock() {
        *guard = enabled;
    }
    if enabled {
        let recent = state
            .recent
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        ensure_tray(&app, &recent)?;
        Ok(true)
    } else {
        remove_tray(&app);
        Ok(false)
    }
}

#[tauri::command]
pub fn set_global_quick_capture_hotkey(
    state: tauri::State<'_, NativeShellState>,
    enabled: bool,
) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let ok = macos_bridge::set_global_hotkey(enabled);
        if let Ok(mut guard) = state.hotkey_enabled.lock() {
            *guard = enabled && ok;
        }
        Ok(enabled && ok)
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Ok(mut guard) = state.hotkey_enabled.lock() {
            *guard = false;
        }
        let _ = enabled;
        Ok(false)
    }
}

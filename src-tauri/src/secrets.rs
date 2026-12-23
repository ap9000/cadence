use keyring::{Entry, Error as KeyringError};

const SERVICE_NAME: &str = "studio.cadence.writer";

fn normalize_key(key: &str) -> Result<&str, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("Secret key must not be empty.".into());
    }
    Ok(trimmed)
}

fn entry_for(key: &str) -> Result<Entry, String> {
    let clean = normalize_key(key)?;
    Entry::new(SERVICE_NAME, clean)
        .map_err(|e| format!("Failed to access OS keychain for '{}': {}", clean, e))
}

/// Stores a secret string in the native OS credential store
/// (macOS Keychain, Windows Credential Manager, or Linux Secret Service).
pub fn store_secret(key: &str, value: &str) -> Result<(), String> {
    let entry = entry_for(key)?;
    entry
        .set_password(value)
        .map_err(|e| format!("Failed to store secret '{}': {}", key, e))
}

/// Loads a secret string from the native OS credential store.
/// Returns `Ok(None)` when no entry exists for `key`.
pub fn load_secret(key: &str) -> Result<Option<String>, String> {
    let entry = entry_for(key)?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(e) => Err(format!("Failed to read secret '{}': {}", key, e)),
    }
}

/// Removes a secret from the native OS credential store.
/// Succeeds silently if the entry does not exist.
pub fn remove_secret(key: &str) -> Result<(), String> {
    let entry = entry_for(key)?;
    match entry.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete secret '{}': {}", key, e)),
    }
}

#[tauri::command]
pub fn save_secret(key: String, value: String) -> Result<(), String> {
    store_secret(&key, &value)
}

#[tauri::command]
pub fn get_secret(key: String) -> Result<Option<String>, String> {
    load_secret(&key)
}

#[tauri::command]
pub fn delete_secret(key: String) -> Result<(), String> {
    remove_secret(&key)
}

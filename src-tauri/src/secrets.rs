use keyring::{Entry, Error as KeyringError};
use std::collections::HashMap;

const SERVICE_NAME: &str = "studio.cadence.writer";
const AI_KEY_PROVIDERS: [&str; 5] = [
    "gemini",
    "anthropic",
    "openai",
    "openrouter",
    "openai-compat",
];
const OPENROUTER_OAUTH_KEY: &str = "oauth:openrouter:api_key";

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

/// Maps a BYOK AI provider ID to its OS Keychain entry key.
pub fn ai_key_name(provider: &str) -> Result<String, String> {
    let clean = provider.trim().to_lowercase();
    if clean.is_empty()
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("Invalid AI provider name: '{}'", provider));
    }
    Ok(format!("secret:ai:{}", clean))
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

/// Loads a BYOK AI API key from OS Keychain (falling back to OpenRouter OAuth key when applicable).
pub fn load_ai_api_key(provider: &str) -> Result<Option<String>, String> {
    let key_name = ai_key_name(provider)?;
    if let Ok(Some(val)) = load_secret(&key_name) {
        let trimmed = val.trim();
        if !trimmed.is_empty() {
            return Ok(Some(trimmed.to_string()));
        }
    }
    if provider.trim().eq_ignore_ascii_case("openrouter") {
        if let Ok(Some(val)) = load_secret(OPENROUTER_OAUTH_KEY) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Ok(Some(trimmed.to_string()));
            }
        }
    }
    Ok(None)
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

#[tauri::command]
pub fn save_ai_api_key(provider: String, api_key: String) -> Result<(), String> {
    let key_name = ai_key_name(&provider)?;
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        remove_secret(&key_name)?;
        return Ok(());
    }
    store_secret(&key_name, trimmed)
}

#[tauri::command]
pub fn has_ai_api_key(provider: String) -> Result<bool, String> {
    Ok(load_ai_api_key(&provider)?.is_some())
}

#[tauri::command]
pub fn delete_ai_api_key(provider: String) -> Result<(), String> {
    let key_name = ai_key_name(&provider)?;
    remove_secret(&key_name)?;
    if provider.trim().eq_ignore_ascii_case("openrouter") {
        let _ = remove_secret(OPENROUTER_OAUTH_KEY);
    }
    Ok(())
}

#[tauri::command]
pub fn list_ai_key_status() -> Result<HashMap<String, bool>, String> {
    let mut map = HashMap::new();
    for provider in AI_KEY_PROVIDERS {
        let present = load_ai_api_key(provider).unwrap_or(None).is_some();
        map.insert(provider.to_string(), present);
    }
    Ok(map)
}

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SpellIssue {
    /// UTF-16 start offset within the checked text slice (matches JS / CodeMirror offsets)
    pub from: usize,
    /// UTF-16 end offset within the checked text slice
    pub to: usize,
    pub word: String,
    #[serde(default)]
    pub correction: Option<String>,
    #[serde(default)]
    pub guesses: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpellcheckResponse {
    pub supported: bool,
    pub issues: Vec<SpellIssue>,
}

#[cfg(target_os = "macos")]
mod macos_spell {
    use super::SpellIssue;
    use std::ffi::{CStr, CString};
    use std::os::raw::c_char;

    extern "C" {
        fn cadence_macos_spellcheck_text(utf8_text: *const c_char) -> *mut c_char;
        fn cadence_macos_learn_word(utf8_word: *const c_char);
        fn cadence_macos_ignore_word(utf8_word: *const c_char);
        fn cadence_macos_free_string(ptr: *mut c_char);
    }

    pub fn check_text(text: &str) -> Result<Vec<SpellIssue>, String> {
        // Strip embedded NUL bytes if any (C strings cannot hold interior NUL)
        let sanitized: String;
        let input = if text.contains('\0') {
            sanitized = text.replace('\0', " ");
            sanitized.as_str()
        } else {
            text
        };

        let c_text = CString::new(input).map_err(|e| format!("Invalid spellcheck input: {e}"))?;
        let raw_ptr = unsafe { cadence_macos_spellcheck_text(c_text.as_ptr()) };
        if raw_ptr.is_null() {
            return Ok(Vec::new());
        }
        let json_str = unsafe {
            let s = CStr::from_ptr(raw_ptr).to_string_lossy().into_owned();
            cadence_macos_free_string(raw_ptr);
            s
        };
        serde_json::from_str::<Vec<SpellIssue>>(&json_str)
            .map_err(|e| format!("Failed to parse macOS spellcheck response: {e}"))
    }

    pub fn learn_word(word: &str) -> Result<(), String> {
        let trimmed = word.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        let c_word = CString::new(trimmed).map_err(|e| format!("Invalid word: {e}"))?;
        unsafe { cadence_macos_learn_word(c_word.as_ptr()) };
        Ok(())
    }

    pub fn ignore_word(word: &str) -> Result<(), String> {
        let trimmed = word.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        let c_word = CString::new(trimmed).map_err(|e| format!("Invalid word: {e}"))?;
        unsafe { cadence_macos_ignore_word(c_word.as_ptr()) };
        Ok(())
    }
}

#[tauri::command]
pub fn spellcheck_text(text: String) -> Result<SpellcheckResponse, String> {
    if text.trim().is_empty() {
        return Ok(SpellcheckResponse {
            supported: cfg!(target_os = "macos"),
            issues: Vec::new(),
        });
    }

    #[cfg(target_os = "macos")]
    {
        let issues = macos_spell::check_text(&text)?;
        Ok(SpellcheckResponse {
            supported: true,
            issues,
        })
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = text;
        Ok(SpellcheckResponse {
            supported: false,
            issues: Vec::new(),
        })
    }
}

#[tauri::command]
pub fn spellcheck_learn_word(word: String) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        macos_spell::learn_word(&word)?;
        Ok(true)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = word;
        Ok(false)
    }
}

#[tauri::command]
pub fn spellcheck_ignore_word(word: String) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        macos_spell::ignore_word(&word)?;
        Ok(true)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = word;
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spellcheck_issue_deserializes_from_objc_json_contract() {
        let raw = r#"[{"from":4,"to":11,"word":"recieve","correction":"receive","guesses":["receive","relieve"]}]"#;
        let parsed: Vec<SpellIssue> = serde_json::from_str(raw).expect("valid json");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].from, 4);
        assert_eq!(parsed[0].to, 11);
        assert_eq!(parsed[0].word, "recieve");
        assert_eq!(parsed[0].correction.as_deref(), Some("receive"));
        assert_eq!(parsed[0].guesses, vec!["receive", "relieve"]);
    }

    #[test]
    fn spellcheck_handles_empty_input_gracefully() {
        let res = spellcheck_text("   ".to_string()).expect("empty check succeeds");
        assert!(res.issues.is_empty());
    }
}

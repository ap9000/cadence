use serde::Serialize;
use std::fs;
use std::path::Path;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultTaskItem {
    pub doc_path: String,
    pub doc_title: String,
    pub line_number: usize,
    pub text: String,
    pub checked: bool,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlinkedMentionItem {
    pub doc_path: String,
    pub doc_title: String,
    pub line_number: usize,
    pub excerpt: String,
    pub matched_text: String,
}

fn is_ignored_dir(name: &str) -> bool {
    matches!(
        name,
        ".git" | ".cadence" | "node_modules" | "target" | "dist" | ".DS_Store"
    ) || name.starts_with('.')
}

fn is_note_file(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "md" | "markdown" | "mdx" | "txt"
    )
}

fn doc_title_from_rel(rel: &str) -> String {
    let base = rel.rsplit('/').next().unwrap_or(rel);
    for suffix in [".av.md", ".markdown", ".mdx", ".fountain", ".md", ".txt"] {
        if let Some(stripped) = base.strip_suffix(suffix) {
            return stripped.to_string();
        }
    }
    base.to_string()
}

fn extract_inline_tags(text: &str) -> Vec<String> {
    let mut tags = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'#' {
            let prev_ok = i == 0 || bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b'(';
            if prev_ok {
                let start = i;
                i += 1;
                if i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                    while i < bytes.len()
                        && (bytes[i].is_ascii_alphanumeric()
                            || bytes[i] == b'-'
                            || bytes[i] == b'_'
                            || bytes[i] == b'/')
                    {
                        i += 1;
                    }
                    let tag = text[start..i].to_ascii_lowercase();
                    if !tags.contains(&tag) {
                        tags.push(tag);
                    }
                    continue;
                }
            }
        }
        i += 1;
    }
    tags
}

pub fn parse_tasks_from_content(
    doc_path: &str,
    doc_title: &str,
    content: &str,
) -> Vec<VaultTaskItem> {
    let mut out = Vec::new();
    let mut in_fence = false;
    let mut in_frontmatter = false;

    for (idx, raw_line) in content.lines().enumerate() {
        let trimmed = raw_line.trim_start();
        if idx == 0 && trimmed.trim_end() == "---" {
            in_frontmatter = true;
            continue;
        }
        if in_frontmatter {
            if trimmed.trim_end() == "---" || trimmed.trim_end() == "..." {
                in_frontmatter = false;
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }

        // Match `- [ ] `, `* [ ] `, `+ [ ] `, `- [x] `, `- [X] `
        let rest = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
            .or_else(|| trimmed.strip_prefix("+ "));

        if let Some(after_bullet) = rest {
            let (checked, body) = if let Some(b) = after_bullet.strip_prefix("[ ] ") {
                (false, b)
            } else if let Some(b) = after_bullet
                .strip_prefix("[x] ")
                .or_else(|| after_bullet.strip_prefix("[X] "))
            {
                (true, b)
            } else {
                continue;
            };

            let clean_text = body.trim();
            if clean_text.is_empty() {
                continue;
            }

            out.push(VaultTaskItem {
                doc_path: doc_path.to_string(),
                doc_title: doc_title.to_string(),
                line_number: idx + 1,
                text: clean_text.to_string(),
                checked,
                tags: extract_inline_tags(clean_text),
            });
        }
    }

    out
}

fn is_word_boundary_byte(b: Option<u8>) -> bool {
    match b {
        None => true,
        Some(ch) => !(ch.is_ascii_alphanumeric() || ch == b'_'),
    }
}

fn is_inside_wikilink(line: &str, byte_pos: usize) -> bool {
    let before = &line[..byte_pos];
    if let Some(open) = before.rfind("[[") {
        let between = &before[open + 2..];
        if !between.contains("]]") {
            return true;
        }
    }
    false
}

pub fn find_unlinked_mentions_in_content(
    doc_path: &str,
    doc_title: &str,
    content: &str,
    needle_title: &str,
) -> Option<UnlinkedMentionItem> {
    let needle = needle_title.trim();
    if needle.chars().count() < 3 {
        return None;
    }
    let needle_lower = needle.to_lowercase();
    let mut in_fence = false;
    let mut in_frontmatter = false;

    for (idx, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if idx == 0 && trimmed == "---" {
            in_frontmatter = true;
            continue;
        }
        if in_frontmatter {
            if trimmed == "---" || trimmed == "..." {
                in_frontmatter = false;
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() {
            continue;
        }

        let lower = line.to_lowercase();
        let mut search_from = 0;
        while let Some(rel_pos) = lower[search_from..].find(&needle_lower) {
            let pos = search_from + rel_pos;
            let end = pos + needle_lower.len();
            let before_byte = if pos > 0 { Some(lower.as_bytes()[pos - 1]) } else { None };
            let after_byte = lower.as_bytes().get(end).copied();

            if is_word_boundary_byte(before_byte)
                && is_word_boundary_byte(after_byte)
                && pos <= line.len()
                && end <= line.len()
                && line.is_char_boundary(pos)
                && line.is_char_boundary(end)
                && !is_inside_wikilink(line, pos)
            {
                let matched = line[pos..end].to_string();
                let excerpt = trimmed.chars().take(120).collect::<String>();
                return Some(UnlinkedMentionItem {
                    doc_path: doc_path.to_string(),
                    doc_title: doc_title.to_string(),
                    line_number: idx + 1,
                    excerpt,
                    matched_text: matched,
                });
            }
            search_from = pos + 1;
            while search_from < lower.len() && !lower.is_char_boundary(search_from) {
                search_from += 1;
            }
        }
    }

    None
}

#[tauri::command]
pub fn scan_vault_tasks(root_path: String) -> Result<Vec<VaultTaskItem>, String> {
    let root = Path::new(&root_path);
    if !root.exists() {
        return Ok(Vec::new());
    }

    let mut tasks = Vec::new();
    for entry in WalkDir::new(root)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            !is_ignored_dir(&name)
        })
        .flatten()
    {
        if !entry.file_type().is_file() || !is_note_file(entry.path()) {
            continue;
        }
        let Ok(rel_path) = entry.path().strip_prefix(root) else {
            continue;
        };
        let rel = rel_path.to_string_lossy().replace('\\', "/");
        if rel.starts_with("Templates/") {
            continue;
        }
        if let Ok(content) = fs::read_to_string(entry.path()) {
            let title = doc_title_from_rel(&rel);
            tasks.extend(parse_tasks_from_content(&rel, &title, &content));
        }
    }

    Ok(tasks)
}

#[tauri::command]
pub fn scan_unlinked_mentions(
    root_path: String,
    active_doc_path: String,
    active_doc_title: String,
) -> Result<Vec<UnlinkedMentionItem>, String> {
    let root = Path::new(&root_path);
    if !root.exists() || active_doc_title.trim().chars().count() < 3 {
        return Ok(Vec::new());
    }

    let mut mentions = Vec::new();
    for entry in WalkDir::new(root)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            !is_ignored_dir(&name)
        })
        .flatten()
    {
        if !entry.file_type().is_file() || !is_note_file(entry.path()) {
            continue;
        }
        let Ok(rel_path) = entry.path().strip_prefix(root) else {
            continue;
        };
        let rel = rel_path.to_string_lossy().replace('\\', "/");
        if rel == active_doc_path || rel.starts_with("Templates/") {
            continue;
        }
        if let Ok(content) = fs::read_to_string(entry.path()) {
            let title = doc_title_from_rel(&rel);
            if let Some(m) = find_unlinked_mentions_in_content(
                &rel,
                &title,
                &content,
                &active_doc_title,
            ) {
                mentions.push(m);
                if mentions.len() >= 25 {
                    break;
                }
            }
        }
    }

    Ok(mentions)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_open_and_completed_tasks_skipping_fences_and_frontmatter() {
        let md = "---\ntitle: Daily\n- [ ] not a task\n---\n# Today\n- [ ] Ship dock menu #macos\n* [x] Fix authorship bar #polish\n```\n- [ ] code block task\n```\n  - [ ] Nested task #ideas\n";
        let tasks = parse_tasks_from_content("Daily/2026-12-30.md", "2026-12-30", md);
        assert_eq!(tasks.len(), 3);
        assert_eq!(tasks[0].line_number, 6);
        assert!(!tasks[0].checked);
        assert_eq!(tasks[0].tags, vec!["#macos"]);
        assert!(tasks[1].checked);
        assert_eq!(tasks[2].text, "Nested task #ideas");
    }

    #[test]
    fn finds_unlinked_mentions_and_ignores_existing_wikilinks() {
        let md = "We already linked [[Project Apollo]] here.\nLater, Project Apollo needs a final edit.\n";
        let mention = find_unlinked_mentions_in_content(
            "Notes/Plan.md",
            "Plan",
            md,
            "Project Apollo",
        );
        let m = mention.expect("expected unlinked mention");
        assert_eq!(m.line_number, 2);
        assert_eq!(m.matched_text, "Project Apollo");
    }
}

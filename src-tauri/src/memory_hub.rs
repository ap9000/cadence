use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;
use walkdir::WalkDir;

const MEMORY_DIR: &str = "Memory";
const CADENCE_META_DIR: &str = ".cadence";
const INDEX_DB_FILE: &str = "memory.db";
const REPOS_REGISTRY_FILE: &str = "repos.json";
const REPO_CACHE_DIR: &str = "repo-cache";
const SCHEMA_VERSION: i32 = 2;

// ── Public Data Types ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedRepo {
    pub slug: String,
    pub name: String,
    #[serde(default)]
    pub github_slug: Option<String>,
    #[serde(default)]
    pub local_path: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub last_synced_at: Option<String>,
    #[serde(default)]
    pub indexed_docs: usize,
    pub memory_folder: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryHubStatus {
    pub initialized: bool,
    pub memory_doc_count: usize,
    pub core_doc_count: usize,
    pub handoff_count: usize,
    pub indexed_doc_count: usize,
    #[serde(default)]
    pub indexed_chunk_count: usize,
    #[serde(default)]
    pub graph_edge_count: usize,
    #[serde(default)]
    pub schema_version: i32,
    pub linked_repo_count: usize,
    pub index_size_bytes: u64,
    pub repos: Vec<LinkedRepo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySearchHit {
    pub path: String,
    pub title: String,
    #[serde(default)]
    pub section: Option<String>,
    pub source_kind: String,
    pub repo: Option<String>,
    pub tier: String,
    pub status: String,
    #[serde(default)]
    pub trust: String,
    #[serde(default)]
    pub visibility: String,
    #[serde(default)]
    pub confirm_count: i64,
    #[serde(default)]
    pub valid_from: Option<String>,
    #[serde(default)]
    pub valid_until: Option<String>,
    #[serde(default)]
    pub superseded_from: Option<String>,
    pub tags: Vec<String>,
    pub snippet: String,
    pub related_links: Vec<String>,
    #[serde(default)]
    pub matched_by: Vec<String>,
    #[serde(default)]
    pub confidence: String, // "high" | "medium" | "low"
    pub score: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySearchQuery {
    pub query: String,
    #[serde(default)]
    pub repo: Option<String>,
    #[serde(default)]
    pub tier: Option<String>,
    #[serde(default)]
    pub scope: Option<String>, // "all" | "memory" | "human" | "repos"
    #[serde(default)]
    pub include_superseded: bool,
    #[serde(default)]
    pub include_private: bool,
    #[serde(default)]
    pub as_of: Option<String>, // YYYY-MM-DD bi-temporal point-in-time query
    #[serde(default)]
    pub since: Option<String>, // YYYY-MM-DD lower bound on valid_from / updated
    #[serde(default)]
    pub until: Option<String>, // YYYY-MM-DD upper bound on valid_from / updated
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryWriteRequest {
    pub tier: String, // "core" | "knowledge" | "repo" | "episodic"
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub repo: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub supersedes: Option<String>,
    #[serde(default)]
    pub confidence: Option<String>,
    #[serde(default)]
    pub visibility: Option<String>, // "shared" | "private"
    #[serde(default)]
    pub trust: Option<String>, // "authored" | "curated" | "agent" | "external" | "untrusted"
    #[serde(default)]
    pub source_origin: Option<String>,
    #[serde(default)]
    pub valid_from: Option<String>, // YYYY-MM-DD
    #[serde(default)]
    pub valid_until: Option<String>, // YYYY-MM-DD
    #[serde(default)]
    pub mode: Option<String>, // "upsert" (default) | "replace" | "append_timeline"
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryHandoffRequest {
    pub summary: String,
    #[serde(default)]
    pub repo: Option<String>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub next_steps: Vec<String>,
    #[serde(default)]
    pub open_questions: Vec<String>,
    #[serde(default)]
    pub files_touched: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreMemoryBundle {
    pub initialized: bool,
    pub core_blocks: Vec<CoreBlock>,
    pub linked_repos: Vec<LinkedRepo>,
    pub recent_handoffs: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreBlock {
    pub path: String,
    pub title: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoContextBundle {
    pub repo: LinkedRepo,
    pub memory_notes: Vec<CoreBlock>,
    pub repo_docs: Vec<CoreBlock>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdgeView {
    pub from_path: String,
    pub relation: String,
    pub to_target: String,
    pub resolved_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryTraceBundle {
    pub path: String,
    pub title: String,
    pub tier: String,
    pub status: String,
    pub trust: String,
    pub visibility: String,
    pub agent: Option<String>,
    pub source_origin: Option<String>,
    pub repo: Option<String>,
    pub valid_from: Option<String>,
    pub valid_until: Option<String>,
    pub last_confirmed_at: Option<String>,
    pub confirm_count: i64,
    pub aliases: Vec<String>,
    pub supersedes_chain: Vec<String>,
    pub superseded_by_chain: Vec<String>,
    pub outgoing_edges: Vec<GraphEdgeView>,
    pub incoming_edges: Vec<GraphEdgeView>,
}

// ── Path & Parsing Helpers ───────────────────────────────────────────────────

fn cadence_dir(root: &Path) -> PathBuf {
    root.join(CADENCE_META_DIR)
}

fn db_path(root: &Path) -> PathBuf {
    cadence_dir(root).join(INDEX_DB_FILE)
}

fn registry_path(root: &Path) -> PathBuf {
    cadence_dir(root).join(REPOS_REGISTRY_FILE)
}

fn repo_cache_dir(root: &Path, slug: &str) -> PathBuf {
    cadence_dir(root).join(REPO_CACHE_DIR).join(slug)
}

pub fn slugify(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() {
            out.push(lower);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "note".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

pub fn repo_slug_from_github(owner_repo: &str) -> String {
    let clean = owner_repo
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_start_matches("git@github.com:")
        .trim_end_matches(".git")
        .trim_matches('/');
    clean.replace('/', "--").to_ascii_lowercase()
}

fn is_ignored_dir(name: &str) -> bool {
    matches!(
        name,
        ".git" | ".cadence" | "node_modules" | "target" | "dist" | "build" | ".next" | ".venv" | "venv"
    ) || name.starts_with('.')
}

fn is_indexable_workspace_file(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "md" | "markdown" | "mdx" | "fountain" | "txt"
    )
}

fn is_high_signal_repo_doc(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);
    if matches!(
        file_name,
        "readme.md"
            | "agents.md"
            | "claude.md"
            | "contributing.md"
            | "architecture.md"
            | "changelog.md"
            | "todo.md"
            | "roadmap.md"
    ) {
        return true;
    }
    let is_md = lower.ends_with(".md") || lower.ends_with(".mdx") || lower.ends_with(".mdc");
    if !is_md {
        return false;
    }
    lower.starts_with("docs/")
        || lower.starts_with("doc/")
        || lower.starts_with("adr/")
        || lower.starts_with("adrs/")
        || lower.starts_with(".cursor/rules/")
        || lower.starts_with(".github/")
}

fn normalize_date(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    if trimmed.len() >= 10 {
        let prefix = &trimmed[..10];
        if NaiveDate::parse_from_str(prefix, "%Y-%m-%d").is_ok() {
            return Some(prefix.to_string());
        }
    }
    None
}

fn parse_yaml_list(val: &str) -> Vec<String> {
    let inner = val.trim().trim_start_matches('[').trim_end_matches(']');
    let mut out = Vec::new();
    for item in inner.split(',') {
        let clean = item
            .trim()
            .trim_matches('"')
            .trim_matches('\'')
            .trim()
            .to_string();
        if !clean.is_empty() && !out.contains(&clean) {
            out.push(clean);
        }
    }
    out
}

fn strip_wikilink_brackets(raw: &str) -> String {
    let t = raw.trim().trim_matches('"').trim_matches('\'').trim();
    if let Some(inner) = t.strip_prefix("[[").and_then(|s| s.strip_suffix("]]")) {
        inner.split('|').next().unwrap_or(inner).trim().to_string()
    } else {
        t.to_string()
    }
}

#[derive(Debug, Clone)]
struct ParsedSection {
    idx: i64,
    heading: String,
    kind: String, // "compiled_truth" | "section" | "timeline"
    body: String,
}

#[derive(Default)]
struct ParsedMeta {
    title: Option<String>,
    tier: Option<String>,
    status: Option<String>,
    repo: Option<String>,
    agent: Option<String>,
    source_origin: Option<String>,
    trust: Option<String>,
    visibility: Option<String>,
    supersedes: Option<String>,
    superseded_by: Option<String>,
    valid_from: Option<String>,
    valid_until: Option<String>,
    updated: Option<String>,
    last_confirmed_at: Option<String>,
    confirm_count: i64,
    tags: Vec<String>,
    aliases: Vec<String>,
    headings: Vec<String>,
    edges: Vec<(String, String)>, // (relation, target)
    sections: Vec<ParsedSection>,
}

fn parse_markdown_meta(path_hint: &str, content: &str, source_kind: &str) -> ParsedMeta {
    let mut meta = ParsedMeta {
        confirm_count: 1,
        ..Default::default()
    };
    let lines: Vec<&str> = content.lines().collect();
    let mut body_start = 0;

    if lines.first().map(|l| l.trim()) == Some("---") {
        for (i, line) in lines.iter().enumerate().skip(1).take(80) {
            let trimmed = line.trim();
            if trimmed == "---" || trimmed == "..." {
                body_start = i + 1;
                break;
            }
            if let Some((k, v)) = trimmed.split_once(':') {
                let key = k.trim().to_ascii_lowercase();
                let raw_val = v.trim();
                let val = raw_val.trim_matches('"').trim_matches('\'').to_string();
                match key.as_str() {
                    "title" if !val.is_empty() => meta.title = Some(val),
                    "tier" if !val.is_empty() => meta.tier = Some(val.to_ascii_lowercase()),
                    "status" if !val.is_empty() => meta.status = Some(val.to_ascii_lowercase()),
                    "repo" if !val.is_empty() => {
                        meta.repo = Some(val.clone());
                        meta.edges.push(("repo".to_string(), val));
                    }
                    "agent" if !val.is_empty() => meta.agent = Some(val),
                    "source_origin" | "source" | "origin" if !val.is_empty() => {
                        meta.source_origin = Some(val);
                    }
                    "trust" if !val.is_empty() => meta.trust = Some(val.to_ascii_lowercase()),
                    "visibility" if !val.is_empty() => {
                        meta.visibility = Some(val.to_ascii_lowercase());
                    }
                    "supersedes" if !val.is_empty() => {
                        let clean = strip_wikilink_brackets(&val);
                        if !clean.is_empty() {
                            meta.supersedes = Some(clean.clone());
                            meta.edges.push(("supersedes".to_string(), clean));
                        }
                    }
                    "superseded_by" if !val.is_empty() => {
                        let clean = strip_wikilink_brackets(&val);
                        if !clean.is_empty() {
                            meta.superseded_by = Some(clean.clone());
                            meta.edges.push(("superseded_by".to_string(), clean));
                        }
                    }
                    "valid_from" | "created" => {
                        if meta.valid_from.is_none() || key == "valid_from" {
                            meta.valid_from = normalize_date(&val);
                        }
                    }
                    "valid_until" | "superseded_at" | "retired_at" => {
                        if meta.valid_until.is_none() || key == "valid_until" {
                            meta.valid_until = normalize_date(&val);
                        }
                    }
                    "updated" => {
                        meta.updated = normalize_date(&val);
                    }
                    "last_confirmed_at" | "confirmed_at" => {
                        meta.last_confirmed_at = normalize_date(&val);
                    }
                    "confirm_count" | "confirmations" => {
                        if let Ok(n) = val.parse::<i64>() {
                            meta.confirm_count = n.max(1);
                        }
                    }
                    "tags" => {
                        for item in parse_yaml_list(raw_val) {
                            let clean = item.trim_start_matches('#').to_ascii_lowercase();
                            if !clean.is_empty() && !meta.tags.contains(&clean) {
                                meta.tags.push(clean);
                            }
                        }
                    }
                    "aliases" | "alias" | "aka" | "formerly" => {
                        for item in parse_yaml_list(raw_val) {
                            if !item.is_empty() && !meta.aliases.contains(&item) {
                                meta.aliases.push(item);
                            }
                        }
                    }
                    // GBrain-style typed frontmatter graph edges (zero LLM calls!)
                    "company" | "project" | "depends_on" | "part_of" | "applies_to" | "owner"
                    | "related" | "author" | "blocks" => {
                        for item in parse_yaml_list(raw_val) {
                            let target = strip_wikilink_brackets(&item);
                            if !target.is_empty() {
                                meta.edges.push((key.clone(), target));
                            }
                        }
                    }
                    _ => {
                        // Also capture any custom frontmatter property containing [[wikilinks]]
                        if raw_val.contains("[[") {
                            let mut rest = raw_val;
                            while let Some(open) = rest.find("[[") {
                                let after = &rest[open + 2..];
                                if let Some(close) = after.find("]]") {
                                    let target = after[..close]
                                        .split('|')
                                        .next()
                                        .unwrap_or("")
                                        .trim();
                                    if !target.is_empty() {
                                        meta.edges.push((key.clone(), target.to_string()));
                                    }
                                    rest = &after[close + 2..];
                                } else {
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Parse body into semantic heading sections ("Compiled Truth" lead + ## sections + ## Timeline)
    let mut in_fence = false;
    let mut current_heading = String::new();
    let mut current_kind = "compiled_truth".to_string();
    let mut current_buf: Vec<&str> = Vec::new();
    let mut section_idx: i64 = 0;

    let flush_section = |idx: &mut i64,
                         heading: &str,
                         kind: &str,
                         buf: &mut Vec<&str>,
                         sections: &mut Vec<ParsedSection>| {
        let joined = buf.join("\n").trim().to_string();
        buf.clear();
        if joined.is_empty() && heading.is_empty() {
            return;
        }
        // Split very long sections (> 3500 chars) on paragraph boundaries for surgical retrieval
        if joined.len() <= 3500 {
            sections.push(ParsedSection {
                idx: *idx,
                heading: heading.to_string(),
                kind: kind.to_string(),
                body: joined,
            });
            *idx += 1;
        } else {
            let mut acc = String::new();
            for para in joined.split("\n\n") {
                if !acc.is_empty() && acc.len() + para.len() > 2800 {
                    sections.push(ParsedSection {
                        idx: *idx,
                        heading: heading.to_string(),
                        kind: kind.to_string(),
                        body: acc.trim().to_string(),
                    });
                    *idx += 1;
                    acc.clear();
                }
                if !acc.is_empty() {
                    acc.push_str("\n\n");
                }
                acc.push_str(para);
            }
            if !acc.trim().is_empty() {
                sections.push(ParsedSection {
                    idx: *idx,
                    heading: heading.to_string(),
                    kind: kind.to_string(),
                    body: acc.trim().to_string(),
                });
                *idx += 1;
            }
        }
    };

    for line in lines.iter().skip(body_start) {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            current_buf.push(*line);
            continue;
        }
        if !in_fence && trimmed.starts_with('#') {
            let hashes = trimmed.chars().take_while(|c| *c == '#').count();
            let heading = trimmed[hashes..].trim();
            if !heading.is_empty() && hashes <= 4 {
                if meta.title.is_none() && hashes == 1 {
                    meta.title = Some(heading.to_string());
                }
                meta.headings.push(heading.to_string());
                if hashes >= 2 {
                    flush_section(
                        &mut section_idx,
                        &current_heading,
                        &current_kind,
                        &mut current_buf,
                        &mut meta.sections,
                    );
                    current_heading = heading.to_string();
                    let h_lower = heading.to_ascii_lowercase();
                    current_kind = if h_lower.contains("timeline")
                        || h_lower.contains("changelog")
                        || h_lower.contains("history")
                        || h_lower.contains("log")
                    {
                        "timeline".to_string()
                    } else if h_lower.contains("summary")
                        || h_lower.contains("compiled truth")
                        || h_lower.contains("current")
                        || h_lower.contains("overview")
                    {
                        "compiled_truth".to_string()
                    } else {
                        "section".to_string()
                    };
                    continue;
                }
            }
        }

        // Extract [[wikilinks]] as `links_to` edges
        if !in_fence {
            let mut rest = *line;
            while let Some(open) = rest.find("[[") {
                let after = &rest[open + 2..];
                if let Some(close) = after.find("]]") {
                    let raw_target = after[..close].split('|').next().unwrap_or("").trim();
                    if !raw_target.is_empty() {
                        meta.edges
                            .push(("links_to".to_string(), raw_target.to_string()));
                    }
                    rest = &after[close + 2..];
                } else {
                    break;
                }
            }
        }

        current_buf.push(*line);
    }

    flush_section(
        &mut section_idx,
        &current_heading,
        &current_kind,
        &mut current_buf,
        &mut meta.sections,
    );

    if meta.title.is_none() {
        let stem = path_hint
            .rsplit('/')
            .next()
            .unwrap_or(path_hint)
            .trim_end_matches(".av.md")
            .trim_end_matches(".markdown")
            .trim_end_matches(".mdx")
            .trim_end_matches(".fountain")
            .trim_end_matches(".md")
            .trim_end_matches(".txt");
        meta.title = Some(stem.to_string());
    }

    if meta.sections.is_empty() {
        meta.sections.push(ParsedSection {
            idx: 0,
            heading: meta.title.clone().unwrap_or_default(),
            kind: "compiled_truth".to_string(),
            body: content.chars().take(3500).collect(),
        });
    }

    // Deduplicate edges
    let mut seen_edges: HashSet<(String, String)> = HashSet::new();
    meta.edges
        .retain(|e| seen_edges.insert((e.0.clone(), e.1.to_ascii_lowercase())));

    // Default provenance & visibility
    if meta.trust.is_none() {
        meta.trust = Some(match source_kind {
            "human" => "authored".to_string(),
            "repo" => "curated".to_string(),
            _ => {
                if meta.agent.is_some() {
                    "agent".to_string()
                } else {
                    "curated".to_string()
                }
            }
        });
    }
    if meta.visibility.is_none() {
        meta.visibility = Some("shared".to_string());
    }

    meta
}

fn infer_tier_from_path(rel_path: &str, explicit: Option<String>) -> String {
    if let Some(t) = explicit {
        return t;
    }
    let lower = rel_path.to_ascii_lowercase();
    if lower.starts_with("memory/core/") {
        "core".to_string()
    } else if lower.starts_with("memory/handoffs/") {
        "episodic".to_string()
    } else if lower.starts_with("memory/repos/") {
        "repo".to_string()
    } else if lower.starts_with("memory/") {
        "knowledge".to_string()
    } else if lower.starts_with("repo::") {
        "repo_doc".to_string()
    } else {
        "human".to_string()
    }
}

fn file_mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn mtime_ms_to_date(mtime_ms: i64) -> String {
    DateTime::from_timestamp_millis(mtime_ms)
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string())
}

// ── Registry Persistence (.cadence/repos.json) ───────────────────────────────

pub fn load_linked_repos(root: &Path) -> Vec<LinkedRepo> {
    let path = registry_path(root);
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<LinkedRepo>>(&raw).unwrap_or_default()
}

fn save_linked_repos(root: &Path, repos: &[LinkedRepo]) -> Result<(), String> {
    let dir = cadence_dir(root);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating .cadence dir: {e}"))?;
    let json = serde_json::to_string_pretty(repos)
        .map_err(|e| format!("Failed serializing repos.json: {e}"))?;
    fs::write(registry_path(root), json).map_err(|e| format!("Failed writing repos.json: {e}"))
}

// ── High-Performance SQLite v2 Index (.cadence/memory.db) ────────────────────

fn apply_sqlite_perf_pragmas(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;
         PRAGMA mmap_size = 268435456;
         PRAGMA cache_size = -16384;
         PRAGMA busy_timeout = 3000;
         PRAGMA foreign_keys = ON;",
    )
    .map_err(|e| format!("Failed applying SQLite performance pragmas: {e}"))
}

fn open_index_db(root: &Path) -> Result<Connection, String> {
    let dir = cadence_dir(root);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating .cadence dir: {e}"))?;
    let conn = Connection::open(db_path(root))
        .map_err(|e| format!("Failed opening memory.db: {e}"))?;
    apply_sqlite_perf_pragmas(&conn)?;

    let current_ver: i32 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap_or(0);

    if current_ver != SCHEMA_VERSION {
        conn.execute_batch(
            "DROP TABLE IF EXISTS chunks_fts;
             DROP TABLE IF EXISTS chunks;
             DROP TABLE IF EXISTS docs_fts;
             DROP TABLE IF EXISTS entity_aliases;
             DROP TABLE IF EXISTS edges;
             DROP TABLE IF EXISTS links;
             DROP TABLE IF EXISTS docs;",
        )
        .map_err(|e| format!("Failed resetting older memory.db schema: {e}"))?;
    }

    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS docs (
           path TEXT PRIMARY KEY,
           stem_lower TEXT NOT NULL,
           title TEXT NOT NULL,
           title_lower TEXT NOT NULL,
           source_kind TEXT NOT NULL,
           repo TEXT,
           tier TEXT NOT NULL,
           status TEXT NOT NULL,
           trust TEXT NOT NULL,
           visibility TEXT NOT NULL,
           agent TEXT,
           source_origin TEXT,
           supersedes TEXT,
           superseded_by TEXT,
           valid_from TEXT,
           valid_until TEXT,
           last_confirmed_at TEXT,
           confirm_count INTEGER NOT NULL DEFAULT 1,
           in_degree INTEGER NOT NULL DEFAULT 0,
           tags TEXT NOT NULL,
           aliases TEXT NOT NULL,
           mtime_ms INTEGER NOT NULL,
           size_bytes INTEGER NOT NULL,
           word_count INTEGER NOT NULL
         );

         CREATE TABLE IF NOT EXISTS chunks (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           path TEXT NOT NULL REFERENCES docs(path) ON DELETE CASCADE,
           section_idx INTEGER NOT NULL,
           section_heading TEXT NOT NULL,
           section_kind TEXT NOT NULL,
           body TEXT NOT NULL
         );

         CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
           chunk_id UNINDEXED,
           path UNINDEXED,
           title,
           aliases,
           section_heading,
           body,
           tags,
           repo,
           tokenize='porter unicode61',
           prefix='2 3'
         );

         CREATE TABLE IF NOT EXISTS edges (
           from_path TEXT NOT NULL REFERENCES docs(path) ON DELETE CASCADE,
           relation TEXT NOT NULL,
           to_target TEXT NOT NULL,
           to_target_norm TEXT NOT NULL,
           resolved_path TEXT
         );

         CREATE TABLE IF NOT EXISTS entity_aliases (
           alias_norm TEXT NOT NULL,
           alias_raw TEXT NOT NULL,
           path TEXT NOT NULL REFERENCES docs(path) ON DELETE CASCADE
         );

         CREATE INDEX IF NOT EXISTS idx_chunks_path ON chunks(path);
         CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_path);
         CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(to_target_norm);
         CREATE INDEX IF NOT EXISTS idx_edges_resolved ON edges(resolved_path);
         CREATE INDEX IF NOT EXISTS idx_aliases_norm ON entity_aliases(alias_norm);
         CREATE INDEX IF NOT EXISTS idx_docs_repo ON docs(repo);
         CREATE INDEX IF NOT EXISTS idx_docs_tier ON docs(tier);
         CREATE INDEX IF NOT EXISTS idx_docs_status ON docs(status);
         CREATE INDEX IF NOT EXISTS idx_docs_visibility ON docs(visibility);
         CREATE INDEX IF NOT EXISTS idx_docs_valid ON docs(valid_from, valid_until);",
    )
    .map_err(|e| format!("Failed initializing SQLite v2 schema: {e}"))?;

    if current_ver != SCHEMA_VERSION {
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| format!("Failed setting schema user_version: {e}"))?;
    }

    Ok(conn)
}

fn normalize_entity_key(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim_end_matches(".md")
        .trim_end_matches(".markdown")
        .trim_end_matches(".mdx");
    trimmed.to_ascii_lowercase()
}

fn path_stem_lower(doc_key: &str) -> String {
    let file_part = doc_key.rsplit('/').next().unwrap_or(doc_key);
    file_part
        .trim_end_matches(".av.md")
        .trim_end_matches(".markdown")
        .trim_end_matches(".mdx")
        .trim_end_matches(".fountain")
        .trim_end_matches(".md")
        .trim_end_matches(".txt")
        .to_ascii_lowercase()
}

fn upsert_indexed_doc(
    conn: &Connection,
    doc_key: &str,
    source_kind: &str,
    default_repo: Option<&str>,
    content: &str,
    mtime_ms: i64,
    size_bytes: i64,
) -> Result<(), String> {
    let meta = parse_markdown_meta(doc_key, content, source_kind);
    let title = meta.title.unwrap_or_else(|| doc_key.to_string());
    let title_lower = title.to_ascii_lowercase();
    let stem_lower = path_stem_lower(doc_key);
    let tier = infer_tier_from_path(doc_key, meta.tier);
    let status = meta.status.unwrap_or_else(|| "active".to_string());
    let trust = meta.trust.unwrap_or_else(|| "curated".to_string());
    let visibility = meta.visibility.unwrap_or_else(|| "shared".to_string());
    let repo = meta.repo.or_else(|| default_repo.map(|s| s.to_string()));
    let valid_from = meta
        .valid_from
        .or_else(|| meta.updated.clone())
        .or_else(|| Some(mtime_ms_to_date(mtime_ms)));
    let last_confirmed_at = meta
        .last_confirmed_at
        .or_else(|| meta.updated.clone())
        .or_else(|| valid_from.clone());
    let tags_str = meta.tags.join(" ");
    let aliases_str = meta.aliases.join(" | ");
    let word_count = content.split_whitespace().count() as i64;

    // Delete old rows first so cascading cleans chunks, edges, aliases cleanly
    conn.execute("DELETE FROM chunks_fts WHERE path = ?1", params![doc_key])
        .map_err(|e| format!("Failed clearing chunks_fts: {e}"))?;
    conn.execute("DELETE FROM docs WHERE path = ?1", params![doc_key])
        .map_err(|e| format!("Failed clearing docs row: {e}"))?;

    conn.execute(
        "INSERT INTO docs
         (path, stem_lower, title, title_lower, source_kind, repo, tier, status, trust, visibility,
          agent, source_origin, supersedes, superseded_by, valid_from, valid_until,
          last_confirmed_at, confirm_count, in_degree, tags, aliases, mtime_ms, size_bytes, word_count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, 0, ?19, ?20, ?21, ?22, ?23)",
        params![
            doc_key,
            stem_lower,
            title,
            title_lower,
            source_kind,
            repo,
            tier,
            status,
            trust,
            visibility,
            meta.agent,
            meta.source_origin,
            meta.supersedes,
            meta.superseded_by,
            valid_from,
            meta.valid_until,
            last_confirmed_at,
            meta.confirm_count,
            tags_str,
            aliases_str,
            mtime_ms,
            size_bytes,
            word_count
        ],
    )
    .map_err(|e| format!("Failed inserting docs row: {e}"))?;

    // Insert section-level chunks + FTS5 entries
    for sec in &meta.sections {
        conn.execute(
            "INSERT INTO chunks (path, section_idx, section_heading, section_kind, body)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![doc_key, sec.idx, sec.heading, sec.kind, sec.body],
        )
        .map_err(|e| format!("Failed inserting chunk: {e}"))?;
        let chunk_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO chunks_fts (chunk_id, path, title, aliases, section_heading, body, tags, repo)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                chunk_id,
                doc_key,
                title,
                aliases_str,
                sec.heading,
                sec.body,
                tags_str,
                repo.as_deref().unwrap_or("")
            ],
        )
        .map_err(|e| format!("Failed inserting chunks_fts: {e}"))?;
    }

    // Insert typed graph edges
    for (rel, target) in &meta.edges {
        let norm = normalize_entity_key(target);
        if norm.is_empty() {
            continue;
        }
        conn.execute(
            "INSERT INTO edges (from_path, relation, to_target, to_target_norm, resolved_path)
             VALUES (?1, ?2, ?3, ?4, NULL)",
            params![doc_key, rel, target, norm],
        )
        .map_err(|e| format!("Failed inserting edge: {e}"))?;
    }

    // Register canonical title, file stem, slug, and explicit YAML aliases in entity_aliases
    let mut alias_entries: Vec<(String, String)> = Vec::new();
    let mut push_alias = |raw: &str| {
        let norm = normalize_entity_key(raw);
        if norm.len() >= 2 && !alias_entries.iter().any(|(n, _)| n == &norm) {
            alias_entries.push((norm, raw.trim().to_string()));
        }
    };
    push_alias(&title);
    push_alias(&stem_lower);
    push_alias(&slugify(&title));
    for a in &meta.aliases {
        push_alias(a);
    }

    for (norm, raw) in alias_entries {
        conn.execute(
            "INSERT INTO entity_aliases (alias_norm, alias_raw, path) VALUES (?1, ?2, ?3)",
            params![norm, raw, doc_key],
        )
        .map_err(|e| format!("Failed inserting entity alias: {e}"))?;
    }

    Ok(())
}

/// Resolve edge targets to canonical doc paths and compute backlink in-degrees (PageRank lift).
fn resolve_graph_edges_and_degrees(conn: &Connection) -> Result<(), String> {
    let mut lookup: HashMap<String, String> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT path, stem_lower, title_lower FROM docs")
            .map_err(|e| format!("Prepare graph resolve docs failed: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("Query graph resolve docs failed: {e}"))?;
        for (path, stem, title) in rows.flatten() {
            let path_norm = normalize_entity_key(&path);
            lookup.insert(path_norm, path.clone());
            lookup.entry(stem).or_insert_with(|| path.clone());
            lookup.entry(title).or_insert_with(|| path.clone());
        }
    }
    {
        let mut stmt = conn
            .prepare("SELECT alias_norm, path FROM entity_aliases")
            .map_err(|e| format!("Prepare alias resolve failed: {e}"))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| format!("Query alias resolve failed: {e}"))?;
        for (alias_norm, path) in rows.flatten() {
            lookup.entry(alias_norm).or_insert(path);
        }
    }

    let edges_to_update: Vec<(i64, String)> = {
        let mut stmt = conn
            .prepare("SELECT rowid, to_target_norm FROM edges")
            .map_err(|e| format!("Prepare edges scan failed: {e}"))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| format!("Query edges scan failed: {e}"))?;
        rows.flatten()
            .filter_map(|(rowid, norm)| {
                let resolved = lookup.get(&norm).cloned().or_else(|| {
                    let tail = norm.rsplit('/').next().unwrap_or(&norm);
                    lookup.get(tail).cloned()
                });
                resolved.map(|p| (rowid, p))
            })
            .collect()
    };

    {
        let mut upd = conn
            .prepare("UPDATE edges SET resolved_path = ?1 WHERE rowid = ?2")
            .map_err(|e| format!("Prepare edge update failed: {e}"))?;
        for (rowid, resolved) in &edges_to_update {
            let _ = upd.execute(params![resolved, rowid]);
        }
    }

    conn.execute("UPDATE docs SET in_degree = 0", [])
        .map_err(|e| format!("Reset in_degree failed: {e}"))?;
    conn.execute(
        "UPDATE docs
         SET in_degree = (
           SELECT COUNT(DISTINCT from_path)
           FROM edges
           WHERE edges.resolved_path = docs.path AND edges.from_path != docs.path
         )",
        [],
    )
    .map_err(|e| format!("Compute in_degree failed: {e}"))?;

    Ok(())
}

pub fn sync_index(root: &Path, force_rebuild: bool) -> Result<usize, String> {
    if force_rebuild {
        let _ = fs::remove_file(db_path(root));
        let _ = fs::remove_file(db_path(root).with_extension("db-wal"));
        let _ = fs::remove_file(db_path(root).with_extension("db-shm"));
    }
    let mut conn = open_index_db(root)?;

    let mut existing: HashMap<String, (i64, i64)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT path, mtime_ms, size_bytes FROM docs")
            .map_err(|e| format!("Prepare existing docs failed: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))
            })
            .map_err(|e| format!("Query existing docs failed: {e}"))?;
        for row in rows.flatten() {
            existing.insert(row.0, (row.1, row.2));
        }
    }

    let mut seen_keys: HashSet<String> = HashSet::new();
    let mut changed = false;

    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed starting SQLite transaction: {e}"))?;

    // 1. Index workspace Markdown / Fountain / Memory files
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
        if !entry.file_type().is_file() || !is_indexable_workspace_file(entry.path()) {
            continue;
        }
        let Ok(rel_path) = entry.path().strip_prefix(root) else {
            continue;
        };
        let rel = rel_path.to_string_lossy().replace('\\', "/");
        if rel.starts_with("Templates/") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let size = meta.len() as i64;
        if size > 512_000 {
            continue;
        }
        let mtime = file_mtime_ms(&meta);
        seen_keys.insert(rel.clone());

        if existing.get(&rel) == Some(&(mtime, size)) {
            continue;
        }
        if let Ok(content) = fs::read_to_string(entry.path()) {
            let source_kind = if rel.starts_with("Memory/") {
                "memory"
            } else {
                "human"
            };
            let inferred_repo = rel
                .strip_prefix("Memory/repos/")
                .and_then(|rest| rest.split('/').next())
                .map(|s| s.replace("--", "/"));
            upsert_indexed_doc(
                &tx,
                &rel,
                source_kind,
                inferred_repo.as_deref(),
                &content,
                mtime,
                size,
            )?;
            changed = true;
        }
    }

    // 2. Index high-signal docs from linked repositories (local checkouts or GitHub cache)
    let repos = load_linked_repos(root);
    for repo in &repos {
        let repo_label = repo.github_slug.as_deref().unwrap_or(&repo.name);
        let scan_root = repo
            .local_path
            .as_deref()
            .map(PathBuf::from)
            .filter(|p| p.exists())
            .unwrap_or_else(|| repo_cache_dir(root, &repo.slug));

        if !scan_root.exists() {
            continue;
        }
        for entry in WalkDir::new(&scan_root)
            .max_depth(5)
            .into_iter()
            .filter_entry(|e| {
                if e.depth() == 0 {
                    return true;
                }
                let name = e.file_name().to_string_lossy();
                if name == ".github" || name == ".cursor" {
                    return true;
                }
                !is_ignored_dir(&name)
            })
            .flatten()
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let Ok(rel_path) = entry.path().strip_prefix(&scan_root) else {
                continue;
            };
            let rel = rel_path.to_string_lossy().replace('\\', "/");
            if !is_high_signal_repo_doc(&rel) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let size = meta.len() as i64;
            if size > 300_000 {
                continue;
            }
            let mtime = file_mtime_ms(&meta);
            let doc_key = format!("repo::{}/{}", repo.slug, rel);
            seen_keys.insert(doc_key.clone());

            if existing.get(&doc_key) == Some(&(mtime, size)) {
                continue;
            }
            if let Ok(content) = fs::read_to_string(entry.path()) {
                upsert_indexed_doc(
                    &tx,
                    &doc_key,
                    "repo",
                    Some(repo_label),
                    &content,
                    mtime,
                    size,
                )?;
                changed = true;
            }
        }
    }

    // 3. Remove deleted entries
    for stale_key in existing.keys() {
        if !seen_keys.contains(stale_key) {
            let _ = tx.execute("DELETE FROM chunks_fts WHERE path = ?1", params![stale_key]);
            let _ = tx.execute("DELETE FROM docs WHERE path = ?1", params![stale_key]);
            changed = true;
        }
    }

    if changed || force_rebuild {
        resolve_graph_edges_and_degrees(&tx)?;
    }

    tx.commit()
        .map_err(|e| format!("Failed committing SQLite index transaction: {e}"))?;

    Ok(seen_keys.len())
}

// ── 4-Strategy Reciprocal Rank Fusion (RRF) Retrieval Engine ─────────────────

fn extract_query_tokens(raw: &str) -> Vec<String> {
    raw.split_whitespace()
        .map(|tok| {
            tok.chars()
                .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
                .collect::<String>()
        })
        .filter(|t| t.len() >= 2)
        .collect()
}

fn build_fts_query(tokens: &[String], use_or: bool) -> String {
    if tokens.is_empty() {
        return String::new();
    }
    let joiner = if use_or { " OR " } else { " " };
    tokens
        .iter()
        .map(|t| format!("\"{}\"*", t.replace('"', "")))
        .collect::<Vec<_>>()
        .join(joiner)
}

fn token_set(text: &str) -> HashSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 3)
        .map(|w| w.to_ascii_lowercase())
        .collect()
}

fn jaccard_similarity(a: &HashSet<String>, b: &HashSet<String>) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let inter = a.intersection(b).count() as f64;
    let union = a.union(b).count() as f64;
    if union == 0.0 { 0.0 } else { inter / union }
}

fn passes_temporal_window(
    valid_from: Option<&str>,
    valid_until: Option<&str>,
    as_of: Option<&str>,
    since: Option<&str>,
    until: Option<&str>,
) -> bool {
    if let Some(target_date) = as_of {
        // Bi-temporal point-in-time cutoff: zero future leakage!
        if let Some(vf) = valid_from {
            if vf > target_date {
                return false;
            }
        }
        if let Some(vu) = valid_until {
            if vu < target_date {
                return false;
            }
        }
    }
    if let Some(s) = since {
        if let Some(vf) = valid_from {
            if vf < s {
                return false;
            }
        }
    }
    if let Some(u) = until {
        if let Some(vf) = valid_from {
            if vf > u {
                return false;
            }
        }
    }
    true
}

#[derive(Clone)]
struct DocRow {
    path: String,
    title: String,
    source_kind: String,
    repo: Option<String>,
    tier: String,
    status: String,
    trust: String,
    visibility: String,
    valid_from: Option<String>,
    valid_until: Option<String>,
    last_confirmed_at: Option<String>,
    confirm_count: i64,
    in_degree: i64,
    tags: String,
}

fn load_doc_row(conn: &Connection, path: &str) -> Option<DocRow> {
    conn.query_row(
        "SELECT path, title, source_kind, repo, tier, status, trust, visibility,
                valid_from, valid_until, last_confirmed_at, confirm_count,
                in_degree, tags
         FROM docs WHERE path = ?1",
        params![path],
        |r| {
            Ok(DocRow {
                path: r.get(0)?,
                title: r.get(1)?,
                source_kind: r.get(2)?,
                repo: r.get(3)?,
                tier: r.get(4)?,
                status: r.get(5)?,
                trust: r.get(6)?,
                visibility: r.get(7)?,
                valid_from: r.get(8)?,
                valid_until: r.get(9)?,
                last_confirmed_at: r.get(10)?,
                confirm_count: r.get(11)?,
                in_degree: r.get(12)?,
                tags: r.get(13)?,
            })
        },
    )
    .ok()
}

/// Follow `superseded_by` chain to the latest active replacement (GBrain +44.4 pp correction follow!).
fn follow_supersession_to_active(conn: &Connection, start_path: &str) -> Option<String> {
    let mut current = start_path.to_string();
    let mut visited = HashSet::new();
    visited.insert(current.clone());

    for _ in 0..6 {
        let next_target: Option<String> = conn
            .query_row(
                "SELECT superseded_by FROM docs WHERE path = ?1",
                params![&current],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        let Some(target) = next_target else {
            break;
        };
        let norm = normalize_entity_key(&target);
        // Resolve via edges or entity_aliases or exact path
        let resolved: Option<String> = conn
            .query_row(
                "SELECT resolved_path FROM edges
                 WHERE from_path = ?1 AND relation = 'superseded_by' AND resolved_path IS NOT NULL
                 LIMIT 1",
                params![&current],
                |r| r.get(0),
            )
            .ok()
            .flatten()
            .or_else(|| {
                conn.query_row(
                    "SELECT path FROM entity_aliases WHERE alias_norm = ?1 LIMIT 1",
                    params![&norm],
                    |r| r.get(0),
                )
                .ok()
            })
            .or_else(|| {
                conn.query_row(
                    "SELECT path FROM docs WHERE lower(path) = ?1 OR stem_lower = ?1 LIMIT 1",
                    params![&norm],
                    |r| r.get(0),
                )
                .ok()
            });

        let Some(next_path) = resolved else {
            break;
        };
        if !visited.insert(next_path.clone()) {
            break;
        }
        current = next_path;
        let status: Option<String> = conn
            .query_row(
                "SELECT status FROM docs WHERE path = ?1",
                params![&current],
                |r| r.get(0),
            )
            .ok();
        if status.as_deref() != Some("superseded") {
            return Some(current);
        }
    }
    None
}

fn first_compiled_truth_snippet(conn: &Connection, path: &str) -> (Option<String>, String) {
    conn.query_row(
        "SELECT section_heading, body FROM chunks
         WHERE path = ?1
         ORDER BY CASE section_kind WHEN 'compiled_truth' THEN 0 WHEN 'section' THEN 1 ELSE 2 END, section_idx ASC
         LIMIT 1",
        params![path],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    )
    .map(|(h, b)| {
        let heading = if h.is_empty() { None } else { Some(h) };
        let excerpt: String = b.replace('\n', " ").chars().take(260).collect();
        (heading, excerpt)
    })
    .unwrap_or((None, String::new()))
}

fn passes_filters(
    doc: &DocRow,
    scope: &str,
    tier_filter: Option<&str>,
    repo_filter: Option<&str>,
    include_private: bool,
    as_of: Option<&str>,
    since: Option<&str>,
    until: Option<&str>,
) -> bool {
    if !include_private && doc.visibility == "private" {
        return false;
    }
    if !passes_temporal_window(
        doc.valid_from.as_deref(),
        doc.valid_until.as_deref(),
        as_of,
        since,
        until,
    ) {
        return false;
    }
    if scope == "memory" && doc.source_kind != "memory" {
        return false;
    }
    if scope == "human" && doc.source_kind != "human" {
        return false;
    }
    if scope == "repos" && doc.source_kind != "repo" && doc.tier != "repo" {
        return false;
    }
    if let Some(tf) = tier_filter {
        if !tf.is_empty() && doc.tier != tf {
            return false;
        }
    }
    if let Some(rf) = repo_filter {
        if !rf.is_empty() {
            let matches_repo = doc
                .repo
                .as_deref()
                .map(|r| r.to_ascii_lowercase().contains(rf))
                .unwrap_or(false)
                || doc.path.to_ascii_lowercase().contains(&rf.replace('/', "--"));
            if !matches_repo {
                return false;
            }
        }
    }
    true
}

fn recency_and_confirmation_multiplier(doc: &DocRow) -> f64 {
    // Smooth confirmation + freshness boost (fixes Mem0 OSS missing recency & GBrain 90-day drift)
    let confirm_boost = 1.0 + ((doc.confirm_count.max(1) as f64).ln() * 0.12).min(0.35);
    let backlink_boost = 1.0 + ((doc.in_degree.max(0) as f64 + 1.0).ln() * 0.08).min(0.25);
    let trust_mult = match doc.trust.as_str() {
        "authored" => 1.12,
        "curated" => 1.08,
        "agent" => 1.0,
        "external" => 0.92,
        "untrusted" => 0.72,
        _ => 1.0,
    };
    let recency_mult = doc
        .last_confirmed_at
        .as_deref()
        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
        .map(|date| {
            let today = Utc::now().date_naive();
            let age_days = (today - date).num_days().max(0) as f64;
            // Gentle 180-day half-life decay floor at 0.85 so evergreen knowledge never vanishes
            0.85 + 0.15 * (-age_days / 180.0).exp()
        })
        .unwrap_or(1.0);

    confirm_boost * backlink_boost * trust_mult * recency_mult
}

#[derive(Clone)]
struct RrfCandidate {
    path: String,
    section: Option<String>,
    snippet: String,
    rrf_score: f64,
    matched_by: HashSet<String>,
    superseded_from: Option<String>,
    raw_bm25: Option<f64>,
}

pub fn search_memory(root: &Path, query_req: &MemorySearchQuery) -> Result<Vec<MemorySearchHit>, String> {
    let _ = sync_index(root, false)?;
    let conn = open_index_db(root)?;

    let tokens = extract_query_tokens(&query_req.query);
    if tokens.is_empty() {
        return Ok(Vec::new());
    }

    let limit = query_req.limit.unwrap_or(10).clamp(1, 30);
    let scope = query_req.scope.as_deref().unwrap_or("all");
    let tier_filter = query_req.tier.as_deref().map(|s| s.to_ascii_lowercase());
    let repo_filter = query_req.repo.as_deref().map(|s| s.to_ascii_lowercase());
    let as_of = query_req.as_of.as_deref().and_then(normalize_date);
    let since = query_req.since.as_deref().and_then(normalize_date);
    let until = query_req.until.as_deref().and_then(normalize_date);
    // When performing a historical point-in-time `as_of` query, include superseded records that were valid on `as_of`
    let allow_superseded = query_req.include_superseded || as_of.is_some();

    let mut candidates: HashMap<(String, String), RrfCandidate> = HashMap::new();
    let mut seed_paths: Vec<String> = Vec::new();
    let rrf_k = 60.0_f64;

    // ── Strategy 1: Weighted Section-Level BM25 (FTS5 Porter + Prefix) ───────
    // Columns: chunk_id(UNINDEXED), path(UNINDEXED), title(4.0), aliases(3.5), section_heading(2.5), body(1.2), tags(2.0), repo(1.5)
    let mut bm25_rows: Vec<(String, String, String, String, f64)> = Vec::new();
    for use_or in [false, true] {
        if use_or && bm25_rows.len() >= 6 {
            break;
        }
        let fts_q = build_fts_query(&tokens, use_or);
        if fts_q.is_empty() {
            continue;
        }
        let Ok(mut stmt) = conn.prepare(
            "SELECT c.path, c.section_heading, c.section_kind,
                    snippet(chunks_fts, 5, '[', ']', '…', 26) as snip,
                    bm25(chunks_fts, 0.0, 0.0, 4.0, 3.5, 2.5, 1.2, 2.0, 1.5) as rank
             FROM chunks_fts
             JOIN chunks c ON c.id = chunks_fts.chunk_id
             WHERE chunks_fts MATCH ?1
             ORDER BY rank ASC
             LIMIT 60",
        ) else {
            continue;
        };
        if let Ok(rows) = stmt.query_map(params![fts_q], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, f64>(4)?,
            ))
        }) {
            for row in rows.flatten() {
                if !bm25_rows.iter().any(|r| r.0 == row.0 && r.1 == row.1) {
                    bm25_rows.push(row);
                }
            }
        };
    }

    let mut bm25_rank = 0usize;
    for (path, section_heading, section_kind, snippet, rank) in bm25_rows {
        let Some(doc) = load_doc_row(&conn, &path) else {
            continue;
        };
        // Supersession Auto-Follow: if query matched a superseded note and caller wants active truth,
        // automatically follow `superseded_by` to the active replacement (+44.4 pp GBrain gain!)
        if doc.status == "superseded" && !allow_superseded {
            if let Some(replacement_path) = follow_supersession_to_active(&conn, &path) {
                if let Some(rep_doc) = load_doc_row(&conn, &replacement_path) {
                    if passes_filters(
                        &rep_doc,
                        scope,
                        tier_filter.as_deref(),
                        repo_filter.as_deref(),
                        query_req.include_private,
                        as_of.as_deref(),
                        since.as_deref(),
                        until.as_deref(),
                    ) {
                        bm25_rank += 1;
                        let (rep_sec, rep_snip) =
                            first_compiled_truth_snippet(&conn, &replacement_path);
                        let key = (
                            replacement_path.clone(),
                            rep_sec.clone().unwrap_or_default(),
                        );
                        let entry = candidates.entry(key).or_insert_with(|| RrfCandidate {
                            path: replacement_path.clone(),
                            section: rep_sec,
                            snippet: rep_snip,
                            rrf_score: 0.0,
                            matched_by: HashSet::new(),
                            superseded_from: Some(path.clone()),
                            raw_bm25: Some(-rank),
                        });
                        entry.rrf_score += 1.15 / (rrf_k + bm25_rank as f64);
                        entry.matched_by.insert("supersession_follow".to_string());
                        if entry.superseded_from.is_none() {
                            entry.superseded_from = Some(path.clone());
                        }
                        if !seed_paths.contains(&replacement_path) {
                            seed_paths.push(replacement_path);
                        }
                    }
                }
            }
            continue;
        }

        if !passes_filters(
            &doc,
            scope,
            tier_filter.as_deref(),
            repo_filter.as_deref(),
            query_req.include_private,
            as_of.as_deref(),
            since.as_deref(),
            until.as_deref(),
        ) {
            continue;
        }

        bm25_rank += 1;
        // Weight Compiled Truth sections higher than append-only timeline logs (GBrain pattern)
        let section_weight = match section_kind.as_str() {
            "compiled_truth" => 1.25,
            "timeline" => 0.85,
            _ => 1.0,
        };
        let key = (path.clone(), section_heading.clone());
        let entry = candidates.entry(key).or_insert_with(|| RrfCandidate {
            path: path.clone(),
            section: if section_heading.is_empty() {
                None
            } else {
                Some(section_heading.clone())
            },
            snippet: snippet.replace('\n', " "),
            rrf_score: 0.0,
            matched_by: HashSet::new(),
            superseded_from: None,
            raw_bm25: Some(-rank),
        });
        entry.rrf_score += section_weight / (rrf_k + bm25_rank as f64);
        entry.matched_by.insert("bm25".to_string());
        if !seed_paths.contains(&path) && seed_paths.len() < 8 {
            seed_paths.push(path);
        }
    }

    // ── Strategy 2: Entity & Alias Resolution (fixes renamed-entity -7.7 pp blind spot) ──
    let mut alias_hits: Vec<String> = Vec::new();
    let full_query_norm = normalize_entity_key(&query_req.query);
    let mut alias_needles: Vec<String> = Vec::new();
    if full_query_norm.len() >= 2 {
        alias_needles.push(full_query_norm);
    }
    for tok in &tokens {
        let lower = tok.to_ascii_lowercase();
        if lower.len() >= 3 && !alias_needles.contains(&lower) {
            alias_needles.push(lower);
        }
    }

    if let Ok(mut stmt) = conn.prepare(
        "SELECT DISTINCT path FROM entity_aliases
         WHERE alias_norm = ?1 OR alias_norm LIKE ?2
         LIMIT 12",
    ) {
        for needle in &alias_needles {
            let pattern = format!("%{needle}%");
            if let Ok(rows) = stmt.query_map(params![needle, pattern], |r| r.get::<_, String>(0)) {
                for p in rows.flatten() {
                    if !alias_hits.contains(&p) {
                        alias_hits.push(p);
                    }
                }
            }
        }
    }

    let mut alias_rank = 0usize;
    for path in alias_hits {
        let Some(doc) = load_doc_row(&conn, &path) else {
            continue;
        };
        if doc.status == "superseded" && !allow_superseded {
            continue;
        }
        if !passes_filters(
            &doc,
            scope,
            tier_filter.as_deref(),
            repo_filter.as_deref(),
            query_req.include_private,
            as_of.as_deref(),
            since.as_deref(),
            until.as_deref(),
        ) {
            continue;
        }
        alias_rank += 1;
        let (sec, snip) = first_compiled_truth_snippet(&conn, &path);
        let key = (path.clone(), sec.clone().unwrap_or_default());
        let entry = candidates.entry(key).or_insert_with(|| RrfCandidate {
            path: path.clone(),
            section: sec,
            snippet: snip,
            rrf_score: 0.0,
            matched_by: HashSet::new(),
            superseded_from: None,
            raw_bm25: None,
        });
        entry.rrf_score += 0.95 / (rrf_k + alias_rank as f64);
        entry.matched_by.insert("alias".to_string());
        if !seed_paths.contains(&path) && seed_paths.len() < 10 {
            seed_paths.push(path);
        }
    }

    // ── Strategy 3: Multi-Hop Typed Knowledge Graph Traversal (up to 2 hops) ──
    let mut graph_neighbors: Vec<(String, usize)> = Vec::new(); // (path, hop_distance)
    let mut visited_graph: HashSet<String> = seed_paths.iter().cloned().collect();
    let mut frontier: Vec<String> = seed_paths.clone();

    for hop in 1..=2 {
        let mut next_frontier: Vec<String> = Vec::new();
        for node in &frontier {
            // Outgoing resolved edges
            if let Ok(mut stmt) = conn.prepare(
                "SELECT DISTINCT resolved_path FROM edges
                 WHERE from_path = ?1 AND resolved_path IS NOT NULL
                 LIMIT 10",
            ) {
                if let Ok(rows) = stmt.query_map(params![node], |r| r.get::<_, String>(0)) {
                    for target in rows.flatten() {
                        if visited_graph.insert(target.clone()) {
                            graph_neighbors.push((target.clone(), hop));
                            next_frontier.push(target);
                        }
                    }
                }
            }
            // Incoming backlink edges
            if let Ok(mut stmt) = conn.prepare(
                "SELECT DISTINCT from_path FROM edges
                 WHERE resolved_path = ?1
                 LIMIT 10",
            ) {
                if let Ok(rows) = stmt.query_map(params![node], |r| r.get::<_, String>(0)) {
                    for src in rows.flatten() {
                        if visited_graph.insert(src.clone()) {
                            graph_neighbors.push((src.clone(), hop));
                            next_frontier.push(src);
                        }
                    }
                }
            }
        }
        frontier = next_frontier;
        if frontier.is_empty() || graph_neighbors.len() >= 20 {
            break;
        }
    }

    let mut graph_rank = 0usize;
    for (neighbor_path, hop) in graph_neighbors {
        let Some(doc) = load_doc_row(&conn, &neighbor_path) else {
            continue;
        };
        if doc.status == "superseded" && !allow_superseded {
            continue;
        }
        if !passes_filters(
            &doc,
            scope,
            tier_filter.as_deref(),
            repo_filter.as_deref(),
            query_req.include_private,
            as_of.as_deref(),
            since.as_deref(),
            until.as_deref(),
        ) {
            continue;
        }
        graph_rank += 1;
        let hop_weight = if hop == 1 { 0.65 } else { 0.35 };
        let (sec, snip) = first_compiled_truth_snippet(&conn, &neighbor_path);
        let key = (neighbor_path.clone(), sec.clone().unwrap_or_default());
        let entry = candidates.entry(key).or_insert_with(|| RrfCandidate {
            path: neighbor_path.clone(),
            section: sec,
            snippet: snip,
            rrf_score: 0.0,
            matched_by: HashSet::new(),
            superseded_from: None,
            raw_bm25: None,
        });
        entry.rrf_score += hop_weight / (rrf_k + graph_rank as f64);
        entry.matched_by.insert(format!("graph_{hop}hop"));
    }

    // ── Strategy 4: Bi-Temporal Recency + Confirmation + Trust Reranking ─────
    let mut scored: Vec<(f64, RrfCandidate, DocRow)> = Vec::new();
    for (_, mut cand) in candidates {
        let Some(doc) = load_doc_row(&conn, &cand.path) else {
            continue;
        };
        let mult = recency_and_confirmation_multiplier(&doc);
        if as_of.is_some() || since.is_some() || until.is_some() {
            cand.matched_by.insert("temporal".to_string());
        }
        let final_score = cand.rrf_score * mult * 100.0;
        scored.push((final_score, cand, doc));
    }

    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.2.path.cmp(&b.2.path))
    });

    // ── Source Diversity Cap (max 2 chunks/doc) + Jaccard Dedup (>0.85) ──────
    let mut per_doc_count: HashMap<String, usize> = HashMap::new();
    let mut accepted_token_sets: Vec<HashSet<String>> = Vec::new();
    let mut hits: Vec<MemorySearchHit> = Vec::new();

    for (final_score, cand, doc) in scored {
        let count = per_doc_count.entry(doc.path.clone()).or_insert(0);
        if *count >= 2 {
            continue;
        }
        let cur_tokens = token_set(&cand.snippet);
        if accepted_token_sets
            .iter()
            .any(|prev| jaccard_similarity(prev, &cur_tokens) > 0.85)
        {
            continue;
        }
        *count += 1;
        accepted_token_sets.push(cur_tokens);

        // Fetch typed outgoing edges for 1-hop context hints
        let mut related_links = Vec::new();
        if let Ok(mut lstmt) = conn.prepare(
            "SELECT DISTINCT to_target FROM edges WHERE from_path = ?1 LIMIT 6",
        ) {
            if let Ok(lrows) = lstmt.query_map(params![&doc.path], |r| r.get::<_, String>(0)) {
                for l in lrows.flatten() {
                    related_links.push(l);
                }
            }
        }

        let mut matched_by: Vec<String> = cand.matched_by.into_iter().collect();
        matched_by.sort();

        // Calibrated relevance confidence signal (vstash / MemX pattern)
        let confidence = if matched_by.len() >= 2
            || cand.raw_bm25.map(|b| b > 3.0).unwrap_or(false)
            || matched_by.iter().any(|m| m == "supersession_follow")
        {
            "high".to_string()
        } else if matched_by.iter().any(|m| m == "bm25" || m == "alias") {
            "medium".to_string()
        } else {
            "low".to_string()
        };

        let tags: Vec<String> = doc
            .tags
            .split_whitespace()
            .map(|s| s.to_string())
            .collect();

        hits.push(MemorySearchHit {
            path: doc.path,
            title: doc.title,
            section: cand.section,
            source_kind: doc.source_kind,
            repo: doc.repo,
            tier: doc.tier,
            status: doc.status,
            trust: doc.trust,
            visibility: doc.visibility,
            confirm_count: doc.confirm_count,
            valid_from: doc.valid_from,
            valid_until: doc.valid_until,
            superseded_from: cand.superseded_from,
            tags,
            snippet: cand.snippet,
            related_links,
            matched_by,
            confidence,
            score: (final_score * 100.0).round() / 100.0,
        });

        if hits.len() >= limit {
            break;
        }
    }

    Ok(hits)
}

// ── Provenance & Graph Lineage Trace (`memory_trace`) ────────────────────────

pub fn trace_memory(root: &Path, target: &str) -> Result<MemoryTraceBundle, String> {
    let _ = sync_index(root, false)?;
    let conn = open_index_db(root)?;

    let clean = target.trim().trim_start_matches('/');
    let norm = normalize_entity_key(clean);

    let resolved_path: String = conn
        .query_row("SELECT path FROM docs WHERE path = ?1", params![clean], |r| {
            r.get(0)
        })
        .or_else(|_| {
            conn.query_row(
                "SELECT path FROM entity_aliases WHERE alias_norm = ?1 LIMIT 1",
                params![&norm],
                |r| r.get(0),
            )
        })
        .or_else(|_| {
            conn.query_row(
                "SELECT path FROM docs WHERE stem_lower = ?1 OR title_lower = ?1 LIMIT 1",
                params![&norm],
                |r| r.get(0),
            )
        })
        .map_err(|_| format!("No memory or entity matched '{target}'."))?;

    let row = conn
        .query_row(
            "SELECT path, title, tier, status, trust, visibility, agent, source_origin, repo,
                    valid_from, valid_until, last_confirmed_at, confirm_count, aliases
             FROM docs WHERE path = ?1",
            params![&resolved_path],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, Option<String>>(9)?,
                    r.get::<_, Option<String>>(10)?,
                    r.get::<_, Option<String>>(11)?,
                    r.get::<_, i64>(12)?,
                    r.get::<_, String>(13)?,
                ))
            },
        )
        .map_err(|e| format!("Failed reading traced doc: {e}"))?;

    let mut outgoing_edges = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT from_path, relation, to_target, resolved_path FROM edges WHERE from_path = ?1 LIMIT 30",
    ) {
        if let Ok(rows) = stmt.query_map(params![&resolved_path], |r| {
            Ok(GraphEdgeView {
                from_path: r.get(0)?,
                relation: r.get(1)?,
                to_target: r.get(2)?,
                resolved_path: r.get(3)?,
            })
        }) {
            outgoing_edges.extend(rows.flatten());
        }
    }

    let mut incoming_edges = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT from_path, relation, to_target, resolved_path FROM edges WHERE resolved_path = ?1 LIMIT 30",
    ) {
        if let Ok(rows) = stmt.query_map(params![&resolved_path], |r| {
            Ok(GraphEdgeView {
                from_path: r.get(0)?,
                relation: r.get(1)?,
                to_target: r.get(2)?,
                resolved_path: r.get(3)?,
            })
        }) {
            incoming_edges.extend(rows.flatten());
        }
    }

    // Walk backward `supersedes` chain
    let mut supersedes_chain = Vec::new();
    let mut cur = resolved_path.clone();
    let mut seen = HashSet::new();
    seen.insert(cur.clone());
    for _ in 0..8 {
        let prev: Option<String> = conn
            .query_row(
                "SELECT COALESCE(
                   (SELECT resolved_path FROM edges WHERE from_path = ?1 AND relation = 'supersedes' AND resolved_path IS NOT NULL LIMIT 1),
                   (SELECT supersedes FROM docs WHERE path = ?1)
                 )",
                params![&cur],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        let Some(p) = prev else { break };
        if !seen.insert(p.clone()) {
            break;
        }
        supersedes_chain.push(p.clone());
        cur = p;
    }

    // Walk forward `superseded_by` chain
    let mut superseded_by_chain = Vec::new();
    let mut cur_fwd = resolved_path.clone();
    let mut seen_fwd = HashSet::new();
    seen_fwd.insert(cur_fwd.clone());
    for _ in 0..8 {
        let next: Option<String> = conn
            .query_row(
                "SELECT COALESCE(
                   (SELECT resolved_path FROM edges WHERE from_path = ?1 AND relation = 'superseded_by' AND resolved_path IS NOT NULL LIMIT 1),
                   (SELECT superseded_by FROM docs WHERE path = ?1)
                 )",
                params![&cur_fwd],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        let Some(n) = next else { break };
        if !seen_fwd.insert(n.clone()) {
            break;
        }
        superseded_by_chain.push(n.clone());
        cur_fwd = n;
    }

    let aliases: Vec<String> = row
        .13
        .split('|')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    Ok(MemoryTraceBundle {
        path: row.0,
        title: row.1,
        tier: row.2,
        status: row.3,
        trust: row.4,
        visibility: row.5,
        agent: row.6,
        source_origin: row.7,
        repo: row.8,
        valid_from: row.9,
        valid_until: row.10,
        last_confirmed_at: row.11,
        confirm_count: row.12,
        aliases,
        supersedes_chain,
        superseded_by_chain,
        outgoing_edges,
        incoming_edges,
    })
}

// ── Agent Memory Space Operations ────────────────────────────────────────────

pub fn init_memory_space(root: &Path) -> Result<MemoryHubStatus, String> {
    let mem_root = root.join(MEMORY_DIR);
    for sub in ["core", "knowledge", "handoffs", "repos"] {
        fs::create_dir_all(mem_root.join(sub))
            .map_err(|e| format!("Failed creating Memory/{sub}: {e}"))?;
    }

    let today = Utc::now().format("%Y-%m-%d").to_string();
    let profile_path = mem_root.join("core/profile.md");
    if !profile_path.exists() {
        let starter = format!(
            "---\ntier: core\nstatus: active\ntrust: authored\nvisibility: shared\nvalid_from: {today}\nupdated: {today}\nlast_confirmed_at: {today}\nconfirm_count: 1\ntags: [core, profile]\n---\n\n# Core Profile\n\nKeep this file concise (<500 words). Connected MCP agents load `Memory/core/` first at the start of a session.\n\n- **Role & Focus:** \n- **Working Style:** Local-first, concise, high signal.\n- **Preferences:** \n"
        );
        fs::write(&profile_path, starter)
            .map_err(|e| format!("Failed writing Memory/core/profile.md: {e}"))?;
    }

    let focus_path = mem_root.join("core/active-focus.md");
    if !focus_path.exists() {
        let starter = format!(
            "---\ntier: core\nstatus: active\ntrust: authored\nvisibility: shared\nvalid_from: {today}\nupdated: {today}\nlast_confirmed_at: {today}\nconfirm_count: 1\ntags: [core, goals]\n---\n\n# Active Focus\n\nCurrent priorities across projects and repositories.\n\n- [ ] \n"
        );
        fs::write(&focus_path, starter)
            .map_err(|e| format!("Failed writing Memory/core/active-focus.md: {e}"))?;
    }

    let _ = sync_index(root, false)?;
    get_memory_hub_status(root)
}

pub fn get_memory_hub_status(root: &Path) -> Result<MemoryHubStatus, String> {
    let mem_root = root.join(MEMORY_DIR);
    let initialized = mem_root.join("core").exists();

    let mut memory_doc_count = 0usize;
    let mut core_doc_count = 0usize;
    let mut handoff_count = 0usize;

    if mem_root.exists() {
        for entry in WalkDir::new(&mem_root).max_depth(5).into_iter().flatten() {
            if entry.file_type().is_file() && is_indexable_workspace_file(entry.path()) {
                memory_doc_count += 1;
                if let Ok(rel) = entry.path().strip_prefix(&mem_root) {
                    let s = rel.to_string_lossy().replace('\\', "/");
                    if s.starts_with("core/") {
                        core_doc_count += 1;
                    } else if s.starts_with("handoffs/") {
                        handoff_count += 1;
                    }
                }
            }
        }
    }

    let db_file = db_path(root);
    let index_size_bytes = fs::metadata(&db_file).map(|m| m.len()).unwrap_or(0);
    let (indexed_doc_count, indexed_chunk_count, graph_edge_count) = if db_file.exists() {
        open_index_db(root)
            .ok()
            .map(|conn| {
                let d = conn
                    .query_row("SELECT COUNT(*) FROM docs", [], |r| r.get::<_, i64>(0))
                    .unwrap_or(0) as usize;
                let c = conn
                    .query_row("SELECT COUNT(*) FROM chunks", [], |r| r.get::<_, i64>(0))
                    .unwrap_or(0) as usize;
                let e = conn
                    .query_row("SELECT COUNT(*) FROM edges", [], |r| r.get::<_, i64>(0))
                    .unwrap_or(0) as usize;
                (d, c, e)
            })
            .unwrap_or((0, 0, 0))
    } else {
        (0, 0, 0)
    };

    let repos = load_linked_repos(root);
    Ok(MemoryHubStatus {
        initialized,
        memory_doc_count,
        core_doc_count,
        handoff_count,
        indexed_doc_count,
        indexed_chunk_count,
        graph_edge_count,
        schema_version: SCHEMA_VERSION,
        linked_repo_count: repos.len(),
        index_size_bytes,
        repos,
    })
}

pub fn get_core_memory(root: &Path) -> Result<CoreMemoryBundle, String> {
    let core_dir = root.join(MEMORY_DIR).join("core");
    let initialized = core_dir.exists();
    let mut core_blocks = Vec::new();

    if core_dir.exists() {
        let mut files: Vec<PathBuf> = fs::read_dir(&core_dir)
            .map_err(|e| format!("Failed reading Memory/core: {e}"))?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_file() && is_indexable_workspace_file(p))
            .collect();
        files.sort();
        for f in files.into_iter().take(12) {
            if let Ok(content) = fs::read_to_string(&f) {
                let rel = f
                    .strip_prefix(root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_default();
                let meta = parse_markdown_meta(&rel, &content, "memory");
                // Enforce visibility: private boundary (0/120 canary leaks!)
                if meta.visibility.as_deref() == Some("private") {
                    continue;
                }
                let title = meta.title.unwrap_or_else(|| {
                    f.file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("core")
                        .to_string()
                });
                core_blocks.push(CoreBlock {
                    path: rel,
                    title,
                    content: content.chars().take(6000).collect(),
                });
            }
        }
    }

    let handoffs_dir = root.join(MEMORY_DIR).join("handoffs");
    let mut recent_handoffs = Vec::new();
    if handoffs_dir.exists() {
        let mut files: Vec<String> = fs::read_dir(&handoffs_dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if p.is_file() && is_indexable_workspace_file(&p) {
                    p.strip_prefix(root)
                        .ok()
                        .map(|r| r.to_string_lossy().replace('\\', "/"))
                } else {
                    None
                }
            })
            .collect();
        files.sort();
        files.reverse();
        recent_handoffs = files.into_iter().take(6).collect();
    }

    Ok(CoreMemoryBundle {
        initialized,
        core_blocks,
        linked_repos: load_linked_repos(root),
        recent_handoffs,
    })
}

fn split_frontmatter_and_body(content: &str) -> (Option<&str>, &str) {
    if !content.starts_with("---") {
        return (None, content);
    }
    let after_first = &content[3..];
    if let Some(end_idx) = after_first.find("\n---") {
        let fm = &after_first[..end_idx];
        let rest_start = 3 + end_idx + 4;
        let body = content
            .get(rest_start..)
            .unwrap_or("")
            .trim_start_matches('\r')
            .trim_start_matches('\n');
        (Some(fm.trim()), body)
    } else {
        (None, content)
    }
}

fn bump_confirmation_in_doc(existing: &str, today: &str) -> String {
    let meta = parse_markdown_meta("note.md", existing, "memory");
    let next_count = meta.confirm_count + 1;
    if !existing.starts_with("---") {
        return format!(
            "---\nstatus: active\nupdated: {today}\nlast_confirmed_at: {today}\nconfirm_count: {next_count}\n---\n\n{existing}"
        );
    }
    let mut out_lines: Vec<String> = Vec::new();
    let mut in_fm = false;
    let mut fm_done = false;
    let mut saw_updated = false;
    let mut saw_confirmed = false;
    let mut saw_count = false;
    for (i, line) in existing.lines().enumerate() {
        if i == 0 && line.trim() == "---" {
            in_fm = true;
            out_lines.push(line.to_string());
            continue;
        }
        if in_fm && !fm_done {
            if line.trim() == "---" || line.trim() == "..." {
                if !saw_updated {
                    out_lines.push(format!("updated: {today}"));
                }
                if !saw_confirmed {
                    out_lines.push(format!("last_confirmed_at: {today}"));
                }
                if !saw_count {
                    out_lines.push(format!("confirm_count: {next_count}"));
                }
                out_lines.push(line.to_string());
                fm_done = true;
                continue;
            }
            let lower = line.trim_start().to_ascii_lowercase();
            if lower.starts_with("updated:") {
                out_lines.push(format!("updated: {today}"));
                saw_updated = true;
                continue;
            }
            if lower.starts_with("last_confirmed_at:") {
                out_lines.push(format!("last_confirmed_at: {today}"));
                saw_confirmed = true;
                continue;
            }
            if lower.starts_with("confirm_count:") {
                out_lines.push(format!("confirm_count: {next_count}"));
                saw_count = true;
                continue;
            }
        }
        out_lines.push(line.to_string());
    }
    format!("{}\n", out_lines.join("\n"))
}

pub fn write_memory_note(root: &Path, req: &MemoryWriteRequest) -> Result<String, String> {
    if !root.join(MEMORY_DIR).exists() {
        let _ = init_memory_space(root)?;
    }

    let tier = match req.tier.to_ascii_lowercase().as_str() {
        "core" => "core",
        "repo" => "repo",
        "episodic" | "handoff" => "episodic",
        _ => "knowledge",
    };

    let today = Utc::now().format("%Y-%m-%d").to_string();
    let slug = slugify(&req.title);
    let rel_path = match tier {
        "core" => format!("Memory/core/{slug}.md"),
        "episodic" => format!("Memory/handoffs/{today}--{slug}.md"),
        "repo" => {
            let repo_dir = req
                .repo
                .as_deref()
                .map(repo_slug_from_github)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "general".to_string());
            format!("Memory/repos/{repo_dir}/{slug}.md")
        }
        _ => format!("Memory/knowledge/{slug}.md"),
    };

    let abs_path = root.join(&rel_path);
    if let Some(parent) = abs_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating memory folder: {e}"))?;
    }

    let mode = req
        .mode
        .as_deref()
        .unwrap_or("upsert")
        .to_ascii_lowercase();
    let body = req.content.trim();

    // Cross-session deduplication, confirmation boosting, and Compiled Truth + Timeline preservation!
    if abs_path.exists() && mode != "replace" {
        if let Ok(existing) = fs::read_to_string(&abs_path) {
            let (_, existing_body) = split_frontmatter_and_body(&existing);
            let existing_tokens = token_set(existing_body);
            let incoming_tokens = token_set(body);

            if mode == "append_timeline" {
                let updated_header = bump_confirmation_in_doc(&existing, &today);
                let timeline_entry = format!("- **{today}**: {}", body.replace('\n', " "));
                let next = if updated_header.contains("## Timeline") {
                    format!("{}\n{}\n", updated_header.trim_end(), timeline_entry)
                } else {
                    format!(
                        "{}\n\n## Timeline\n\n{}\n",
                        updated_header.trim_end(),
                        timeline_entry
                    )
                };
                fs::write(&abs_path, next).map_err(|e| format!("Failed updating {rel_path}: {e}"))?;
                let _ = sync_index(root, false);
                return Ok(rel_path);
            }

            // Semantic/lexical duplicate check (Mem0 cross-session dedup + confirm_count bump!)
            if jaccard_similarity(&existing_tokens, &incoming_tokens) >= 0.85 {
                let bumped = bump_confirmation_in_doc(&existing, &today);
                fs::write(&abs_path, bumped)
                    .map_err(|e| format!("Failed confirming {rel_path}: {e}"))?;
                let _ = sync_index(root, false);
                return Ok(rel_path);
            }

            // Evolved belief on same canonical page: update Compiled Truth and archive prior summary into ## Timeline!
            let old_meta = parse_markdown_meta(&rel_path, &existing, "memory");
            let next_count = old_meta.confirm_count + 1;
            let prev_first_line = existing_body
                .lines()
                .map(|l| l.trim())
                .find(|l| !l.is_empty() && !l.starts_with('#'))
                .unwrap_or("Previous version updated");
            let existing_timeline = existing_body
                .split_once("## Timeline")
                .map(|(_, t)| t.trim())
                .unwrap_or("");
            let mut timeline_lines = Vec::new();
            if !existing_timeline.is_empty() {
                timeline_lines.push(existing_timeline.to_string());
            }
            timeline_lines.push(format!("- **{today}**: Replaced prior note — {prev_first_line}"));

            let full_doc = build_memory_markdown(
                req,
                tier,
                &today,
                old_meta.valid_from.as_deref(),
                next_count,
                &format!("{body}\n\n## Timeline\n\n{}", timeline_lines.join("\n")),
            );
            fs::write(&abs_path, full_doc).map_err(|e| format!("Failed updating {rel_path}: {e}"))?;
            if let Some(old_ref) = req.supersedes.as_deref().filter(|s| !s.trim().is_empty()) {
                let _ = supersede_memory(root, old_ref, &req.title, Some("Superseded by newer memory"));
            }
            let _ = sync_index(root, false);
            return Ok(rel_path);
        }
    }

    let full_doc = build_memory_markdown(req, tier, &today, None, 1, body);
    fs::write(&abs_path, &full_doc).map_err(|e| format!("Failed writing {rel_path}: {e}"))?;

    if let Some(old_ref) = req.supersedes.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = supersede_memory(root, old_ref, &req.title, Some("Superseded by newer memory"));
    }

    let _ = sync_index(root, false);
    Ok(rel_path)
}

fn build_memory_markdown(
    req: &MemoryWriteRequest,
    tier: &str,
    today: &str,
    preserved_valid_from: Option<&str>,
    confirm_count: i64,
    body: &str,
) -> String {
    let valid_from = req
        .valid_from
        .as_deref()
        .and_then(normalize_date)
        .or_else(|| preserved_valid_from.map(|s| s.to_string()))
        .unwrap_or_else(|| today.to_string());
    let visibility = req
        .visibility
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s == "private" || s == "shared")
        .unwrap_or_else(|| "shared".to_string());
    let trust = req
        .trust
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if req.agent.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) {
                "agent".to_string()
            } else {
                "curated".to_string()
            }
        });

    let mut fm_lines = vec![
        format!("title: \"{}\"", req.title.replace('"', "\\\"")),
        format!("tier: {tier}"),
        "status: active".to_string(),
        format!("trust: {trust}"),
        format!("visibility: {visibility}"),
        format!("valid_from: {valid_from}"),
        format!("updated: {today}"),
        format!("last_confirmed_at: {today}"),
        format!("confirm_count: {confirm_count}"),
    ];
    if let Some(vu) = req.valid_until.as_deref().and_then(normalize_date) {
        fm_lines.push(format!("valid_until: {vu}"));
    }
    if let Some(repo) = req.repo.as_deref().filter(|s| !s.trim().is_empty()) {
        fm_lines.push(format!("repo: {}", repo.trim()));
    }
    if let Some(agent) = req.agent.as_deref().filter(|s| !s.trim().is_empty()) {
        fm_lines.push(format!("agent: {}", agent.trim()));
    }
    if let Some(origin) = req.source_origin.as_deref().filter(|s| !s.trim().is_empty()) {
        fm_lines.push(format!("source_origin: \"{}\"", origin.trim().replace('"', "\\\"")));
    }
    if let Some(conf) = req.confidence.as_deref().filter(|s| !s.trim().is_empty()) {
        fm_lines.push(format!("confidence: {}", conf.trim()));
    }
    if let Some(sup) = req.supersedes.as_deref().filter(|s| !s.trim().is_empty()) {
        fm_lines.push(format!("supersedes: {}", sup.trim()));
    }
    let clean_aliases: Vec<String> = req
        .aliases
        .iter()
        .map(|a| a.trim().to_string())
        .filter(|a| !a.is_empty())
        .collect();
    if !clean_aliases.is_empty() {
        fm_lines.push(format!("aliases: [{}]", clean_aliases.join(", ")));
    }
    let clean_tags: Vec<String> = req
        .tags
        .iter()
        .map(|t| t.trim().trim_start_matches('#').to_ascii_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    if !clean_tags.is_empty() {
        fm_lines.push(format!("tags: [{}]", clean_tags.join(", ")));
    }

    if body.starts_with("# ") {
        format!("---\n{}\n---\n\n{}\n", fm_lines.join("\n"), body)
    } else {
        format!(
            "---\n{}\n---\n\n# {}\n\n{}\n",
            fm_lines.join("\n"),
            req.title.trim(),
            body
        )
    }
}

pub fn write_handoff(root: &Path, req: &MemoryHandoffRequest) -> Result<String, String> {
    if !root.join(MEMORY_DIR).exists() {
        let _ = init_memory_space(root)?;
    }
    let now = Utc::now();
    let date = now.format("%Y-%m-%d").to_string();
    let stamp = now.format("%Y-%m-%d %H:%M UTC").to_string();
    let repo_label = req.repo.as_deref().unwrap_or("workspace");
    let slug = slugify(&format!("{repo_label}-{}", now.format("%H%M")));
    let rel_path = format!("Memory/handoffs/{date}--{slug}.md");

    let mut sections = Vec::new();
    sections.push(format!("## Summary\n\n{}", req.summary.trim()));
    if !req.next_steps.is_empty() {
        let list = req
            .next_steps
            .iter()
            .map(|s| format!("- [ ] {}", s.trim()))
            .collect::<Vec<_>>()
            .join("\n");
        sections.push(format!("## Next Steps\n\n{list}"));
    }
    if !req.open_questions.is_empty() {
        let list = req
            .open_questions
            .iter()
            .map(|s| format!("- {}", s.trim()))
            .collect::<Vec<_>>()
            .join("\n");
        sections.push(format!("## Open Questions\n\n{list}"));
    }
    if !req.files_touched.is_empty() {
        let list = req
            .files_touched
            .iter()
            .map(|s| format!("- `{}`", s.trim()))
            .collect::<Vec<_>>()
            .join("\n");
        sections.push(format!("## Files Touched\n\n{list}"));
    }

    let title = format!("Handoff — {} ({})", repo_label, stamp);
    let abs_path = root.join(&rel_path);
    if let Some(parent) = abs_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating handoffs dir: {e}"))?;
    }

    let mut fm = vec![
        format!("title: \"{}\"", title.replace('"', "\\\"")),
        "tier: episodic".to_string(),
        "status: active".to_string(),
        "trust: agent".to_string(),
        "visibility: shared".to_string(),
        format!("valid_from: {date}"),
        format!("updated: {date}"),
        format!("last_confirmed_at: {date}"),
        "confirm_count: 1".to_string(),
        "tags: [handoff]".to_string(),
    ];
    if let Some(r) = req.repo.as_deref().filter(|s| !s.trim().is_empty()) {
        fm.push(format!("repo: {}", r.trim()));
    }
    if let Some(a) = req.agent.as_deref().filter(|s| !s.trim().is_empty()) {
        fm.push(format!("agent: {}", a.trim()));
    }

    let full_doc = format!(
        "---\n{}\n---\n\n# {}\n\n{}\n",
        fm.join("\n"),
        title,
        sections.join("\n\n")
    );
    fs::write(&abs_path, &full_doc).map_err(|e| format!("Failed writing handoff: {e}"))?;

    // Also append a link into Memory/repos/<slug>/handoffs.md if repo is specified
    if let Some(r) = req.repo.as_deref().filter(|s| !s.trim().is_empty()) {
        let r_slug = repo_slug_from_github(r);
        let repo_handoffs = root
            .join(MEMORY_DIR)
            .join("repos")
            .join(&r_slug)
            .join("handoffs.md");
        if let Some(parent) = repo_handoffs.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let stem = Path::new(&rel_path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&slug);
        let line = format!(
            "- **{}** — [[{}]]: {}\n",
            date,
            stem,
            req.summary.lines().next().unwrap_or("").trim()
        );
        let next = if let Ok(existing) = fs::read_to_string(&repo_handoffs) {
            format!("{}\n{}", existing.trim_end(), line)
        } else {
            format!(
                "---\ntier: repo\nrepo: {r}\nstatus: active\ntrust: agent\nvisibility: shared\nvalid_from: {date}\n---\n\n# {r} Handoffs\n\n## Timeline\n\n{line}"
            )
        };
        let _ = fs::write(&repo_handoffs, next);
    }

    let _ = sync_index(root, false);
    Ok(rel_path)
}

pub fn supersede_memory(
    root: &Path,
    old_rel_path: &str,
    superseded_by: &str,
    reason: Option<&str>,
) -> Result<String, String> {
    let clean = old_rel_path.trim().trim_start_matches('/');
    if !clean.starts_with("Memory/") {
        return Err("Only files inside Memory/ can be marked superseded.".to_string());
    }
    let abs = root.join(clean);
    if !abs.exists() {
        return Err(format!("Memory file not found: {clean}"));
    }
    let content = fs::read_to_string(&abs).map_err(|e| format!("Failed reading {clean}: {e}"))?;
    let today = Utc::now().format("%Y-%m-%d").to_string();

    let next_content = if content.starts_with("---") {
        let mut out_lines: Vec<String> = Vec::new();
        let mut in_fm = false;
        let mut fm_done = false;
        let mut saw_status = false;
        let mut saw_valid_until = false;
        for (i, line) in content.lines().enumerate() {
            if i == 0 && line.trim() == "---" {
                in_fm = true;
                out_lines.push(line.to_string());
                continue;
            }
            if in_fm && !fm_done {
                if line.trim() == "---" || line.trim() == "..." {
                    if !saw_status {
                        out_lines.push("status: superseded".to_string());
                    }
                    if !saw_valid_until {
                        out_lines.push(format!("valid_until: {today}"));
                    }
                    out_lines.push(format!("superseded_by: \"[[{superseded_by}]]\""));
                    out_lines.push(format!("superseded_at: {today}"));
                    if let Some(r) = reason {
                        out_lines.push(format!("superseded_reason: \"{}\"", r.replace('"', "\\\"")));
                    }
                    out_lines.push(line.to_string());
                    fm_done = true;
                    continue;
                }
                let lower = line.trim_start().to_ascii_lowercase();
                if lower.starts_with("status:") {
                    out_lines.push("status: superseded".to_string());
                    saw_status = true;
                    continue;
                }
                if lower.starts_with("valid_until:") {
                    out_lines.push(format!("valid_until: {today}"));
                    saw_valid_until = true;
                    continue;
                }
            }
            out_lines.push(line.to_string());
        }
        format!("{}\n", out_lines.join("\n"))
    } else {
        format!(
            "---\nstatus: superseded\nvalid_until: {today}\nsuperseded_by: \"[[{superseded_by}]]\"\nsuperseded_at: {today}\n---\n\n{content}"
        )
    };

    fs::write(&abs, next_content).map_err(|e| format!("Failed updating {clean}: {e}"))?;
    let _ = sync_index(root, false);
    Ok(clean.to_string())
}

// ── Multi-Repo GitHub & Local Repo Bridge ────────────────────────────────────

fn run_git(dir: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).current_dir(dir).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

fn parse_github_owner_repo_from_remote(remote_url: &str) -> Option<String> {
    let trimmed = remote_url.trim().trim_end_matches(".git");
    if let Some(rest) = trimmed.strip_prefix("git@github.com:") {
        return Some(rest.trim_matches('/').to_string());
    }
    if let Some(idx) = trimmed.find("github.com/") {
        let rest = &trimmed[idx + "github.com/".len()..];
        let parts: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
        if parts.len() >= 2 {
            return Some(format!("{}/{}", parts[0], parts[1]));
        }
    }
    None
}

fn scaffold_repo_memory_notes(
    root: &Path,
    repo: &LinkedRepo,
    recent_commits: &[String],
    discovered_docs: &[String],
) -> Result<(), String> {
    let mem_dir = root.join(&repo.memory_folder);
    fs::create_dir_all(&mem_dir)
        .map_err(|e| format!("Failed creating {}: {e}", repo.memory_folder))?;

    let today = Utc::now().format("%Y-%m-%d").to_string();
    let repo_label = repo.github_slug.as_deref().unwrap_or(&repo.name);
    let overview_path = mem_dir.join("overview.md");

    if !overview_path.exists() {
        let docs_list = if discovered_docs.is_empty() {
            "- No markdown docs detected yet".to_string()
        } else {
            discovered_docs
                .iter()
                .take(15)
                .map(|d| format!("- `{d}`"))
                .collect::<Vec<_>>()
                .join("\n")
        };
        let commits_list = if recent_commits.is_empty() {
            "- Sync repo to load recent commits".to_string()
        } else {
            recent_commits
                .iter()
                .take(8)
                .map(|c| format!("- {c}"))
                .collect::<Vec<_>>()
                .join("\n")
        };
        let overview = format!(
            "---\ntitle: \"{repo_label} Overview\"\ntier: repo\nrepo: {repo_label}\nstatus: active\ntrust: curated\nvisibility: shared\nvalid_from: {today}\nupdated: {today}\ntags: [repo]\n---\n\n# {repo_label}\n\n{}\n\n## Indexed Context Docs\n{docs_list}\n\n## Recent Commits\n{commits_list}\n\n## Living Architecture Notes\n\nAdd key conventions, gotchas, or links to [[decisions]] and [[handoffs]].\n",
            repo.description
                .as_deref()
                .unwrap_or("Linked repository memory hub.")
        );
        fs::write(&overview_path, overview)
            .map_err(|e| format!("Failed writing overview.md: {e}"))?;
    }

    let decisions_path = mem_dir.join("decisions.md");
    if !decisions_path.exists() {
        let decisions = format!(
            "---\ntitle: \"{repo_label} Decisions\"\ntier: repo\nrepo: {repo_label}\nstatus: active\ntrust: curated\nvisibility: shared\nvalid_from: {today}\nupdated: {today}\ntags: [repo, decisions]\n---\n\n# {repo_label} — Decisions & Gotchas\n\nRecord architectural trade-offs and non-obvious constraints here so every agent stays aligned.\n"
        );
        fs::write(&decisions_path, decisions)
            .map_err(|e| format!("Failed writing decisions.md: {e}"))?;
    }

    Ok(())
}

pub fn link_local_repo(root: &Path, local_path_str: &str) -> Result<LinkedRepo, String> {
    let local_path = PathBuf::from(local_path_str.trim());
    if !local_path.exists() || !local_path.is_dir() {
        return Err("Selected folder does not exist or is not a directory.".to_string());
    }
    let canonical = local_path.canonicalize().unwrap_or(local_path);
    let folder_name = canonical
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("repo")
        .to_string();

    let remote_url = run_git(&canonical, &["remote", "get-url", "origin"]);
    let github_slug = remote_url
        .as_deref()
        .and_then(parse_github_owner_repo_from_remote);
    let branch = run_git(&canonical, &["rev-parse", "--abbrev-ref", "HEAD"]);
    let recent_commits: Vec<String> = run_git(
        &canonical,
        &["log", "-n", "8", "--pretty=format:%h %s (%ad)", "--date=short"],
    )
    .map(|s| s.lines().map(|l| l.to_string()).collect())
    .unwrap_or_default();

    let slug = github_slug
        .as_deref()
        .map(repo_slug_from_github)
        .unwrap_or_else(|| slugify(&folder_name));
    let memory_folder = format!("Memory/repos/{slug}");

    let mut discovered_docs = Vec::new();
    for entry in WalkDir::new(&canonical)
        .max_depth(5)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            if name == ".github" || name == ".cursor" {
                return true;
            }
            !is_ignored_dir(&name)
        })
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        if let Ok(rel) = entry.path().strip_prefix(&canonical) {
            let rel_s = rel.to_string_lossy().replace('\\', "/");
            if is_high_signal_repo_doc(&rel_s) {
                discovered_docs.push(rel_s);
            }
        }
    }
    discovered_docs.sort();

    let linked = LinkedRepo {
        slug: slug.clone(),
        name: github_slug.clone().unwrap_or(folder_name),
        github_slug,
        local_path: Some(canonical.to_string_lossy().to_string()),
        branch,
        description: None,
        last_synced_at: Some(Utc::now().to_rfc3339()),
        indexed_docs: discovered_docs.len(),
        memory_folder,
    };

    if !root.join(MEMORY_DIR).exists() {
        let _ = init_memory_space(root)?;
    }
    scaffold_repo_memory_notes(root, &linked, &recent_commits, &discovered_docs)?;

    let mut repos = load_linked_repos(root);
    if let Some(slot) = repos.iter_mut().find(|r| r.slug == linked.slug) {
        *slot = linked.clone();
    } else {
        repos.push(linked.clone());
    }
    save_linked_repos(root, &repos)?;
    let _ = sync_index(root, false)?;

    Ok(linked)
}

fn fetch_gh_api_json(endpoint: &str) -> Option<serde_json::Value> {
    let out = Command::new("gh").args(["api", endpoint]).output().ok()?;
    if !out.status.success() {
        return None;
    }
    serde_json::from_slice(&out.stdout).ok()
}

fn fetch_gh_raw_file(owner_repo: &str, file_path: &str) -> Option<String> {
    let out = Command::new("gh")
        .args([
            "api",
            &format!("repos/{owner_repo}/contents/{file_path}"),
            "-H",
            "Accept: application/vnd.github.raw+json",
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    if text.trim().is_empty() { None } else { Some(text) }
}

pub async fn link_github_repo(root: &Path, raw_owner_repo: &str) -> Result<LinkedRepo, String> {
    let clean = raw_owner_repo
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_end_matches(".git")
        .trim_matches('/')
        .to_string();
    let parts: Vec<&str> = clean.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() != 2 {
        return Err(
            "Enter a GitHub repository in owner/repo format (e.g. ap9000/cadence).".to_string(),
        );
    }
    let owner_repo = format!("{}/{}", parts[0], parts[1]);
    let slug = repo_slug_from_github(&owner_repo);
    let cache_dir = repo_cache_dir(root, &slug);
    fs::create_dir_all(&cache_dir)
        .map_err(|e| format!("Failed creating repo cache dir: {e}"))?;

    let description: Option<String>;
    let branch: Option<String>;
    let mut recent_commits: Vec<String> = Vec::new();
    let mut fetched_docs: Vec<String> = Vec::new();

    if let Some(meta_json) = fetch_gh_api_json(&format!("repos/{owner_repo}")) {
        description = meta_json
            .get("description")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        branch = meta_json
            .get("default_branch")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        if let Some(commits_json) =
            fetch_gh_api_json(&format!("repos/{owner_repo}/commits?per_page=8"))
        {
            if let Some(arr) = commits_json.as_array() {
                for c in arr {
                    let sha = c
                        .get("sha")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .chars()
                        .take(7)
                        .collect::<String>();
                    let msg = c
                        .get("commit")
                        .and_then(|cm| cm.get("message"))
                        .and_then(|m| m.as_str())
                        .unwrap_or("")
                        .lines()
                        .next()
                        .unwrap_or("");
                    if !sha.is_empty() && !msg.is_empty() {
                        recent_commits.push(format!("{sha} {msg}"));
                    }
                }
            }
        }

        for candidate in [
            "README.md",
            "AGENTS.md",
            "CLAUDE.md",
            "CONTRIBUTING.md",
            "ARCHITECTURE.md",
        ] {
            if let Some(body) = fetch_gh_raw_file(&owner_repo, candidate) {
                let _ = fs::write(cache_dir.join(candidate), body);
                fetched_docs.push(candidate.to_string());
            }
        }
    } else {
        let client = reqwest::Client::builder()
            .user_agent("Cadence-Memory-Hub/2.4")
            .build()
            .map_err(|e| format!("HTTP client error: {e}"))?;
        let resp = client
            .get(format!("https://api.github.com/repos/{owner_repo}"))
            .send()
            .await
            .map_err(|e| format!("GitHub request failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Could not read {owner_repo} from GitHub (status {}). For private repos, sign in with `gh auth login` or link a local checkout folder.",
                resp.status()
            ));
        }
        let meta_json: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Invalid GitHub JSON: {e}"))?;
        description = meta_json
            .get("description")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        branch = meta_json
            .get("default_branch")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let def_branch = branch.as_deref().unwrap_or("main");

        for candidate in ["README.md", "AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md"] {
            let url =
                format!("https://raw.githubusercontent.com/{owner_repo}/{def_branch}/{candidate}");
            if let Ok(r) = client.get(&url).send().await {
                if r.status().is_success() {
                    if let Ok(body) = r.text().await {
                        if !body.trim().is_empty() {
                            let _ = fs::write(cache_dir.join(candidate), body);
                            fetched_docs.push(candidate.to_string());
                        }
                    }
                }
            }
        }
    }

    let linked = LinkedRepo {
        slug: slug.clone(),
        name: owner_repo.clone(),
        github_slug: Some(owner_repo),
        local_path: None,
        branch,
        description,
        last_synced_at: Some(Utc::now().to_rfc3339()),
        indexed_docs: fetched_docs.len(),
        memory_folder: format!("Memory/repos/{slug}"),
    };

    if !root.join(MEMORY_DIR).exists() {
        let _ = init_memory_space(root)?;
    }
    scaffold_repo_memory_notes(root, &linked, &recent_commits, &fetched_docs)?;

    let mut repos = load_linked_repos(root);
    if let Some(slot) = repos.iter_mut().find(|r| r.slug == linked.slug) {
        *slot = linked.clone();
    } else {
        repos.push(linked.clone());
    }
    save_linked_repos(root, &repos)?;
    let _ = sync_index(root, false)?;

    Ok(linked)
}

pub async fn sync_linked_repo(root: &Path, slug: &str) -> Result<LinkedRepo, String> {
    let repos = load_linked_repos(root);
    let existing = repos
        .into_iter()
        .find(|r| r.slug == slug)
        .ok_or_else(|| format!("Linked repo not found: {slug}"))?;

    if let Some(local) = existing.local_path.as_deref() {
        link_local_repo(root, local)
    } else if let Some(gh) = existing.github_slug.as_deref() {
        link_github_repo(root, gh).await
    } else {
        Err("Repo has neither local path nor GitHub slug.".to_string())
    }
}

pub fn unlink_repo(root: &Path, slug: &str) -> Result<Vec<LinkedRepo>, String> {
    let mut repos = load_linked_repos(root);
    repos.retain(|r| r.slug != slug);
    save_linked_repos(root, &repos)?;
    let _ = fs::remove_dir_all(repo_cache_dir(root, slug));
    let _ = sync_index(root, false);
    Ok(repos)
}

pub fn get_repo_context(root: &Path, repo_query: &str) -> Result<RepoContextBundle, String> {
    let needle = repo_query.trim().to_ascii_lowercase();
    let needle_slug = repo_slug_from_github(repo_query);
    let repos = load_linked_repos(root);
    let repo = repos
        .into_iter()
        .find(|r| {
            r.slug == needle_slug
                || r.name.to_ascii_lowercase() == needle
                || r.github_slug
                    .as_deref()
                    .map(|g| g.to_ascii_lowercase() == needle)
                    .unwrap_or(false)
                || r.name.to_ascii_lowercase().ends_with(&format!("/{needle}"))
        })
        .ok_or_else(|| format!("No linked repository matched '{repo_query}'."))?;

    let mut memory_notes = Vec::new();
    let mem_dir = root.join(&repo.memory_folder);
    if mem_dir.exists() {
        let mut files: Vec<PathBuf> = fs::read_dir(&mem_dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_file() && is_indexable_workspace_file(p))
            .collect();
        files.sort();
        for f in files.into_iter().take(10) {
            if let Ok(content) = fs::read_to_string(&f) {
                let rel = f
                    .strip_prefix(root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_default();
                let meta = parse_markdown_meta(&rel, &content, "memory");
                if meta.visibility.as_deref() == Some("private") {
                    continue;
                }
                let title = meta.title.unwrap_or_else(|| {
                    f.file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("note")
                        .to_string()
                });
                memory_notes.push(CoreBlock {
                    path: rel,
                    title,
                    content: content.chars().take(5000).collect(),
                });
            }
        }
    }

    let mut repo_docs = Vec::new();
    let scan_root = repo
        .local_path
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.exists())
        .unwrap_or_else(|| repo_cache_dir(root, &repo.slug));
    if scan_root.exists() {
        for candidate in ["AGENTS.md", "CLAUDE.md", "README.md", "ARCHITECTURE.md"] {
            let p = scan_root.join(candidate);
            if p.exists() {
                if let Ok(content) = fs::read_to_string(&p) {
                    repo_docs.push(CoreBlock {
                        path: format!("repo::{}/{candidate}", repo.slug),
                        title: candidate.to_string(),
                        content: content.chars().take(5000).collect(),
                    });
                }
            }
        }
    }

    Ok(RepoContextBundle {
        repo,
        memory_notes,
        repo_docs,
    })
}

// ── Tauri Commands ───────────────────────────────────────────────────────────

#[tauri::command]
pub fn memory_hub_status(root_path: String) -> Result<MemoryHubStatus, String> {
    get_memory_hub_status(Path::new(&root_path))
}

#[tauri::command]
pub fn memory_hub_init(root_path: String) -> Result<MemoryHubStatus, String> {
    init_memory_space(Path::new(&root_path))
}

#[tauri::command]
pub fn memory_hub_rebuild_index(root_path: String) -> Result<MemoryHubStatus, String> {
    let root = Path::new(&root_path);
    let _ = sync_index(root, true)?;
    get_memory_hub_status(root)
}

#[tauri::command]
pub fn memory_hub_search(
    root_path: String,
    query: MemorySearchQuery,
) -> Result<Vec<MemorySearchHit>, String> {
    search_memory(Path::new(&root_path), &query)
}

#[tauri::command]
pub fn memory_hub_trace(root_path: String, target: String) -> Result<MemoryTraceBundle, String> {
    trace_memory(Path::new(&root_path), &target)
}

#[tauri::command]
pub fn memory_hub_link_local_repo(
    root_path: String,
    local_path: String,
) -> Result<LinkedRepo, String> {
    link_local_repo(Path::new(&root_path), &local_path)
}

#[tauri::command]
pub async fn memory_hub_link_github_repo(
    root_path: String,
    github_slug: String,
) -> Result<LinkedRepo, String> {
    link_github_repo(Path::new(&root_path), &github_slug).await
}

#[tauri::command]
pub async fn memory_hub_sync_repo(root_path: String, slug: String) -> Result<LinkedRepo, String> {
    sync_linked_repo(Path::new(&root_path), &slug).await
}

#[tauri::command]
pub fn memory_hub_unlink_repo(root_path: String, slug: String) -> Result<Vec<LinkedRepo>, String> {
    unlink_repo(Path::new(&root_path), &slug)
}

// ── Unit Tests ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_workspace(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("cadence_mem_test_{label}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn default_write(title: &str, content: &str) -> MemoryWriteRequest {
        MemoryWriteRequest {
            tier: "knowledge".into(),
            title: title.into(),
            content: content.into(),
            repo: Some("ap9000/cadence".into()),
            tags: vec!["architecture".into()],
            aliases: vec![],
            agent: Some("claude-code".into()),
            supersedes: None,
            confidence: Some("high".into()),
            visibility: None,
            trust: None,
            source_origin: Some("session-test".into()),
            valid_from: None,
            valid_until: None,
            mode: None,
        }
    }

    fn default_query(q: &str) -> MemorySearchQuery {
        MemorySearchQuery {
            query: q.into(),
            repo: None,
            tier: None,
            scope: Some("memory".into()),
            include_superseded: false,
            include_private: false,
            as_of: None,
            since: None,
            until: None,
            limit: Some(5),
        }
    }

    #[test]
    fn memory_lifecycle_supersession_autofollow_and_bitemporal_cutoff() {
        let root = temp_workspace("lifecycle_v2");
        let status = init_memory_space(&root).expect("init should succeed");
        assert!(status.initialized);
        assert_eq!(status.schema_version, SCHEMA_VERSION);

        let mut old_req = default_write(
            "Database Engine Choice",
            "We initially used Postgres for local caching. See [[SQLite FTS5 Index]].",
        );
        old_req.valid_from = Some("2026-01-15".into());
        let old_path = write_memory_note(&root, &old_req).expect("write old memory");

        let mut new_req = default_write(
            "SQLite FTS5 Index",
            "We migrated local caching to bundled SQLite FTS5 with 4-strategy RRF.",
        );
        new_req.supersedes = Some(old_path.clone());
        new_req.valid_from = Some("2026-06-01".into());
        let new_path = write_memory_note(&root, &new_req).expect("write new memory");

        // Searching for "Postgres" (only in the superseded note!) auto-follows supersession_by
        // to the active replacement note instead of returning stale or empty results!
        let followed = search_memory(&root, &default_query("Postgres")).unwrap();
        assert_eq!(followed.len(), 1);
        assert_eq!(followed[0].path, new_path);
        assert_eq!(followed[0].superseded_from.as_deref(), Some(old_path.as_str()));
        assert!(followed[0].matched_by.iter().any(|m| m == "supersession_follow"));

        // Bi-temporal point-in-time query `as_of: 2026-03-01`:
        // MUST return the old Postgres decision and MUST NOT leak the June migration!
        let mut historical_q = default_query("caching");
        historical_q.as_of = Some("2026-03-01".into());
        let historical = search_memory(&root, &historical_q).unwrap();
        assert!(historical.iter().any(|h| h.path == old_path));
        assert!(!historical.iter().any(|h| h.path == new_path));

        // Trace verifies full lineage & provenance
        let traced = trace_memory(&root, &new_path).expect("trace should succeed");
        assert_eq!(traced.supersedes_chain, vec![old_path]);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn alias_resolution_2hop_graph_and_visibility_isolation() {
        let root = temp_workspace("graph_privacy");
        init_memory_space(&root).expect("init");

        // Entity with old alias name (renamed entity benchmark)
        let mut project_req = default_write(
            "Cadence Studio",
            "Main local-first writing studio. Connects to [[Memory Hub Protocol]].",
        );
        project_req.aliases = vec!["Project Zephyr".into(), "CadenceApp".into()];
        let project_path = write_memory_note(&root, &project_req).unwrap();

        let protocol_req = default_write(
            "Memory Hub Protocol",
            "Uses bundled SQLite WAL and RRF over MCP stdio.",
        );
        let protocol_path = write_memory_note(&root, &protocol_req).unwrap();

        // Private canary note — MUST NEVER leak unless include_private = true
        let mut secret_req = default_write(
            "Tax Filing Vault",
            "Project Zephyr canary secret token: CANARY-99182.",
        );
        secret_req.visibility = Some("private".into());
        let secret_path = write_memory_note(&root, &secret_req).unwrap();

        // Searching by the OLD alias "Project Zephyr" finds "Cadence Studio" + 1-hop graph neighbor,
        // and leaks ZERO private canary notes!
        let hits = search_memory(&root, &default_query("Project Zephyr")).unwrap();
        assert!(hits.iter().any(|h| h.path == project_path));
        assert!(hits.iter().any(|h| h.path == protocol_path));
        assert!(!hits.iter().any(|h| h.path == secret_path));

        // Explicit private access finds the canary
        let mut priv_q = default_query("CANARY-99182");
        priv_q.include_private = true;
        let priv_hits = search_memory(&root, &priv_q).unwrap();
        assert_eq!(priv_hits.len(), 1);
        assert_eq!(priv_hits[0].path, secret_path);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cross_session_dedup_confirms_instead_of_duplicating_and_preserves_timeline() {
        let root = temp_workspace("dedup_timeline");
        init_memory_space(&root).expect("init");

        let req = default_write(
            "Editor Font Preference",
            "User prefers iA Writer Quattro with Bear-style live preview enabled.",
        );
        let p1 = write_memory_note(&root, &req).unwrap();
        // Writing the same fact again bumps confirm_count instead of duplicating!
        let p2 = write_memory_note(&root, &req).unwrap();
        assert_eq!(p1, p2);
        let traced = trace_memory(&root, &p1).unwrap();
        assert_eq!(traced.confirm_count, 2);

        // Evolving the belief updates Compiled Truth and preserves prior truth in ## Timeline
        let evolved = default_write(
            "Editor Font Preference",
            "User switched default prose font to Newsreader serif with 1.85 line height.",
        );
        write_memory_note(&root, &evolved).unwrap();
        let disk = fs::read_to_string(root.join(&p1)).unwrap();
        assert!(disk.contains("Newsreader serif"));
        assert!(disk.contains("## Timeline"));
        assert!(disk.contains("iA Writer Quattro"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn links_local_repo_and_searches_high_signal_docs_across_repos() {
        let root = temp_workspace("hub");
        let repo_dir = temp_workspace("spoke_repo");
        fs::write(
            repo_dir.join("AGENTS.md"),
            "# Agent Rules\n\n## Authentication\nAlways use OAuth PKCE with loopback redirect on port 18423.\n",
        )
        .unwrap();
        fs::create_dir_all(repo_dir.join("docs")).unwrap();
        fs::write(
            repo_dir.join("docs/protocol.md"),
            "# Sync Protocol\n\n## Concurrency\nOptimistic concurrency uses ETag SHA-256 hashes.\n",
        )
        .unwrap();

        let linked = link_local_repo(&root, repo_dir.to_str().unwrap()).expect("link local repo");
        assert_eq!(linked.indexed_docs, 2);

        let mut q = default_query("PKCE loopback");
        q.scope = Some("repos".into());
        let hits = search_memory(&root, &q).expect("cross-repo search");
        assert_eq!(hits.len(), 1);
        assert!(hits[0].path.ends_with("AGENTS.md"));
        assert_eq!(hits[0].section.as_deref(), Some("Authentication"));

        let ctx = get_repo_context(&root, &linked.name).expect("repo context bundle");
        assert!(!ctx.memory_notes.is_empty());
        assert_eq!(ctx.repo_docs.len(), 1);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&repo_dir);
    }
}

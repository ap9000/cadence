use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::local_tools::{augmented_path_env, resolve_binary};
use crate::workspace::atomic_write_bytes;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDocumentRequest {
    /// "fdx" | "docx" | "epub" | "html" | "fountain" | "md" | "markdown" | "srt" | "pdf"
    pub format: String,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub doc_kind: Option<String>,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub fountain_json: Option<Value>,
    #[serde(default)]
    pub fdx_xml: Option<String>,
    #[serde(default)]
    pub speaking_wpm: Option<u32>,
    #[serde(default)]
    pub output_path: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDocumentResult {
    pub ok: bool,
    pub format: String,
    pub path: Option<String>,
    pub bytes_written: usize,
    pub mime_type: String,
    pub data_base64: Option<String>,
    pub engine: String,
    pub fallback_print: bool,
    pub message: String,
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn html_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

// ================= FOUNTAIN & FINAL DRAFT (.FDX) =================

#[derive(Debug, Clone)]
struct FdxElement {
    kind: String, // "Scene Heading" | "Action" | "Character" | "Parenthetical" | "Dialogue" | "Transition"
    text: String,
    centered: bool,
}

fn parse_fountain_for_fdx(
    content: &str,
    fountain_json: Option<&Value>,
) -> (Vec<(String, String)>, Vec<FdxElement>) {
    let mut title_meta: Vec<(String, String)> = Vec::new();
    let mut elements: Vec<FdxElement> = Vec::new();

    // If frontend passed structured Fountain JSON, use it directly
    if let Some(val) = fountain_json {
        if let Some(tp) = val.get("titlePage").and_then(|v| v.as_object()) {
            for (k, v) in tp {
                if let Some(s) = v.as_str() {
                    if !s.trim().is_empty() {
                        title_meta.push((k.clone(), s.trim().to_string()));
                    }
                }
            }
        }
        let arr_opt = val
            .as_array()
            .or_else(|| val.get("elements").and_then(|v| v.as_array()));
        if let Some(arr) = arr_opt {
            for item in arr {
                let raw_type = item["type"].as_str().unwrap_or("action").to_lowercase();
                let text = item["text"].as_str().unwrap_or("").trim().to_string();
                if text.is_empty() {
                    continue;
                }
                let (fdx_type, centered) = match raw_type.as_str() {
                    "scene_heading" | "scene-heading" | "scene heading" | "slugline" => {
                        ("Scene Heading", false)
                    }
                    "character" => ("Character", false),
                    "parenthetical" => ("Parenthetical", false),
                    "dialogue" => ("Dialogue", false),
                    "transition" => ("Transition", false),
                    "centered" => ("Action", true),
                    "section" | "synopsis" | "note" | "boneyard" => continue,
                    _ => ("Action", false),
                };
                elements.push(FdxElement {
                    kind: fdx_type.to_string(),
                    text,
                    centered,
                });
            }
            if !elements.is_empty() {
                return (title_meta, elements);
            }
        }
    }

    // Native Rust Fountain parser fallback
    // Strip boneyard /* ... */ blocks first
    let cleaned = strip_boneyard(content);
    let lines: Vec<&str> = cleaned.lines().collect();
    let mut idx = 0;

    // Title page key: value header
    let title_keys = ["title", "credit", "author", "authors", "source", "draft date", "contact", "notes"];
    while idx < lines.len() {
        let line = lines[idx].trim();
        if line.is_empty() {
            if !title_meta.is_empty() {
                idx += 1;
            }
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            let kl = k.trim().to_lowercase();
            if title_keys.contains(&kl.as_str()) {
                title_meta.push((k.trim().to_string(), v.trim().to_string()));
                idx += 1;
                continue;
            }
        }
        break;
    }

    let mut in_dialogue = false;
    while idx < lines.len() {
        let raw_line = lines[idx];
        let trimmed = raw_line.trim();
        idx += 1;

        if trimmed.is_empty() {
            in_dialogue = false;
            continue;
        }
        // Skip non-printing Fountain elements (# section, = synopsis, [[note]], === page break)
        if trimmed.starts_with('#')
            || trimmed.starts_with('=')
            || (trimmed.starts_with("[[") && trimmed.ends_with("]]"))
        {
            continue;
        }

        // Centered >text<
        if trimmed.starts_with('>') && trimmed.ends_with('<') && trimmed.len() > 2 {
            in_dialogue = false;
            elements.push(FdxElement {
                kind: "Action".into(),
                text: trimmed[1..trimmed.len() - 1].trim().to_string(),
                centered: true,
            });
            continue;
        }

        // Forced or standard Transition
        if trimmed.starts_with('>')
            || (trimmed.ends_with("TO:")
                && trimmed.chars().any(|c| c.is_ascii_alphabetic())
                && trimmed == trimmed.to_uppercase())
        {
            in_dialogue = false;
            let text = trimmed.trim_start_matches('>').trim().to_string();
            elements.push(FdxElement {
                kind: "Transition".into(),
                text,
                centered: false,
            });
            continue;
        }

        // Forced or standard Scene Heading
        let upper = trimmed.to_uppercase();
        let is_scene = (trimmed.starts_with('.') && !trimmed.starts_with(".."))
            || upper.starts_with("INT.")
            || upper.starts_with("EXT.")
            || upper.starts_with("INT/EXT.")
            || upper.starts_with("I/E.")
            || upper.starts_with("INT ")
            || upper.starts_with("EXT ")
            || upper.starts_with("EST.");
        if is_scene {
            in_dialogue = false;
            let text = trimmed.trim_start_matches('.').trim().to_string();
            elements.push(FdxElement {
                kind: "Scene Heading".into(),
                text,
                centered: false,
            });
            continue;
        }

        // Dialogue block continuation
        if in_dialogue {
            if trimmed.starts_with('(') && trimmed.ends_with(')') {
                elements.push(FdxElement {
                    kind: "Parenthetical".into(),
                    text: trimmed.to_string(),
                    centered: false,
                });
            } else {
                elements.push(FdxElement {
                    kind: "Dialogue".into(),
                    text: trimmed.to_string(),
                    centered: false,
                });
            }
            continue;
        }

        // Character cue: forced @NAME or ALL CAPS followed by non-empty dialogue line
        let next_non_empty = lines
            .get(idx)
            .map(|l| !l.trim().is_empty())
            .unwrap_or(false);
        let looks_like_char = trimmed.starts_with('@')
            || (next_non_empty
                && trimmed.len() <= 48
                && trimmed.chars().any(|c| c.is_ascii_alphabetic())
                && !trimmed.starts_with('!')
                && trimmed
                    .trim_end_matches('^')
                    .chars()
                    .filter(|c| c.is_ascii_alphabetic())
                    .all(|c| c.is_ascii_uppercase()));

        if looks_like_char {
            in_dialogue = true;
            let name = trimmed
                .trim_start_matches('@')
                .trim_end_matches('^')
                .trim()
                .to_string();
            elements.push(FdxElement {
                kind: "Character".into(),
                text: name,
                centered: false,
            });
            continue;
        }

        // Action
        let text = trimmed.trim_start_matches('!').trim().to_string();
        elements.push(FdxElement {
            kind: "Action".into(),
            text,
            centered: false,
        });
    }

    (title_meta, elements)
}

fn strip_boneyard(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("/*") {
        out.push_str(&rest[..start]);
        if let Some(end) = rest[start + 2..].find("*/") {
            rest = &rest[start + 2 + end + 2..];
        } else {
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

pub fn generate_fdx_xml(title: &str, content: &str, fountain_json: Option<&Value>) -> String {
    let (title_meta, elements) = parse_fountain_for_fdx(content, fountain_json);
    let mut xml = String::with_capacity(content.len() * 2 + 512);
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"no\" ?>\n");
    xml.push_str("<FinalDraft DocumentType=\"Script\" Template=\"No\" Version=\"5\">\n");

    // Title Page
    xml.push_str("  <TitlePage>\n    <Content>\n");
    if title_meta.is_empty() {
        xml.push_str(&format!(
            "      <Paragraph Alignment=\"Center\"><Text Style=\"Bold+AllCaps\">{}</Text></Paragraph>\n",
            xml_escape(title)
        ));
    } else {
        for (k, v) in &title_meta {
            let style = if k.eq_ignore_ascii_case("title") {
                " Style=\"Bold+AllCaps\""
            } else {
                ""
            };
            xml.push_str(&format!(
                "      <Paragraph Alignment=\"Center\"><Text{}>{}</Text></Paragraph>\n",
                style,
                xml_escape(v)
            ));
        }
    }
    xml.push_str("    </Content>\n  </TitlePage>\n");

    xml.push_str("  <Content>\n");
    for el in elements {
        let align = if el.centered {
            " Alignment=\"Center\""
        } else {
            ""
        };
        xml.push_str(&format!(
            "    <Paragraph Type=\"{}\"{}>\n      <Text>{}</Text>\n    </Paragraph>\n",
            xml_escape(&el.kind),
            align,
            xml_escape(&el.text)
        ));
    }
    xml.push_str("  </Content>\n");
    xml.push_str("</FinalDraft>\n");
    xml
}

// ================= MARKDOWN BLOCK & INLINE PARSER (FOR DOCX / EPUB / HTML) =================

#[derive(Debug, Clone)]
enum InlineSpan {
    Plain(String),
    Bold(String),
    Italic(String),
    BoldItalic(String),
    Code(String),
    Strike(String),
}

fn parse_inline_spans(text: &str) -> Vec<InlineSpan> {
    let mut spans = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut i = 0;
    let mut plain_buf = String::new();

    let flush_plain = |buf: &mut String, spans: &mut Vec<InlineSpan>| {
        if !buf.is_empty() {
            spans.push(InlineSpan::Plain(std::mem::take(buf)));
        }
    };

    while i < n {
        // Inline code `...`
        if chars[i] == '`' {
            if let Some(end) = (i + 1..n).find(|&j| chars[j] == '`') {
                flush_plain(&mut plain_buf, &mut spans);
                let inner: String = chars[i + 1..end].iter().collect();
                spans.push(InlineSpan::Code(inner));
                i = end + 1;
                continue;
            }
        }
        // Bold+Italic ***...***
        if i + 2 < n && chars[i] == '*' && chars[i + 1] == '*' && chars[i + 2] == '*' {
            if let Some(end) = (i + 3..n.saturating_sub(2))
                .find(|&j| chars[j] == '*' && chars[j + 1] == '*' && chars[j + 2] == '*')
            {
                flush_plain(&mut plain_buf, &mut spans);
                let inner: String = chars[i + 3..end].iter().collect();
                spans.push(InlineSpan::BoldItalic(inner));
                i = end + 3;
                continue;
            }
        }
        // Bold **...**
        if i + 1 < n && chars[i] == '*' && chars[i + 1] == '*' {
            if let Some(end) = (i + 2..n.saturating_sub(1))
                .find(|&j| chars[j] == '*' && chars[j + 1] == '*')
            {
                flush_plain(&mut plain_buf, &mut spans);
                let inner: String = chars[i + 2..end].iter().collect();
                spans.push(InlineSpan::Bold(inner));
                i = end + 2;
                continue;
            }
        }
        // Strikethrough ~~...~~
        if i + 1 < n && chars[i] == '~' && chars[i + 1] == '~' {
            if let Some(end) = (i + 2..n.saturating_sub(1))
                .find(|&j| chars[j] == '~' && chars[j + 1] == '~')
            {
                flush_plain(&mut plain_buf, &mut spans);
                let inner: String = chars[i + 2..end].iter().collect();
                spans.push(InlineSpan::Strike(inner));
                i = end + 2;
                continue;
            }
        }
        // Italic *...* or _..._
        if chars[i] == '*' || chars[i] == '_' {
            let marker = chars[i];
            if let Some(end) = (i + 1..n).find(|&j| chars[j] == marker) {
                if end > i + 1 {
                    flush_plain(&mut plain_buf, &mut spans);
                    let inner: String = chars[i + 1..end].iter().collect();
                    spans.push(InlineSpan::Italic(inner));
                    i = end + 1;
                    continue;
                }
            }
        }
        // Markdown link [label](url) -> show label
        if chars[i] == '[' {
            if let Some(close_bracket) = (i + 1..n).find(|&j| chars[j] == ']') {
                if close_bracket + 1 < n && chars[close_bracket + 1] == '(' {
                    if let Some(close_paren) =
                        (close_bracket + 2..n).find(|&j| chars[j] == ')')
                    {
                        let label: String = chars[i + 1..close_bracket].iter().collect();
                        plain_buf.push_str(&label);
                        i = close_paren + 1;
                        continue;
                    }
                }
            }
        }
        plain_buf.push(chars[i]);
        i += 1;
    }

    flush_plain(&mut plain_buf, &mut spans);
    spans
}

#[derive(Debug, Clone)]
enum DocBlock {
    Heading(u8, String),
    Paragraph(String),
    Blockquote(String),
    BulletItem(String),
    OrderedItem(usize, String),
    CodeBlock(String),
    Table(Vec<Vec<String>>),
    Rule,
}

fn strip_frontmatter(content: &str) -> &str {
    if let Some(rest) = content.strip_prefix("---\n").or_else(|| content.strip_prefix("---\r\n")) {
        if let Some(idx) = rest.find("\n---") {
            let after = &rest[idx + 4..];
            return after.trim_start_matches(['\r', '\n']);
        }
    }
    content
}

fn parse_table_row(line: &str) -> Vec<String> {
    let trimmed = line.trim().trim_start_matches('|').trim_end_matches('|');
    trimmed.split('|').map(|c| c.trim().to_string()).collect()
}

fn is_table_separator(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.contains('|')
        && trimmed
            .chars()
            .all(|c| c == '|' || c == '-' || c == ':' || c.is_whitespace())
        && trimmed.contains('-')
}

fn parse_markdown_blocks(content: &str) -> Vec<DocBlock> {
    let body = strip_frontmatter(content);
    let lines: Vec<&str> = body.lines().collect();
    let mut blocks = Vec::new();
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();

        if trimmed.is_empty() {
            i += 1;
            continue;
        }

        // Fenced code block
        if trimmed.starts_with("```") {
            let mut code_lines = Vec::new();
            i += 1;
            while i < lines.len() && !lines[i].trim().starts_with("```") {
                code_lines.push(lines[i]);
                i += 1;
            }
            if i < lines.len() {
                i += 1;
            }
            blocks.push(DocBlock::CodeBlock(code_lines.join("\n")));
            continue;
        }

        // Horizontal rule
        if (trimmed.len() >= 3 && trimmed.chars().all(|c| c == '-' || c == ' '))
            || (trimmed.len() >= 3 && trimmed.chars().all(|c| c == '*' || c == ' '))
        {
            let non_space = trimmed.chars().filter(|c| !c.is_whitespace()).count();
            if non_space >= 3 {
                blocks.push(DocBlock::Rule);
                i += 1;
                continue;
            }
        }

        // Headings
        if trimmed.starts_with('#') {
            let level = trimmed.chars().take_while(|&c| c == '#').count();
            if (1..=6).contains(&level) {
                let rest = trimmed[level..].trim();
                if !rest.is_empty() {
                    blocks.push(DocBlock::Heading(level as u8, rest.to_string()));
                    i += 1;
                    continue;
                }
            }
        }

        // GFM Table
        if trimmed.contains('|') && i + 1 < lines.len() && is_table_separator(lines[i + 1]) {
            let mut rows = vec![parse_table_row(trimmed)];
            i += 2; // skip header & separator
            while i < lines.len() {
                let row_line = lines[i].trim();
                if row_line.is_empty() || !row_line.contains('|') {
                    break;
                }
                rows.push(parse_table_row(row_line));
                i += 1;
            }
            blocks.push(DocBlock::Table(rows));
            continue;
        }

        // Blockquote (combine consecutive `>` lines)
        if trimmed.starts_with('>') {
            let mut q_lines = Vec::new();
            while i < lines.len() && lines[i].trim().starts_with('>') {
                q_lines.push(lines[i].trim().trim_start_matches('>').trim());
                i += 1;
            }
            blocks.push(DocBlock::Blockquote(q_lines.join(" ")));
            continue;
        }

        // Bullet list item
        if trimmed.starts_with("- ") || trimmed.starts_with("* ") || trimmed.starts_with("+ ") {
            blocks.push(DocBlock::BulletItem(trimmed[2..].trim().to_string()));
            i += 1;
            continue;
        }

        // Ordered list item `1. text`
        if let Some((num_part, rest)) = trimmed.split_once(". ") {
            if !num_part.is_empty() && num_part.chars().all(|c| c.is_ascii_digit()) {
                let num = num_part.parse::<usize>().unwrap_or(1);
                blocks.push(DocBlock::OrderedItem(num, rest.trim().to_string()));
                i += 1;
                continue;
            }
        }

        // Paragraph (collect consecutive plain lines)
        let mut p_lines = vec![trimmed];
        i += 1;
        while i < lines.len() {
            let next = lines[i].trim();
            if next.is_empty()
                || next.starts_with('#')
                || next.starts_with('>')
                || next.starts_with("```")
                || next.starts_with("- ")
                || next.starts_with("* ")
                || next.starts_with("+ ")
            {
                break;
            }
            p_lines.push(next);
            i += 1;
        }
        blocks.push(DocBlock::Paragraph(p_lines.join(" ")));
    }

    blocks
}

// ================= DOCX (OOXML ZIP) =================

fn render_docx_runs(text: &str) -> String {
    let mut out = String::new();
    for span in parse_inline_spans(text) {
        match span {
            InlineSpan::Plain(s) => {
                out.push_str(&format!(
                    "<w:r><w:t xml:space=\"preserve\">{}</w:t></w:r>",
                    xml_escape(&s)
                ));
            }
            InlineSpan::Bold(s) => {
                out.push_str(&format!(
                    "<w:r><w:rPr><w:b/></w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>",
                    xml_escape(&s)
                ));
            }
            InlineSpan::Italic(s) => {
                out.push_str(&format!(
                    "<w:r><w:rPr><w:i/></w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>",
                    xml_escape(&s)
                ));
            }
            InlineSpan::BoldItalic(s) => {
                out.push_str(&format!(
                    "<w:r><w:rPr><w:b/><w:i/></w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>",
                    xml_escape(&s)
                ));
            }
            InlineSpan::Strike(s) => {
                out.push_str(&format!(
                    "<w:r><w:rPr><w:strike/></w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>",
                    xml_escape(&s)
                ));
            }
            InlineSpan::Code(s) => {
                out.push_str(&format!(
                    "<w:r><w:rPr><w:rFonts w:ascii=\"Courier New\" w:hAnsi=\"Courier New\"/><w:sz w:val=\"20\"/></w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>",
                    xml_escape(&s)
                ));
            }
        }
    }
    out
}

pub fn generate_docx_bytes(title: &str, content: &str, doc_kind: Option<&str>) -> Result<Vec<u8>, String> {
    let mut body_xml = String::new();
    let is_fountain = doc_kind.map(|k| k.eq_ignore_ascii_case("fountain")).unwrap_or(false);

    if is_fountain {
        let (_, elements) = parse_fountain_for_fdx(content, None);
        for el in elements {
            let (left_indent, bold, caps) = match el.kind.as_str() {
                "Scene Heading" => (0, true, true),
                "Character" => (2880, true, true),
                "Parenthetical" => (2160, false, false),
                "Dialogue" => (1440, false, false),
                "Transition" => (5760, true, true),
                _ => (0, false, false),
            };
            let display_text = if caps { el.text.to_uppercase() } else { el.text };
            let rpr = format!(
                "<w:rPr><w:rFonts w:ascii=\"Courier New\" w:hAnsi=\"Courier New\"/><w:sz w:val=\"24\"/>{}</w:rPr>",
                if bold { "<w:b/>" } else { "" }
            );
            body_xml.push_str(&format!(
                "<w:p><w:pPr><w:ind w:left=\"{}\"/><w:spacing w:after=\"120\"/></w:pPr><w:r>{}<w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
                left_indent,
                rpr,
                xml_escape(&display_text)
            ));
        }
    } else {
        let blocks = parse_markdown_blocks(content);
        let has_h1 = blocks.iter().any(|b| matches!(b, DocBlock::Heading(1, _)));
        if !has_h1 && !title.trim().is_empty() {
            body_xml.push_str(&format!(
                "<w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr><w:r><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
                xml_escape(title)
            ));
        }

        for block in blocks {
            match block {
                DocBlock::Heading(level, text) => {
                    let style = format!("Heading{}", level.clamp(1, 4));
                    body_xml.push_str(&format!(
                        "<w:p><w:pPr><w:pStyle w:val=\"{}\"/></w:pPr>{}</w:p>",
                        style,
                        render_docx_runs(&text)
                    ));
                }
                DocBlock::Paragraph(text) => {
                    body_xml.push_str(&format!(
                        "<w:p><w:pPr><w:pStyle w:val=\"Normal\"/></w:pPr>{}</w:p>",
                        render_docx_runs(&text)
                    ));
                }
                DocBlock::Blockquote(text) => {
                    body_xml.push_str(&format!(
                        "<w:p><w:pPr><w:pStyle w:val=\"Quote\"/></w:pPr>{}</w:p>",
                        render_docx_runs(&text)
                    ));
                }
                DocBlock::BulletItem(text) => {
                    body_xml.push_str(&format!(
                        "<w:p><w:pPr><w:ind w:left=\"720\" w:hanging=\"360\"/><w:spacing w:after=\"100\"/></w:pPr><w:r><w:t xml:space=\"preserve\">•  </w:t></w:r>{}</w:p>",
                        render_docx_runs(&text)
                    ));
                }
                DocBlock::OrderedItem(num, text) => {
                    body_xml.push_str(&format!(
                        "<w:p><w:pPr><w:ind w:left=\"720\" w:hanging=\"360\"/><w:spacing w:after=\"100\"/></w:pPr><w:r><w:t xml:space=\"preserve\">{}.  </w:t></w:r>{}</w:p>",
                        num,
                        render_docx_runs(&text)
                    ));
                }
                DocBlock::CodeBlock(code) => {
                    for line in code.lines() {
                        body_xml.push_str(&format!(
                            "<w:p><w:pPr><w:pStyle w:val=\"CodeBlock\"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii=\"Courier New\" w:hAnsi=\"Courier New\"/><w:sz w:val=\"19\"/></w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
                            xml_escape(line)
                        ));
                    }
                }
                DocBlock::Rule => {
                    body_xml.push_str("<w:p><w:pPr><w:pBdr><w:bottom w:val=\"single\" w:sz=\"6\" w:space=\"1\" w:color=\"CCCCCC\"/></w:pBdr></w:pPr></w:p>");
                }
                DocBlock::Table(rows) => {
                    body_xml.push_str("<w:tbl><w:tblPr><w:tblW w:w=\"9360\" w:type=\"dxa\"/><w:tblBorders><w:top w:val=\"single\" w:sz=\"4\" w:color=\"D4D0C8\"/><w:bottom w:val=\"single\" w:sz=\"4\" w:color=\"D4D0C8\"/><w:insideH w:val=\"single\" w:sz=\"4\" w:color=\"E5E0D5\"/><w:left w:val=\"none\"/><w:right w:val=\"none\"/><w:insideV w:val=\"none\"/></w:tblBorders></w:tblPr>");
                    for (row_idx, row) in rows.iter().enumerate() {
                        body_xml.push_str("<w:tr>");
                        for cell in row {
                            let content_runs = if row_idx == 0 {
                                format!(
                                    "<w:r><w:rPr><w:b/></w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>",
                                    xml_escape(cell)
                                )
                            } else {
                                render_docx_runs(cell)
                            };
                            body_xml.push_str(&format!(
                                "<w:tc><w:tcPr><w:tcMar><w:top w:w=\"100\" w:type=\"dxa\"/><w:bottom w:w=\"100\" w:type=\"dxa\"/><w:left w:w=\"120\" w:type=\"dxa\"/><w:right w:w=\"120\" w:type=\"dxa\"/></w:tcMar></w:tcPr><w:p>{}</w:p></w:tc>",
                                content_runs
                            ));
                        }
                        body_xml.push_str("</w:tr>");
                    }
                    body_xml.push_str("</w:tbl>");
                }
            }
        }
    }

    let document_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    {body_xml}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>"#
    );

    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"#;

    let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;

    let doc_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

    let styles_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr><w:spacing w:after="160" w:line="320" w:lineRule="auto"/></w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/>
      <w:color w:val="1F1E1B"/>
      <w:sz w:val="23"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="280" w:after="180"/><w:keepNext/></w:pPr>
    <w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:b/><w:sz w:val="40"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="260" w:after="140"/><w:keepNext/></w:pPr>
    <w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="220" w:after="120"/><w:keepNext/></w:pPr>
    <w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:b/><w:sz w:val="26"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading4">
    <w:name w:val="heading 4"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="180" w:after="100"/><w:keepNext/></w:pPr>
    <w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:b/><w:sz w:val="23"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Quote">
    <w:name w:val="Quote"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:ind w:left="540"/>
      <w:pBdr><w:left w:val="single" w:sz="12" w:space="12" w:color="B4532A"/></w:pBdr>
      <w:spacing w:before="120" w:after="160"/>
    </w:pPr>
    <w:rPr><w:i/><w:color w:val="5C584F"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="CodeBlock">
    <w:name w:val="CodeBlock"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:ind w:left="360"/>
      <w:shd w:val="clear" w:color="auto" w:fill="F4F1EA"/>
      <w:spacing w:after="40" w:line="240" w:lineRule="auto"/>
    </w:pPr>
    <w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="19"/></w:rPr>
  </w:style>
</w:styles>"#;

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        zip.start_file("[Content_Types].xml", opts)
            .map_err(|e| format!("DOCX zip error: {}", e))?;
        zip.write_all(content_types.as_bytes())
            .map_err(|e| format!("DOCX write error: {}", e))?;

        zip.start_file("_rels/.rels", opts)
            .map_err(|e| format!("DOCX zip error: {}", e))?;
        zip.write_all(rels.as_bytes())
            .map_err(|e| format!("DOCX write error: {}", e))?;

        zip.start_file("word/_rels/document.xml.rels", opts)
            .map_err(|e| format!("DOCX zip error: {}", e))?;
        zip.write_all(doc_rels.as_bytes())
            .map_err(|e| format!("DOCX write error: {}", e))?;

        zip.start_file("word/styles.xml", opts)
            .map_err(|e| format!("DOCX zip error: {}", e))?;
        zip.write_all(styles_xml.as_bytes())
            .map_err(|e| format!("DOCX write error: {}", e))?;

        zip.start_file("word/document.xml", opts)
            .map_err(|e| format!("DOCX zip error: {}", e))?;
        zip.write_all(document_xml.as_bytes())
            .map_err(|e| format!("DOCX write error: {}", e))?;

        zip.finish().map_err(|e| format!("DOCX finish error: {}", e))?;
    }

    Ok(cursor.into_inner())
}

// ================= HTML & EPUB3 =================

fn render_inline_html(text: &str) -> String {
    let mut out = String::new();
    for span in parse_inline_spans(text) {
        match span {
            InlineSpan::Plain(s) => out.push_str(&html_escape(&s)),
            InlineSpan::Bold(s) => out.push_str(&format!("<strong>{}</strong>", html_escape(&s))),
            InlineSpan::Italic(s) => out.push_str(&format!("<em>{}</em>", html_escape(&s))),
            InlineSpan::BoldItalic(s) => {
                out.push_str(&format!("<strong><em>{}</em></strong>", html_escape(&s)))
            }
            InlineSpan::Strike(s) => out.push_str(&format!("<del>{}</del>", html_escape(&s))),
            InlineSpan::Code(s) => out.push_str(&format!("<code>{}</code>", html_escape(&s))),
        }
    }
    out
}

fn render_blocks_to_xhtml(content: &str) -> (String, Vec<(String, String)>) {
    let blocks = parse_markdown_blocks(content);
    let mut html = String::new();
    let mut toc: Vec<(String, String)> = Vec::new();
    let mut in_ul = false;
    let mut in_ol = false;
    let mut heading_idx = 0usize;

    let close_lists = |html: &mut String, in_ul: &mut bool, in_ol: &mut bool| {
        if *in_ul {
            html.push_str("</ul>\n");
            *in_ul = false;
        }
        if *in_ol {
            html.push_str("</ol>\n");
            *in_ol = false;
        }
    };

    for block in blocks {
        match block {
            DocBlock::BulletItem(t) => {
                if in_ol {
                    html.push_str("</ol>\n");
                    in_ol = false;
                }
                if !in_ul {
                    html.push_str("<ul>\n");
                    in_ul = true;
                }
                html.push_str(&format!("  <li>{}</li>\n", render_inline_html(&t)));
            }
            DocBlock::OrderedItem(_, t) => {
                if in_ul {
                    html.push_str("</ul>\n");
                    in_ul = false;
                }
                if !in_ol {
                    html.push_str("<ol>\n");
                    in_ol = true;
                }
                html.push_str(&format!("  <li>{}</li>\n", render_inline_html(&t)));
            }
            other => {
                close_lists(&mut html, &mut in_ul, &mut in_ol);
                match other {
                    DocBlock::Heading(level, t) => {
                        heading_idx += 1;
                        let id = format!("sec-{}", heading_idx);
                        if level <= 2 {
                            toc.push((id.clone(), t.clone()));
                        }
                        html.push_str(&format!(
                            "<h{lvl} id=\"{id}\">{txt}</h{lvl}>\n",
                            lvl = level.clamp(1, 6),
                            id = id,
                            txt = render_inline_html(&t)
                        ));
                    }
                    DocBlock::Paragraph(t) => {
                        html.push_str(&format!("<p>{}</p>\n", render_inline_html(&t)));
                    }
                    DocBlock::Blockquote(t) => {
                        html.push_str(&format!(
                            "<blockquote><p>{}</p></blockquote>\n",
                            render_inline_html(&t)
                        ));
                    }
                    DocBlock::CodeBlock(code) => {
                        html.push_str(&format!(
                            "<pre><code>{}</code></pre>\n",
                            html_escape(&code)
                        ));
                    }
                    DocBlock::Rule => {
                        html.push_str("<hr />\n");
                    }
                    DocBlock::Table(rows) => {
                        html.push_str("<table>\n");
                        for (idx, row) in rows.iter().enumerate() {
                            if idx == 0 {
                                html.push_str("  <thead><tr>");
                                for cell in row {
                                    html.push_str(&format!("<th>{}</th>", render_inline_html(cell)));
                                }
                                html.push_str("</tr></thead>\n  <tbody>\n");
                            } else {
                                html.push_str("  <tr>");
                                for cell in row {
                                    html.push_str(&format!("<td>{}</td>", render_inline_html(cell)));
                                }
                                html.push_str("</tr>\n");
                            }
                        }
                        html.push_str("  </tbody>\n</table>\n");
                    }
                    DocBlock::BulletItem(_) | DocBlock::OrderedItem(_, _) => {}
                }
            }
        }
    }
    close_lists(&mut html, &mut in_ul, &mut in_ol);
    (html, toc)
}

pub fn generate_standalone_html(
    title: &str,
    content: &str,
    doc_kind: Option<&str>,
    prebuilt_html: Option<&str>,
) -> String {
    let body = if let Some(h) = prebuilt_html.filter(|s| !s.trim().is_empty()) {
        h.to_string()
    } else if doc_kind.map(|k| k.eq_ignore_ascii_case("fountain")).unwrap_or(false) {
        let (_, elements) = parse_fountain_for_fdx(content, None);
        let mut s = String::from("<div class=\"screenplay\">\n");
        for el in elements {
            let cls = el.kind.to_lowercase().replace(' ', "-");
            s.push_str(&format!(
                "  <p class=\"{}\">{}</p>\n",
                cls,
                html_escape(&el.text)
            ));
        }
        s.push_str("</div>\n");
        s
    } else {
        render_blocks_to_xhtml(content).0
    };

    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{title}</title>
  <style>
    body {{
      margin: 0 auto;
      max-width: 70ch;
      padding: 48px 28px 80px;
      background: #FAF8F4;
      color: #1F1E1B;
      font-family: Georgia, "Newsreader", "Iowan Old Style", serif;
      font-size: 18px;
      line-height: 1.7;
    }}
    h1, h2, h3, h4 {{
      font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif;
      letter-spacing: -0.02em;
      line-height: 1.25;
      margin-top: 1.8em;
    }}
    blockquote {{
      margin: 1.4em 0;
      padding: 0.2em 1.2em;
      border-left: 3px solid #B4532A;
      color: #5C584F;
      font-style: italic;
    }}
    pre {{
      background: #F2EFE8;
      padding: 16px;
      border-radius: 6px;
      overflow-x: auto;
      font-family: "IBM Plex Mono", ui-monospace, monospace;
      font-size: 14px;
    }}
    code {{
      font-family: "IBM Plex Mono", ui-monospace, monospace;
      font-size: 0.88em;
    }}
    table {{ width: 100%; border-collapse: collapse; margin: 1.5em 0; }}
    th, td {{ border-bottom: 1px solid #E5E0D5; padding: 8px 10px; text-align: left; }}
    .screenplay {{ font-family: "Courier Prime", "Courier New", monospace; font-size: 12pt; line-height: 1.2; }}
    .screenplay .scene-heading {{ font-weight: 700; text-transform: uppercase; margin-top: 1.4em; }}
    .screenplay .character {{ text-transform: uppercase; margin-left: 2.2in; margin-top: 1em; margin-bottom: 0; }}
    .screenplay .parenthetical {{ margin-left: 1.6in; margin-top: 0; margin-bottom: 0; }}
    .screenplay .dialogue {{ margin-left: 1.0in; margin-right: 1.5in; margin-top: 0; }}
    .screenplay .transition {{ text-align: right; text-transform: uppercase; margin-top: 1em; }}
    @media print {{
      body {{ background: #FFFFFF; padding: 0; max-width: none; }}
    }}
  </style>
</head>
<body>
{body}
</body>
</html>
"#,
        title = html_escape(title),
        body = body
    )
}

pub fn generate_epub_bytes(title: &str, author: Option<&str>, content: &str) -> Result<Vec<u8>, String> {
    let clean_title = if title.trim().is_empty() {
        "Untitled"
    } else {
        title.trim()
    };
    let clean_author = author
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Cadence Author");
    let modified = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let book_id = format!("urn:cadence:{}", Utc::now().timestamp_millis());

    let (body_xhtml, toc) = render_blocks_to_xhtml(content);
    let toc_items = if toc.is_empty() {
        format!(
            "      <li><a href=\"chapter.xhtml\">{}</a></li>\n",
            xml_escape(clean_title)
        )
    } else {
        toc.iter()
            .map(|(id, label)| {
                format!(
                    "      <li><a href=\"chapter.xhtml#{}\">{}</a></li>\n",
                    xml_escape(id),
                    xml_escape(label)
                )
            })
            .collect::<String>()
    };

    let container_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;

    let content_opf = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">{book_id}</dc:identifier>
    <dc:title>{title}</dc:title>
    <dc:creator>{author}</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">{modified}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="style" href="style.css" media-type="text/css"/>
    <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="chapter"/>
  </spine>
</package>"#,
        book_id = xml_escape(&book_id),
        title = xml_escape(clean_title),
        author = xml_escape(clean_author),
        modified = modified
    );

    let nav_xhtml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head>
  <meta charset="utf-8" />
  <title>Contents</title>
  <link rel="stylesheet" type="text/css" href="style.css" />
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol>
{toc_items}    </ol>
  </nav>
</body>
</html>"#
    );

    let style_css = r#"body { font-family: Georgia, serif; line-height: 1.65; margin: 1.2em; color: #1F1E1B; }
h1, h2, h3, h4 { font-family: sans-serif; line-height: 1.25; margin-top: 1.6em; }
blockquote { margin: 1em 0; padding-left: 1em; border-left: 3px solid #B4532A; font-style: italic; }
pre, code { font-family: monospace; font-size: 0.9em; }
table { width: 100%; border-collapse: collapse; margin: 1em 0; }
th, td { border-bottom: 1px solid #CCC; padding: 6px; text-align: left; }
"#;

    let chapter_xhtml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head>
  <meta charset="utf-8" />
  <title>{title}</title>
  <link rel="stylesheet" type="text/css" href="style.css" />
</head>
<body>
{body_xhtml}
</body>
</html>"#,
        title = xml_escape(clean_title),
        body_xhtml = body_xhtml
    );

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);

        // EPUB3 spec: `mimetype` MUST be the first file and uncompressed (Stored)
        let stored_opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file("mimetype", stored_opts)
            .map_err(|e| format!("EPUB zip error: {}", e))?;
        zip.write_all(b"application/epub+zip")
            .map_err(|e| format!("EPUB write error: {}", e))?;

        let deflated_opts =
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        for (name, data) in [
            ("META-INF/container.xml", container_xml.as_bytes()),
            ("OEBPS/content.opf", content_opf.as_bytes()),
            ("OEBPS/nav.xhtml", nav_xhtml.as_bytes()),
            ("OEBPS/style.css", style_css.as_bytes()),
            ("OEBPS/chapter.xhtml", chapter_xhtml.as_bytes()),
        ] {
            zip.start_file(name, deflated_opts)
                .map_err(|e| format!("EPUB zip error: {}", e))?;
            zip.write_all(data)
                .map_err(|e| format!("EPUB write error: {}", e))?;
        }

        zip.finish().map_err(|e| format!("EPUB finish error: {}", e))?;
    }

    Ok(cursor.into_inner())
}

// ================= SRT TIMED SUBTITLES (FROM .AV.MD / PROSE) =================

fn format_srt_time(total_ms: u64) -> String {
    let hours = total_ms / 3_600_000;
    let mins = (total_ms % 3_600_000) / 60_000;
    let secs = (total_ms % 60_000) / 1_000;
    let ms = total_ms % 1_000;
    format!("{:02}:{:02}:{:02},{:03}", hours, mins, secs, ms)
}

fn parse_silent_cue_seconds(line: &str) -> Option<f64> {
    // Matches `[PAUSE: 2s]` or `[B-ROLL: 4.5s]`
    let trimmed = line.trim();
    if !(trimmed.starts_with('[') && trimmed.ends_with(']')) {
        return None;
    }
    let inner = &trimmed[1..trimmed.len() - 1];
    for part in inner.split([':', ',', ' ']) {
        let p = part.trim().to_lowercase();
        if let Some(num_str) = p.strip_suffix('s') {
            if let Ok(sec) = num_str.parse::<f64>() {
                if sec > 0.0 && sec <= 600.0 {
                    return Some(sec);
                }
            }
        }
    }
    None
}

fn strip_inline_av_cues(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut in_bracket = false;
    for ch in line.chars() {
        match ch {
            '[' => in_bracket = true,
            ']' => in_bracket = false,
            _ if !in_bracket => out.push(ch),
            _ => {}
        }
    }
    // Strip basic markdown emphasis markers for clean subtitle text
    out.replace("**", "")
        .replace("__", "")
        .replace('*', "")
        .replace('`', "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn generate_srt(content: &str, speaking_wpm: u32) -> String {
    let wpm = speaking_wpm.clamp(80, 260) as f64;
    let ms_per_word = 60_000.0 / wpm;
    let body = strip_frontmatter(content);

    let mut srt = String::new();
    let mut cue_idx: usize = 0;
    let mut cursor_ms: u64 = 0;

    for raw_line in body.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("---") {
            continue;
        }
        // Standalone non-spoken visual/audio cue line
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            if let Some(sec) = parse_silent_cue_seconds(trimmed) {
                cursor_ms += (sec * 1000.0) as u64;
            }
            continue;
        }
        // Skip speaker-less stage notes
        let spoken = strip_inline_av_cues(trimmed.trim_start_matches('>').trim());
        if spoken.is_empty() {
            continue;
        }

        let words: Vec<&str> = spoken.split_whitespace().collect();
        // Chunk into readable ~10-word subtitle captions
        for chunk in words.chunks(10) {
            cue_idx += 1;
            let text = chunk.join(" ");
            let duration_ms = ((chunk.len() as f64) * ms_per_word).max(900.0) as u64;
            let start_ms = cursor_ms;
            let end_ms = cursor_ms + duration_ms;
            cursor_ms = end_ms + 80; // brief breathing gap between captions

            // Wrap into 2 balanced lines if > 42 chars
            let formatted = if text.len() > 42 && chunk.len() >= 4 {
                let mid = chunk.len() / 2;
                format!("{}\n{}", chunk[..mid].join(" "), chunk[mid..].join(" "))
            } else {
                text
            };

            srt.push_str(&format!(
                "{}\n{} --> {}\n{}\n\n",
                cue_idx,
                format_srt_time(start_ms),
                format_srt_time(end_ms),
                formatted
            ));
        }
    }

    srt
}

// ================= PDF VIA TYPST OR PANDOC =================

fn escape_typst(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' | '#' | '*' | '_' | '`' | '$' | '<' | '>' | '@' | '[' | ']' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

fn build_typst_source(title: &str, content: &str, doc_kind: Option<&str>) -> String {
    let is_fountain = doc_kind
        .map(|k| k.eq_ignore_ascii_case("fountain"))
        .unwrap_or(false);

    if is_fountain {
        let (_, elements) = parse_fountain_for_fdx(content, None);
        let mut src = String::from(
            "#set page(paper: \"us-letter\", margin: (left: 1.5in, right: 1in, top: 1in, bottom: 1in), numbering: \"1.\")\n\
             #set text(font: (\"Courier Prime\", \"Courier New\", \"DejaVu Sans Mono\"), size: 12pt)\n\
             #set par(leading: 0.45em)\n\n",
        );
        for el in elements {
            match el.kind.as_str() {
                "Scene Heading" => {
                    src.push_str(&format!(
                        "#v(1em)\n*{}*\n#v(0.4em)\n",
                        escape_typst(&el.text.to_uppercase())
                    ));
                }
                "Character" => {
                    src.push_str(&format!(
                        "#v(0.8em)\n#pad(left: 2.2in)[{}]\n",
                        escape_typst(&el.text.to_uppercase())
                    ));
                }
                "Parenthetical" => {
                    src.push_str(&format!(
                        "#pad(left: 1.6in)[{}]\n",
                        escape_typst(&el.text)
                    ));
                }
                "Dialogue" => {
                    src.push_str(&format!(
                        "#pad(left: 1in, right: 1.5in)[{}]\n",
                        escape_typst(&el.text)
                    ));
                }
                "Transition" => {
                    src.push_str(&format!(
                        "#v(0.6em)\n#align(right)[*{}*]\n",
                        escape_typst(&el.text.to_uppercase())
                    ));
                }
                _ => {
                    src.push_str(&format!("\n{}\n\n", escape_typst(&el.text)));
                }
            }
        }
        return src;
    }

    let blocks = parse_markdown_blocks(content);
    let mut src = format!(
        "#set page(paper: \"us-letter\", margin: 1in, numbering: \"1\")\n\
         #set text(font: (\"Georgia\", \"Liberation Serif\", \"DejaVu Serif\"), size: 11pt)\n\
         #set par(leading: 0.72em, justify: false)\n\
         #set heading(numbering: none)\n\n"
    );

    let has_h1 = blocks.iter().any(|b| matches!(b, DocBlock::Heading(1, _)));
    if !has_h1 && !title.trim().is_empty() {
        src.push_str(&format!("= {}\n\n", escape_typst(title)));
    }

    for block in blocks {
        match block {
            DocBlock::Heading(lvl, t) => {
                let prefix = "=".repeat((lvl as usize).clamp(1, 6));
                src.push_str(&format!("{} {}\n\n", prefix, escape_typst(&t)));
            }
            DocBlock::Paragraph(t) => {
                src.push_str(&format!("{}\n\n", escape_typst(&t)));
            }
            DocBlock::Blockquote(t) => {
                src.push_str(&format!(
                    "#pad(left: 1.5em)[#emph[{}]]\n\n",
                    escape_typst(&t)
                ));
            }
            DocBlock::BulletItem(t) => {
                src.push_str(&format!("- {}\n", escape_typst(&t)));
            }
            DocBlock::OrderedItem(_, t) => {
                src.push_str(&format!("+ {}\n", escape_typst(&t)));
            }
            DocBlock::CodeBlock(code) => {
                src.push_str(&format!("```\n{}\n```\n\n", code.replace("```", "` ` `")));
            }
            DocBlock::Rule => {
                src.push_str("#line(length: 100%, stroke: 0.5pt + gray)\n\n");
            }
            DocBlock::Table(rows) => {
                if let Some(first) = rows.first() {
                    let cols = first.len().max(1);
                    src.push_str(&format!("#table(columns: {}, ", cols));
                    for row in rows {
                        for cell in row {
                            src.push_str(&format!("[{}], ", escape_typst(&cell)));
                        }
                    }
                    src.push_str(")\n\n");
                }
            }
        }
    }

    src
}

async fn try_export_pdf_cli(
    req: &ExportDocumentRequest,
    out_pdf_path: &Path,
) -> Result<(String, Vec<u8>), String> {
    let ts = Utc::now().timestamp_nanos_opt().unwrap_or(0);
    let tmp_dir = std::env::temp_dir().join(format!("cadence-pdf-{}", ts));
    std::fs::create_dir_all(&tmp_dir)
        .map_err(|e| format!("Failed to prepare PDF scratch dir: {}", e))?;

    // 1. Prefer Typst if installed
    if let Some(typst_bin) = resolve_binary("typst", None).await {
        let typ_in = tmp_dir.join("document.typ");
        let typ_src = build_typst_source(&req.title, &req.content, req.doc_kind.as_deref());
        std::fs::write(&typ_in, typ_src.as_bytes())
            .map_err(|e| format!("Failed to write Typst source: {}", e))?;

        let mut cmd = Command::new(&typst_bin);
        cmd.args(["compile"])
            .arg(&typ_in)
            .arg(out_pdf_path)
            .env("PATH", augmented_path_env())
            .stdin(std::process::Stdio::null());

        let out = tokio::time::timeout(Duration::from_secs(30), cmd.output())
            .await
            .map_err(|_| "Typst PDF compilation timed out.".to_string())?
            .map_err(|e| format!("Failed to invoke Typst: {}", e))?;

        let _ = std::fs::remove_dir_all(&tmp_dir);

        if out.status.success() {
            let bytes = std::fs::read(out_pdf_path)
                .map_err(|e| format!("Failed to read compiled PDF: {}", e))?;
            return Ok(("typst".into(), bytes));
        }
        return Err(format!(
            "Typst failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }

    // 2. Fallback to Pandoc if installed
    if let Some(pandoc_bin) = resolve_binary("pandoc", None).await {
        let md_in = tmp_dir.join("document.md");
        std::fs::write(&md_in, req.content.as_bytes())
            .map_err(|e| format!("Failed to write Pandoc source: {}", e))?;

        let mut cmd = Command::new(&pandoc_bin);
        cmd.arg(&md_in)
            .arg("-o")
            .arg(out_pdf_path)
            .arg("--metadata")
            .arg(format!("title={}", req.title))
            .env("PATH", augmented_path_env())
            .stdin(std::process::Stdio::null());

        let out = tokio::time::timeout(Duration::from_secs(30), cmd.output())
            .await
            .map_err(|_| "Pandoc PDF conversion timed out.".to_string())?
            .map_err(|e| format!("Failed to invoke Pandoc: {}", e))?;

        let _ = std::fs::remove_dir_all(&tmp_dir);

        if out.status.success() {
            let bytes = std::fs::read(out_pdf_path)
                .map_err(|e| format!("Failed to read Pandoc PDF: {}", e))?;
            return Ok(("pandoc".into(), bytes));
        }
        return Err(format!(
            "Pandoc PDF failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }

    // 3. Fallback to headless Chrome / Chromium / Edge / Brave (preserves full Cadence HTML & Fountain CSS!)
    let browser_candidates: Vec<PathBuf> = {
        #[allow(unused_mut)]
        let mut c = Vec::new();
        #[cfg(target_os = "macos")]
        {
            c.push(PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
            c.push(PathBuf::from("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"));
            c.push(PathBuf::from("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"));
            c.push(PathBuf::from("/Applications/Chromium.app/Contents/MacOS/Chromium"));
        }
        #[cfg(target_os = "windows")]
        {
            c.push(PathBuf::from(r"C:\Program Files\Google\Chrome\Application\chrome.exe"));
            c.push(PathBuf::from(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"));
            c.push(PathBuf::from(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"));
            c.push(PathBuf::from(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"));
        }
        c
    };

    let mut headless_bin: Option<String> = browser_candidates
        .into_iter()
        .find(|p| p.exists())
        .map(|p| p.to_string_lossy().into_owned());

    if headless_bin.is_none() {
        for bin_name in ["google-chrome", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"] {
            if let Some(found) = resolve_binary(bin_name, None).await {
                headless_bin = Some(found.to_string_lossy().into_owned());
                break;
            }
        }
    }

    if let Some(browser_bin) = headless_bin {
        let html_str = generate_standalone_html(
            &req.title,
            &req.content,
            req.doc_kind.as_deref(),
            req.html.as_deref(),
        );
        let html_in = tmp_dir.join("cadence-export.html");
        if std::fs::write(&html_in, html_str.as_bytes()).is_ok() {
            let file_url = format!(
                "file://{}",
                html_in.to_string_lossy().replace('\\', "/")
            );
            let mut cmd = Command::new(&browser_bin);
            cmd.arg("--headless=new")
                .arg("--disable-gpu")
                .arg("--no-sandbox")
                .arg("--no-pdf-header-footer")
                .arg(format!("--print-to-pdf={}", out_pdf_path.to_string_lossy()))
                .arg(&file_url)
                .stdin(std::process::Stdio::null());

            if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(30), cmd.output()).await {
                if out.status.success() && out_pdf_path.exists() {
                    if let Ok(bytes) = std::fs::read(out_pdf_path) {
                        let _ = std::fs::remove_dir_all(&tmp_dir);
                        return Ok(("headless-chromium".into(), bytes));
                    }
                }
            }
        }
    }

    let _ = std::fs::remove_dir_all(&tmp_dir);
    Err("NO_PDF_CLI".into())
}

#[tauri::command]
pub async fn export_document_file(req: ExportDocumentRequest) -> Result<ExportDocumentResult, String> {
    let fmt = req.format.trim().trim_start_matches('.').to_lowercase();
    let title = if req.title.trim().is_empty() {
        "Untitled".to_string()
    } else {
        req.title.trim().to_string()
    };

    if fmt == "pdf" {
        let target_path = match req.output_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => PathBuf::from(p),
            None => std::env::temp_dir().join(format!(
                "cadence-export-{}.pdf",
                Utc::now().timestamp_millis()
            )),
        };
        if let Some(parent) = target_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        match try_export_pdf_cli(&req, &target_path).await {
            Ok((engine, bytes)) => {
                let bytes_len = bytes.len();
                let (final_path, data_base64) = if req.output_path.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) {
                    (Some(target_path.to_string_lossy().into_owned()), None)
                } else {
                    let _ = std::fs::remove_file(&target_path);
                    (None, Some(STANDARD.encode(&bytes)))
                };
                return Ok(ExportDocumentResult {
                    ok: true,
                    format: "pdf".into(),
                    path: final_path,
                    bytes_written: bytes_len,
                    mime_type: "application/pdf".into(),
                    data_base64,
                    engine: engine.clone(),
                    fallback_print: false,
                    message: format!("Exported PDF using local {}.", engine),
                });
            }
            Err(err) => {
                let msg = if err == "NO_PDF_CLI" {
                    "Neither Typst nor Pandoc is installed locally. Use Print to PDF fallback or install Typst (`brew install typst`).".to_string()
                } else {
                    format!("Local PDF CLI failed ({}). Use Print to PDF fallback.", err)
                };
                return Ok(ExportDocumentResult {
                    ok: false,
                    format: "pdf".into(),
                    path: None,
                    bytes_written: 0,
                    mime_type: "application/pdf".into(),
                    data_base64: None,
                    engine: "print-fallback".into(),
                    fallback_print: true,
                    message: msg,
                });
            }
        }
    }

    let (bytes, mime_type, canonical_fmt): (Vec<u8>, &str, &str) = match fmt.as_str() {
        "fdx" => {
            let xml = req
                .fdx_xml
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| generate_fdx_xml(&title, &req.content, req.fountain_json.as_ref()));
            (xml.into_bytes(), "application/xml", "fdx")
        }
        "docx" => {
            let data = generate_docx_bytes(&title, &req.content, req.doc_kind.as_deref())?;
            (
                data,
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "docx",
            )
        }
        "epub" => {
            let data = generate_epub_bytes(&title, req.author.as_deref(), &req.content)?;
            (data, "application/epub+zip", "epub")
        }
        "html" | "htm" => {
            let html = generate_standalone_html(
                &title,
                &req.content,
                req.doc_kind.as_deref(),
                req.html.as_deref(),
            );
            (html.into_bytes(), "text/html; charset=utf-8", "html")
        }
        "fountain" => (req.content.as_bytes().to_vec(), "text/plain; charset=utf-8", "fountain"),
        "md" | "markdown" => (
            req.content.as_bytes().to_vec(),
            "text/markdown; charset=utf-8",
            "md",
        ),
        "srt" => {
            let wpm = req.speaking_wpm.unwrap_or(150);
            let srt = generate_srt(&req.content, wpm);
            (srt.into_bytes(), "application/x-subrip; charset=utf-8", "srt")
        }
        other => return Err(format!("Unsupported export format: '{}'", other)),
    };

    let bytes_written = bytes.len();
    if let Some(out_str) = req.output_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let out_path = PathBuf::from(out_str);
        atomic_write_bytes(&out_path, &bytes)
            .map_err(|e| format!("Failed to save export to '{}': {}", out_str, e))?;
        Ok(ExportDocumentResult {
            ok: true,
            format: canonical_fmt.into(),
            path: Some(out_str.to_string()),
            bytes_written,
            mime_type: mime_type.into(),
            data_base64: None,
            engine: "native".into(),
            fallback_print: false,
            message: format!("Exported .{} to {}", canonical_fmt, out_str),
        })
    } else {
        Ok(ExportDocumentResult {
            ok: true,
            format: canonical_fmt.into(),
            path: None,
            bytes_written,
            mime_type: mime_type.into(),
            data_base64: Some(STANDARD.encode(&bytes)),
            engine: "native".into(),
            fallback_print: false,
            message: format!("Generated .{} ({} bytes)", canonical_fmt, bytes_written),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zip::ZipArchive;

    #[test]
    fn generates_valid_fdx_xml() {
        let script = "Title: Night Shift\nAuthor: Ada\n\nINT. STUDIO - NIGHT\n\nRain taps the glass.\n\nCLARA\n(softly)\nWe keep going.\n\nCUT TO:";
        let xml = generate_fdx_xml("Night Shift", script, None);
        assert!(xml.contains("<FinalDraft DocumentType=\"Script\""));
        assert!(xml.contains("Type=\"Scene Heading\""));
        assert!(xml.contains("Type=\"Character\""));
        assert!(xml.contains("Type=\"Parenthetical\""));
        assert!(xml.contains("Type=\"Dialogue\""));
        assert!(xml.contains("Type=\"Transition\""));
    }

    #[test]
    fn generates_valid_docx_and_epub_archives() {
        let md = "# Chapter One\n\nHello **bold** and *italic* with `code`.\n\n> A quiet quote.\n\n- Item A\n- Item B\n\n| Col1 | Col2 |\n| --- | --- |\n| A | B |\n";

        let docx = generate_docx_bytes("Chapter One", md, Some("markdown")).unwrap();
        let mut docx_zip = ZipArchive::new(Cursor::new(docx)).unwrap();
        assert!(docx_zip.by_name("[Content_Types].xml").is_ok());
        assert!(docx_zip.by_name("_rels/.rels").is_ok());
        assert!(docx_zip.by_name("word/styles.xml").is_ok());
        assert!(docx_zip.by_name("word/document.xml").is_ok());

        let epub = generate_epub_bytes("Chapter One", Some("Ada"), md).unwrap();
        let mut epub_zip = ZipArchive::new(Cursor::new(epub)).unwrap();
        {
            let mime = epub_zip.by_index(0).unwrap();
            assert_eq!(mime.name(), "mimetype");
            assert_eq!(mime.compression(), CompressionMethod::Stored);
        }
        assert!(epub_zip.by_name("META-INF/container.xml").is_ok());
        assert!(epub_zip.by_name("OEBPS/content.opf").is_ok());
        assert!(epub_zip.by_name("OEBPS/nav.xhtml").is_ok());
        assert!(epub_zip.by_name("OEBPS/chapter.xhtml").is_ok());
    }

    #[test]
    fn generates_timed_srt_from_av_script() {
        let av = "# Hook\n[CAMERA: Close-up]\n[PAUSE: 2s]\nPlain text outlives every proprietary app you have ever loved.\n[B-ROLL: 3s]\nHere is why.";
        let srt = generate_srt(av, 150);
        assert!(srt.contains("1\n00:00:02,000 --> "));
        assert!(srt.contains("Plain text outlives"));
        assert!(srt.contains("Here is why."));
    }
}

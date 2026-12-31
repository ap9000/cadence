import type { OutlineItem } from '../types';
import {
  extractInlineTagsFromLine,
  parseInlineMarkdown,
  unescapeInlineMarkdown,
  type RichInlineNode,
} from './inlineMarkdown';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function unescapeHtmlBasic(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

/**
 * Strips ASCII control characters (<= 0x20) and lowercases a URL for safe protocol checks.
 */
function normalizeUrlForProtocolCheck(rawUrl: string): string {
  let out = '';
  for (let i = 0; i < rawUrl.length; i++) {
    const code = rawUrl.charCodeAt(i);
    if (code > 0x20) {
      out += rawUrl[i].toLowerCase();
    }
  }
  return out;
}

/**
 * Sanitizes URLs for `<a href>` — allows http(s), mailto, hash anchors, and relative paths.
 * Explicitly blocks `javascript:`, `vbscript:`, and `data:` protocols.
 */
function sanitizeLinkUrl(rawUrl: string): string | null {
  const url = rawUrl.trim();
  if (!url) return null;
  const compact = normalizeUrlForProtocolCheck(url);
  if (
    compact.startsWith('javascript:') ||
    compact.startsWith('vbscript:') ||
    compact.startsWith('data:')
  ) {
    return null;
  }
  if (
    /^https?:\/\//i.test(url) ||
    /^mailto:/i.test(url) ||
    url.startsWith('#') ||
    url.startsWith('/') ||
    url.startsWith('./') ||
    url.startsWith('../')
  ) {
    return url;
  }
  // Allow simple relative filenames without a protocol colon
  if (!/^[a-z][a-z0-9+.-]*:/i.test(compact)) {
    return url;
  }
  return null;
}

/**
 * Sanitizes URLs for `<img src>` — allows http(s), Tauri `asset://`, relative paths,
 * and safe raster `data:image/(png|jpeg|jpg|gif|webp|avif);base64,` URIs.
 * Never permits `javascript:`, `vbscript:`, or `data:image/svg+xml`.
 */
function sanitizeImageUrl(rawUrl: string): string | null {
  const url = rawUrl.trim();
  if (!url) return null;
  const compact = normalizeUrlForProtocolCheck(url);
  if (compact.startsWith('javascript:') || compact.startsWith('vbscript:')) {
    return null;
  }
  if (compact.startsWith('data:')) {
    return /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=]+$/i.test(compact)
      ? url
      : null;
  }
  if (
    /^https?:\/\//i.test(url) ||
    /^asset:\/\//i.test(url) ||
    url.startsWith('/') ||
    url.startsWith('./') ||
    url.startsWith('../')
  ) {
    return url;
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(compact)) {
    return url;
  }
  return null;
}

function sanitizeFootnoteId(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '-');
}

interface FootnoteContext {
  definitions: Map<string, { text: string; line: number }>;
  order: string[];
  indexById: Map<string, number>;
}

function renderInlineSlice(
  raw: string,
  start: number,
  end: number,
  nodes: RichInlineNode[],
  fnCtx?: FootnoteContext
): string {
  let out = '';
  let cursor = start;

  for (const node of nodes) {
    if (node.from > cursor) {
      out += escapeHtml(unescapeInlineMarkdown(raw.slice(cursor, node.from)));
    }
    const innerStart = node.from + node.openLen;
    const innerEnd = node.to - node.closeLen;

    if (node.kind === 'code') {
      out += `<code>${escapeHtml(raw.slice(innerStart, innerEnd))}</code>`;
    } else if (node.kind === 'image') {
      const alt = escapeHtml(unescapeInlineMarkdown(node.label ?? raw.slice(innerStart, innerEnd)));
      const srcRaw = node.target ?? raw.slice(innerEnd + 2, node.to - 1);
      const safeSrc = sanitizeImageUrl(srcRaw);
      if (safeSrc) {
        out += `<img src="${escapeHtml(safeSrc)}" alt="${alt}" loading="lazy" />`;
      } else {
        out += escapeHtml(raw.slice(node.from, node.to));
      }
    } else if (node.kind === 'link') {
      const label = escapeHtml(unescapeInlineMarkdown(node.label ?? raw.slice(innerStart, innerEnd)));
      const urlRaw = node.target ?? raw.slice(innerEnd + 2, node.to - 1);
      const safeUrl = sanitizeLinkUrl(urlRaw);
      if (safeUrl) {
        const isExternal = /^https?:\/\//i.test(safeUrl);
        out += isExternal
          ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noreferrer">${label}</a>`
          : `<a href="${escapeHtml(safeUrl)}">${label}</a>`;
      } else {
        out += escapeHtml(raw.slice(node.from, node.to));
      }
    } else if (node.kind === 'wikilink') {
      const target = node.target ?? raw.slice(innerStart, innerEnd);
      const label = node.label ?? target;
      out += `<span class="md-wikilink" data-wikilink="${escapeHtml(target)}" role="link" tabindex="0">${escapeHtml(label)}</span>`;
    } else if (node.kind === 'footnote') {
      const id = node.target ?? raw.slice(innerStart, innerEnd);
      let displayLabel = id;
      if (fnCtx) {
        let num = fnCtx.indexById.get(id);
        if (num === undefined) {
          fnCtx.order.push(id);
          num = fnCtx.order.length;
          fnCtx.indexById.set(id, num);
        }
        displayLabel = String(num);
      }
      const safeId = sanitizeFootnoteId(id);
      out += `<sup class="md-footnote-ref" id="fnref-${safeId}"><a href="#fn-${safeId}" data-footnote="${escapeHtml(id)}">[${escapeHtml(displayLabel)}]</a></sup>`;
    } else {
      const innerHtml = renderInlineSlice(raw, innerStart, innerEnd, node.children || [], fnCtx);
      if (node.kind === 'bold-italic') out += `<strong><em>${innerHtml}</em></strong>`;
      else if (node.kind === 'bold') out += `<strong>${innerHtml}</strong>`;
      else if (node.kind === 'italic') out += `<em>${innerHtml}</em>`;
      else if (node.kind === 'underline') out += `<u>${innerHtml}</u>`;
      else if (node.kind === 'strike') out += `<del>${innerHtml}</del>`;
      else if (node.kind === 'highlight') out += `<mark class="md-highlight">${innerHtml}</mark>`;
    }

    cursor = node.to;
  }

  if (cursor < end) {
    out += escapeHtml(unescapeInlineMarkdown(raw.slice(cursor, end)));
  }
  return out;
}

function renderInline(raw: string, fnCtx?: FootnoteContext): string {
  return renderInlineSlice(
    raw,
    0,
    raw.length,
    parseInlineMarkdown(raw, { mode: 'markdown', wikilinks: true, footnotes: true }),
    fnCtx
  );
}

/**
 * Returns the 0-indexed line index immediately after a leading YAML frontmatter block,
 * or 0 if no valid YAML frontmatter is present.
 */
function findFrontmatterEnd(lines: string[]): number {
  if (lines.length < 3 || lines[0].trim() !== '---') return 0;
  let hasKeyValue = false;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === '---' || trimmed === '...') {
      return hasKeyValue ? i + 1 : 0;
    }
    if (/^[A-Za-z0-9_-]+\s*:/.test(trimmed)) {
      hasKeyValue = true;
    }
  }
  return 0;
}

function matchFenceOpen(trimmed: string): { char: '`' | '~'; len: number; lang: string } | null {
  const m = trimmed.match(/^(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)/);
  if (!m) return null;
  const char = m[1][0] as '`' | '~';
  // Backtick info strings cannot contain backticks
  if (char === '`' && trimmed.slice(m[1].length).includes('`')) return null;
  return { char, len: m[1].length, lang: m[2] || '' };
}

function isFenceClose(trimmed: string, fence: { char: '`' | '~'; len: number }): boolean {
  const re = fence.char === '`' ? /^`{3,}\s*$/ : /^~{3,}\s*$/;
  if (!re.test(trimmed)) return false;
  return trimmed.trim().length >= fence.len;
}

/**
 * Splits a GFM table row into cells, respecting escaped pipes `\|` and inline code `` `a|b` ``.
 */
function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let cur = '';
  let inCode = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

type TableAlign = 'left' | 'center' | 'right' | null;

function parseTableSeparator(line: string): TableAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|') && !/^:?-{3,}:?$/.test(trimmed)) return null;
  if (!/^[\s|:-]+$/.test(trimmed)) return null;

  const cells = splitTableCells(trimmed);
  if (cells.length === 0) return null;

  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) aligns.push('center');
    else if (right) aligns.push('right');
    else if (left) aligns.push('left');
    else aligns.push(null);
  }
  return aligns;
}

function normalizeIndent(ws: string): number {
  let count = 0;
  for (const ch of ws) {
    count += ch === '\t' ? 2 : 1;
  }
  return count;
}

/**
 * Extracts H1–H6 headings for the Outline sidebar, properly skipping YAML frontmatter
 * and fenced code blocks so `# comments` inside code fences never pollute the Outline.
 */
export function extractMarkdownOutline(content: string): OutlineItem[] {
  const lines = content.split('\n');
  const items: OutlineItem[] = [];
  const startIdx = findFrontmatterEnd(lines);
  let fence: { char: '`' | '~'; len: number } | null = null;

  for (let idx = startIdx; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (fence) {
      if (isFenceClose(trimmed, fence)) fence = null;
      continue;
    }
    const open = matchFenceOpen(trimmed);
    if (open) {
      fence = open;
      continue;
    }

    const m = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (m) {
      items.push({
        id: `h-${idx + 1}`,
        label: m[2].trim(),
        line: idx + 1,
        level: m[1].length,
        kind: 'heading',
      });
    }
  }
  return items;
}

/**
 * Parses YAML frontmatter `tags:` and `aliases:` (inline `[a, b]` or multiline `- a` lists)
 * for read-only interop with Obsidian, Astro, Hugo, and Jekyll vaults.
 */
export function extractFrontmatterMeta(content: string): { tags: string[]; aliases: string[] } {
  const lines = content.split('\n');
  const endIdx = findFrontmatterEnd(lines);
  if (endIdx <= 1) return { tags: [], aliases: [] };

  const fmLines = lines.slice(1, endIdx - 1);
  const tags: string[] = [];
  const aliases: string[] = [];

  const pushClean = (target: string[], raw: string, stripHash: boolean) => {
    const clean = raw.trim().replace(/^['"]|['"]$/g, '').trim();
    if (!clean) return;
    const val = stripHash ? clean.replace(/^#+/, '') : clean;
    if (val && !target.some((x) => x.toLowerCase() === val.toLowerCase())) {
      target.push(val);
    }
  };

  let activeKey: 'tags' | 'aliases' | null = null;
  for (const line of fmLines) {
    const keyMatch = line.match(/^(tags|tag|aliases|alias)\s*:\s*(.*)$/i);
    if (keyMatch) {
      const k = keyMatch[1].toLowerCase();
      activeKey = k.startsWith('tag') ? 'tags' : 'aliases';
      const rest = keyMatch[2].trim();
      if (rest) {
        const bracketed = rest.startsWith('[') && rest.endsWith(']') ? rest.slice(1, -1) : rest;
        for (const item of bracketed.split(',')) {
          pushClean(activeKey === 'tags' ? tags : aliases, item, activeKey === 'tags');
        }
        activeKey = null;
      }
      continue;
    }
    if (activeKey) {
      const listMatch = line.match(/^\s*-\s+(.+)$/);
      if (listMatch) {
        pushClean(activeKey === 'tags' ? tags : aliases, listMatch[1], activeKey === 'tags');
      } else if (/^\S/.test(line)) {
        activeKey = null;
      }
    }
  }

  return { tags, aliases };
}

/**
 * Extracts unique inline `#tag` / `#nested/subtopic` tags plus YAML frontmatter `tags:`,
 * ignoring fenced code blocks, inline code, URLs, and Markdown headings.
 */
export function extractInlineTags(content: string): string[] {
  const lines = content.split('\n');
  const startIdx = findFrontmatterEnd(lines);
  let fence: { char: '`' | '~'; len: number } | null = null;
  const seenLower = new Set<string>();
  const tags: string[] = [];

  for (const fmTag of extractFrontmatterMeta(content).tags) {
    const key = fmTag.toLowerCase();
    if (!seenLower.has(key)) {
      seenLower.add(key);
      tags.push(fmTag);
    }
  }

  for (let idx = startIdx; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (fence) {
      if (isFenceClose(trimmed, fence)) fence = null;
      continue;
    }
    const open = matchFenceOpen(trimmed);
    if (open) {
      fence = open;
      continue;
    }

    for (const tag of extractInlineTagsFromLine(line)) {
      const key = tag.toLowerCase();
      if (!seenLower.has(key)) {
        seenLower.add(key);
        tags.push(tag);
      }
    }
  }

  return tags;
}

/**
 * Extracts unique `[[WikiLink]]` / `[[target|label]]` target note names from a Markdown document,
 * ignoring YAML frontmatter, fenced code blocks, and inline code spans.
 */
export function extractWikiLinks(content: string): string[] {
  const lines = content.split('\n');
  const startIdx = findFrontmatterEnd(lines);
  let fence: { char: '`' | '~'; len: number } | null = null;
  const seenLower = new Set<string>();
  const links: string[] = [];

  const collectNodes = (nodes: RichInlineNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'wikilink' && node.target) {
        const key = node.target.toLowerCase();
        if (!seenLower.has(key)) {
          seenLower.add(key);
          links.push(node.target);
        }
      }
      if (node.children && node.children.length > 0) {
        collectNodes(node.children);
      }
    }
  };

  for (let idx = startIdx; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (fence) {
      if (isFenceClose(trimmed, fence)) fence = null;
      continue;
    }
    const open = matchFenceOpen(trimmed);
    if (open) {
      fence = open;
      continue;
    }

    collectNodes(parseInlineMarkdown(line, { mode: 'markdown', wikilinks: true, footnotes: false }));
  }

  return links;
}

/**
 * Finds the exclusive 0-indexed end line of the Markdown section starting at `headingIdx`,
 * encompassing all nested subheadings (deeper `#` level) and body lines until the next
 * heading of equal or higher level (skipping fenced code blocks).
 */
function findSectionEnd(lines: string[], headingIdx: number, level: number): number {
  let fence: { char: '`' | '~'; len: number } | null = null;
  for (let i = headingIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (fence) {
      if (isFenceClose(trimmed, fence)) fence = null;
      continue;
    }
    const open = matchFenceOpen(trimmed);
    if (open) {
      fence = open;
      continue;
    }
    const h = lines[i].match(/^(#{1,6})\s+/);
    if (h && h[1].length <= level) {
      return i;
    }
  }
  return lines.length;
}

/**
 * Moves the Markdown section headed at 1-indexed `fromLine` (including all its nested
 * subheadings and body content) to the position of 1-indexed `toLine` for Outline drag-reorder.
 * - Dragging UP (`toLine < fromLine`) places the moved section before `toLine`.
 * - Dragging DOWN (`toLine > fromLine`) onto a target heading places the moved section after
 *   that target heading's section (allowing adjacent section swaps cleanly).
 */
export function reorderMarkdownSection(
  content: string,
  fromLine: number,
  toLine: number
): string {
  const lines = content.split('\n');
  const fromIdx = fromLine - 1;
  if (fromIdx < 0 || fromIdx >= lines.length) return content;

  const fromHeading = lines[fromIdx].match(/^(#{1,6})\s+/);
  if (!fromHeading) return content;
  const fromLevel = fromHeading[1].length;
  const sectionEnd = findSectionEnd(lines, fromIdx, fromLevel);

  const clampedToIdx = Math.max(0, Math.min(lines.length, toLine - 1));
  // Dropping inside its own section (including onto itself or its child subheadings) is a no-op
  if (clampedToIdx >= fromIdx && clampedToIdx < sectionEnd) {
    return content;
  }

  let rawTargetIdx = clampedToIdx;
  if (clampedToIdx >= sectionEnd && clampedToIdx < lines.length) {
    const targetHeading = lines[clampedToIdx].match(/^(#{1,6})\s+/);
    if (targetHeading) {
      rawTargetIdx = findSectionEnd(lines, clampedToIdx, targetHeading[1].length);
    }
  }

  const section = lines.slice(fromIdx, sectionEnd);
  const rest = [...lines.slice(0, fromIdx), ...lines.slice(sectionEnd)];

  const insertIdx =
    rawTargetIdx > fromIdx
      ? Math.max(0, Math.min(rest.length, rawTargetIdx - section.length))
      : Math.max(0, Math.min(rest.length, rawTargetIdx));

  // Ensure clean blank-line separation when splicing between non-empty lines
  const before = rest.slice(0, insertIdx);
  const after = rest.slice(insertIdx);
  const moved = [...section];

  if (before.length > 0 && before[before.length - 1].trim() !== '') {
    before.push('');
  }
  if (after.length > 0 && after[0].trim() !== '' && moved[moved.length - 1].trim() !== '') {
    moved.push('');
  }

  return [...before, ...moved, ...after].join('\n');
}

/**
 * Strips a leading `<h1>...</h1>` from rendered HTML (for Preview / Export headers that already
 * display the document title). When `title` is supplied, only strips the leading `<h1>` if its
 * plain text matches `title` (case-insensitive, ignoring `.md` / `.av.md` extensions).
 */
export function stripLeadingH1(html: string, title?: string): string {
  const m = html.match(/^\s*<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>\s*/i);
  if (!m) return html;
  if (title === undefined) {
    return html.slice(m[0].length);
  }
  const h1Text = unescapeHtmlBasic(m[1].replace(/<[^>]+>/g, '')).trim().toLowerCase();
  const normTitle = title
    .replace(/\.(?:av\.md|md|markdown|fountain)$/i, '')
    .trim()
    .toLowerCase();
  if (h1Text === normTitle) {
    return html.slice(m[0].length);
  }
  return html;
}

const CALLOUT_LABELS: Record<string, string> = {
  NOTE: 'Note',
  TIP: 'Tip',
  IMPORTANT: 'Important',
  WARNING: 'Warning',
  CAUTION: 'Caution',
};

function renderBlockquoteBuffer(
  quoteLines: string[],
  startLine: number,
  fnCtx: FootnoteContext
): string {
  if (quoteLines.length === 0) return '';

  const firstTrimmed = quoteLines[0].trim();
  const calloutMatch = firstTrimmed.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+(.*))?$/i);

  const renderQuoteParagraphs = (bodyLines: string[]): string => {
    const chunks: string[] = [];
    let pBuf: string[] = [];
    const flush = () => {
      if (pBuf.length > 0) {
        chunks.push(`<p>${renderInline(pBuf.join(' '), fnCtx)}</p>`);
        pBuf = [];
      }
    };
    for (const l of bodyLines) {
      if (!l.trim()) flush();
      else pBuf.push(l.trim());
    }
    flush();
    return chunks.join('\n');
  };

  if (calloutMatch) {
    const typeUpper = calloutMatch[1].toUpperCase();
    const typeLower = typeUpper.toLowerCase();
    const title = calloutMatch[2]?.trim() || CALLOUT_LABELS[typeUpper] || typeUpper;
    const bodyHtml = renderQuoteParagraphs(quoteLines.slice(1));
    return `<blockquote class="md-callout md-callout-${typeLower}" data-callout="${typeLower}" data-line="${startLine}"><div class="md-callout-title">${escapeHtml(title)}</div>${bodyHtml}</blockquote>`;
  }

  return `<blockquote data-line="${startLine}">${renderQuoteParagraphs(quoteLines)}</blockquote>`;
}

/**
 * Full-featured Markdown-to-HTML renderer supporting:
 * - H1–H6 headings with `data-line` attributes
 * - Ordered, unordered, nested, and task lists (`- [ ]` / `- [x]`)
 * - GFM pipe tables with column alignment
 * - Multi-line blockquotes and GitHub-style `> [!NOTE]` / `> [!TIP]` / `> [!IMPORTANT]` callouts
 * - Fenced code blocks (` ``` ` / `~~~`)
 * - Sanitized images (`![alt](url)`) and links (`[text](url)`)
 * - Footnotes (`[^1]` + `[^1]: ...`) and `[[WikiLinks]]`
 */
export function renderMarkdownHtml(content: string): string {
  const rawLines = content.split('\n');
  const startIdx = findFrontmatterEnd(rawLines);

  // Pass 1: Collect footnote definitions (outside fenced code blocks) and mark their line indices
  const fnDefs = new Map<string, { text: string; line: number }>();
  const skipLineIdx = new Set<number>();
  {
    let fence: { char: '`' | '~'; len: number } | null = null;
    for (let i = startIdx; i < rawLines.length; i++) {
      const trimmed = rawLines[i].trim();
      if (fence) {
        if (isFenceClose(trimmed, fence)) fence = null;
        continue;
      }
      const open = matchFenceOpen(trimmed);
      if (open) {
        fence = open;
        continue;
      }
      const fnMatch = rawLines[i].match(/^\[\^([^\]\s]+)\]:\s*(.*)$/);
      if (fnMatch) {
        const id = fnMatch[1];
        const parts = [fnMatch[2].trim()];
        const defLine = i + 1;
        skipLineIdx.add(i);
        // Consume indented continuation lines (2+ spaces or tab)
        while (i + 1 < rawLines.length && /^(?: {2,}|\t)\S/.test(rawLines[i + 1])) {
          i++;
          parts.push(rawLines[i].trim());
          skipLineIdx.add(i);
        }
        fnDefs.set(id, { text: parts.join(' '), line: defLine });
      }
    }
  }

  const fnCtx: FootnoteContext = {
    definitions: fnDefs,
    order: [],
    indexById: new Map(),
  };

  const html: string[] = [];
  let fence: { char: '`' | '~'; len: number; lang: string; startLine: number } | null = null;
  let codeLines: string[] = [];
  let paraBuffer: string[] = [];
  let paraStartLine = 0;
  let quoteBuffer: string[] = [];
  let quoteStartLine = 0;

  interface ListFrame {
    tag: 'ul' | 'ol';
    indent: number;
    liOpen: boolean;
  }
  const listStack: ListFrame[] = [];

  const flushPara = () => {
    if (paraBuffer.length > 0) {
      html.push(`<p data-line="${paraStartLine}">${renderInline(paraBuffer.join(' '), fnCtx)}</p>`);
      paraBuffer = [];
      paraStartLine = 0;
    }
  };

  const flushQuote = () => {
    if (quoteBuffer.length > 0) {
      html.push(renderBlockquoteBuffer(quoteBuffer, quoteStartLine, fnCtx));
      quoteBuffer = [];
      quoteStartLine = 0;
    }
  };

  const closeAllLists = () => {
    while (listStack.length > 0) {
      const top = listStack.pop()!;
      if (top.liOpen) html.push('</li>');
      html.push(`</${top.tag}>`);
    }
  };

  for (let i = startIdx; i < rawLines.length; i++) {
    if (skipLineIdx.has(i)) {
      flushPara();
      flushQuote();
      closeAllLists();
      continue;
    }

    const line = rawLines[i];
    const lineNum = i + 1;
    const trimmed = line.trim();

    // 1. Inside fenced code block
    if (fence) {
      if (isFenceClose(trimmed, fence)) {
        const langAttr = fence.lang ? ` class="language-${escapeHtml(fence.lang)}"` : '';
        html.push(
          `<pre data-line="${fence.startLine}"><code${langAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`
        );
        codeLines = [];
        fence = null;
      } else {
        codeLines.push(line);
      }
      continue;
    }

    // 2. Open fenced code block
    const openFence = matchFenceOpen(trimmed);
    if (openFence) {
      flushPara();
      flushQuote();
      closeAllLists();
      fence = { ...openFence, startLine: lineNum };
      codeLines = [];
      continue;
    }

    // 3. Blank line
    if (!trimmed) {
      flushPara();
      flushQuote();
      closeAllLists();
      continue;
    }

    // 4. Horizontal rule (---, ***, ___)
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushPara();
      flushQuote();
      closeAllLists();
      html.push(`<hr data-line="${lineNum}" />`);
      continue;
    }

    // 4b. Portable aligned blocks: <p align="center|right|left">...</p> or <div align="...">...</div>
    const alignedBlock = trimmed.match(
      /^<(?:p|div)\s+align=["'](left|center|right)["']\s*>([\s\S]*)<\/(?:p|div)>$/i
    );
    if (alignedBlock) {
      flushPara();
      flushQuote();
      closeAllLists();
      const alignDir = alignedBlock[1].toLowerCase();
      const inner = alignedBlock[2].trim();
      const innerHeading = inner.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (innerHeading) {
        const lvl = innerHeading[1].length;
        html.push(
          `<h${lvl} data-line="${lineNum}" style="text-align:${alignDir}">${renderInline(innerHeading[2], fnCtx)}</h${lvl}>`
        );
      } else {
        html.push(
          `<p data-line="${lineNum}" style="text-align:${alignDir}">${renderInline(inner, fnCtx)}</p>`
        );
      }
      continue;
    }

    // 5. H1–H6 headings
    const heading = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (heading) {
      flushPara();
      flushQuote();
      closeAllLists();
      const lvl = heading[1].length;
      html.push(`<h${lvl} data-line="${lineNum}">${renderInline(heading[2], fnCtx)}</h${lvl}>`);
      continue;
    }

    // 6. Multi-line blockquotes & GitHub-style callouts
    if (trimmed.startsWith('>')) {
      flushPara();
      closeAllLists();
      if (quoteBuffer.length === 0) quoteStartLine = lineNum;
      quoteBuffer.push(trimmed.replace(/^>\s?/, ''));
      continue;
    } else if (quoteBuffer.length > 0) {
      flushQuote();
    }

    // 7. GFM Pipe Tables (header row + separator row)
    if (
      line.includes('|') &&
      i + 1 < rawLines.length &&
      !skipLineIdx.has(i + 1)
    ) {
      const aligns = parseTableSeparator(rawLines[i + 1]);
      if (aligns) {
        flushPara();
        closeAllLists();
        const headerCells = splitTableCells(line);
        const colCount = Math.max(headerCells.length, aligns.length);
        const styleFor = (col: number) => {
          const a = aligns[col];
          return a ? ` style="text-align:${a}"` : '';
        };

        const ths = Array.from({ length: colCount }, (_, col) =>
          `<th${styleFor(col)}>${renderInline(headerCells[col] ?? '', fnCtx)}</th>`
        ).join('');

        const bodyRows: string[] = [];
        i += 2; // advance past header + separator
        while (i < rawLines.length && !skipLineIdx.has(i)) {
          const rowLine = rawLines[i];
          const rowTrimmed = rowLine.trim();
          if (!rowTrimmed || !rowTrimmed.includes('|')) {
            i--;
            break;
          }
          const cells = splitTableCells(rowLine);
          const tds = Array.from({ length: colCount }, (_, col) =>
            `<td${styleFor(col)}>${renderInline(cells[col] ?? '', fnCtx)}</td>`
          ).join('');
          bodyRows.push(`<tr>${tds}</tr>`);
          i++;
        }
        // If the loop exited at EOF, i === rawLines.length; outer for-loop will exit cleanly

        html.push(
          `<table data-line="${lineNum}"><thead><tr>${ths}</tr></thead>` +
            (bodyRows.length > 0 ? `<tbody>${bodyRows.join('')}</tbody>` : '') +
            `</table>`
        );
        continue;
      }
    }

    // 8. Ordered, unordered, nested, and task lists
    const listMatch = line.match(/^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/);
    if (listMatch) {
      flushPara();
      const indent = normalizeIndent(listMatch[1]);
      const isOrdered = listMatch[3] !== undefined;
      const tag: 'ul' | 'ol' = isOrdered ? 'ol' : 'ul';
      const startNum = isOrdered ? Number(listMatch[3]) : 1;
      const rawBody = listMatch[4];

      // Pop deeper lists
      while (listStack.length > 0 && listStack[listStack.length - 1].indent > indent) {
        const popped = listStack.pop()!;
        if (popped.liOpen) html.push('</li>');
        html.push(`</${popped.tag}>`);
      }

      const top = listStack[listStack.length - 1];
      if (!top) {
        const startAttr = isOrdered && startNum !== 1 ? ` start="${startNum}"` : '';
        html.push(`<${tag}${startAttr}>`);
        listStack.push({ tag, indent, liOpen: false });
      } else if (indent > top.indent) {
        // Open nested list inside currently open <li>
        const startAttr = isOrdered && startNum !== 1 ? ` start="${startNum}"` : '';
        html.push(`<${tag}${startAttr}>`);
        listStack.push({ tag, indent, liOpen: false });
      } else if (top.tag !== tag) {
        // Same indent, switched list type (ul <-> ol)
        if (top.liOpen) html.push('</li>');
        html.push(`</${top.tag}>`);
        listStack.pop();
        const startAttr = isOrdered && startNum !== 1 ? ` start="${startNum}"` : '';
        html.push(`<${tag}${startAttr}>`);
        listStack.push({ tag, indent, liOpen: false });
      } else if (top.liOpen) {
        html.push('</li>');
        top.liOpen = false;
      }

      const activeFrame = listStack[listStack.length - 1];
      const taskMatch = !isOrdered ? rawBody.match(/^\[([ xX])\]\s*(.*)$/) : null;
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === 'x';
        html.push(
          `<li class="md-task-item" data-line="${lineNum}"><input type="checkbox" disabled${checked ? ' checked' : ''} /> <span>${renderInline(taskMatch[2], fnCtx)}</span>`
        );
      } else {
        html.push(`<li data-line="${lineNum}">${renderInline(rawBody, fnCtx)}`);
      }
      activeFrame.liOpen = true;
      continue;
    }

    // 9. Plain paragraph text
    closeAllLists();
    if (paraBuffer.length === 0) paraStartLine = lineNum;
    paraBuffer.push(trimmed);
  }

  flushPara();
  flushQuote();
  closeAllLists();

  if (fence && codeLines.length > 0) {
    const langAttr = fence.lang ? ` class="language-${escapeHtml(fence.lang)}"` : '';
    html.push(
      `<pre data-line="${fence.startLine}"><code${langAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`
    );
  }

  // Append footnotes section if any definitions exist (referenced first, then any unreferenced)
  if (fnDefs.size > 0) {
    const orderedIds = [...fnCtx.order.filter((id) => fnDefs.has(id))];
    for (const id of fnDefs.keys()) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }
    if (orderedIds.length > 0) {
      const items = orderedIds.map((id) => {
        const def = fnDefs.get(id)!;
        const safeId = sanitizeFootnoteId(id);
        return `<li id="fn-${safeId}" data-line="${def.line}">${renderInline(def.text)} <a href="#fnref-${safeId}" class="md-footnote-backref" aria-label="Back to reference">↩</a></li>`;
      });
      html.push(`<section class="md-footnotes" role="doc-endnotes"><hr /><ol>${items.join('')}</ol></section>`);
    }
  }

  return html.join('\n');
}

// ── Content Blocks (/chapter.md) Transclusion & Folder Manuscript Compile ────

export interface ContentBlockResolution {
  resolvedContent: string;
  includedPaths: string[];
  unresolvedRefs: string[];
}

const CONTENT_BLOCK_LINE_RE = /^\/([^\s/][^]*?\.(?:md|fountain|txt))(?:\s+"([^"]*)")?\s*$/i;

function findTransclusionDoc(
  rawRef: string,
  documents: Array<{ path: string; name: string; folder: string; content: string }>,
  currentDocPath: string
): { path: string; name: string; folder: string; content: string } | undefined {
  const cleanRef = rawRef.trim().replace(/^\/+/, '');
  const lowerRef = cleanRef.toLowerCase();

  // 1. Exact workspace-relative path match
  const exact = documents.find((d) => d.path.toLowerCase() === lowerRef);
  if (exact) return exact;

  // 2. Sibling match inside current document's folder
  const slashIdx = currentDocPath.lastIndexOf('/');
  const curFolder = slashIdx >= 0 ? currentDocPath.slice(0, slashIdx) : '';
  if (curFolder) {
    const siblingPath = `${curFolder}/${cleanRef}`.toLowerCase();
    const sibling = documents.find((d) => d.path.toLowerCase() === siblingPath);
    if (sibling) return sibling;
  }

  // 3. Unique filename match anywhere in workspace
  return documents.find((d) => d.name.toLowerCase() === lowerRef);
}

/**
 * Resolves iA Writer-style Content Blocks (standalone lines like `/chapter-01.md`
 * or `/Essays/On Quiet Software.md`) recursively with cycle protection.
 */
export function resolveContentBlocks(
  content: string,
  documents: Array<{ path: string; name: string; folder: string; content: string }>,
  currentDocPath: string,
  options?: { maxDepth?: number; annotateSources?: boolean }
): ContentBlockResolution {
  const maxDepth = options?.maxDepth ?? 5;
  const annotate = options?.annotateSources ?? false;
  const includedPaths: string[] = [];
  const unresolvedRefs: string[] = [];

  const expand = (text: string, curPath: string, stack: Set<string>, depth: number): string => {
    if (depth > maxDepth) return text;
    const lines = text.split('\n');
    const out: string[] = [];
    let inFence = false;

    for (const line of lines) {
      const trimmed = line.trim();
      if (/^(`{3,}|~{3,})/.test(trimmed)) {
        inFence = !inFence;
        out.push(line);
        continue;
      }
      if (inFence) {
        out.push(line);
        continue;
      }

      const match = trimmed.match(CONTENT_BLOCK_LINE_RE);
      if (!match) {
        out.push(line);
        continue;
      }

      const refPath = match[1];
      const target = findTransclusionDoc(refPath, documents, curPath);
      if (!target) {
        unresolvedRefs.push(`/${refPath}`);
        out.push(`> *Content block not found:* \`/${refPath}\``);
        continue;
      }
      if (stack.has(target.path)) {
        out.push(`> *Skipped circular content block:* \`/${target.path}\``);
        continue;
      }

      if (!includedPaths.includes(target.path)) {
        includedPaths.push(target.path);
      }

      const nextStack = new Set(stack);
      nextStack.add(target.path);
      const nested = expand(target.content, target.path, nextStack, depth + 1);
      if (annotate) {
        out.push(`\n<!-- cadence-block:${target.path} -->\n${nested.trimEnd()}\n`);
      } else {
        out.push(`\n${nested.trimEnd()}\n`);
      }
    }

    return out.join('\n');
  };

  const initialStack = new Set<string>();
  if (currentDocPath) initialStack.add(currentDocPath);
  const resolvedContent = expand(content, currentDocPath, initialStack, 0);
  return { resolvedContent, includedPaths, unresolvedRefs };
}

/**
 * Compiles all non-Material documents inside a folder (sorted naturally by path)
 * into a single unified manuscript, resolving any Content Blocks along the way.
 */
export function compileFolderDocuments(
  folderPath: string,
  documents: Array<{ path: string; name: string; folder: string; content: string }>,
  metaDocs?: Record<string, { material?: boolean }>
): { title: string; content: string; includedDocs: string[] } {
  const cleanFolder = folderPath.trim().replace(/^\/+|\/+$/g, '');
  const prefix = `${cleanFolder}/`;
  const matching = documents
    .filter((d) => d.path.startsWith(prefix) && !metaDocs?.[d.path]?.material)
    .sort((a, b) =>
      a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' })
    );

  const title = cleanFolder.split('/').pop() || 'Compiled Manuscript';
  const sections: string[] = [];
  const includedDocs: string[] = [];

  for (const doc of matching) {
    includedDocs.push(doc.path);
    const { resolvedContent } = resolveContentBlocks(doc.content, documents, doc.path);
    const trimmed = resolvedContent.trim();
    if (!trimmed) continue;
    const hasHeading = /^#{1,3}\s+/.test(trimmed);
    const stem = doc.name.replace(/(\.av\.md|\.fountain|\.md|\.txt)$/i, '');
    sections.push(hasHeading ? trimmed : `# ${stem}\n\n${trimmed}`);
  }

  const content =
    sections.length > 0
      ? sections.join('\n\n---\n\n')
      : `# ${title}\n\n*(No non-Material documents found in ${cleanFolder}.)*`;

  return { title, content, includedDocs };
}


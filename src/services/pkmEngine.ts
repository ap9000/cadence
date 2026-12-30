import { invoke } from '@tauri-apps/api/core';
import type { DocKind, WorkspaceDocument } from '../types';
import { isTauriRuntime } from './storage';

// ================= NATIVE DOCK / MENU BAR / GLOBAL HOTKEY BRIDGE =================

export interface RecentDocPayload {
  title: string;
  path: string;
  absPath?: string;
}

export async function syncRecentDocumentsToNative(
  items: RecentDocPayload[],
  rootPath?: string
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('sync_recent_documents', {
      items: items.slice(0, 10),
      rootPath: rootPath || null,
    });
  } catch {
    // Non-fatal on unsupported platforms
  }
}

export async function setNativeMenubarTray(enabled: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('set_menubar_tray_enabled', { enabled });
  } catch {
    return false;
  }
}

export async function setNativeGlobalQuickCaptureHotkey(enabled: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('set_global_quick_capture_hotkey', { enabled });
  } catch {
    return false;
  }
}

// ================= DAILY NOTES =================

export function formatIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatLongDate(date: Date): string {
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatTimeShort(date: Date = new Date()): string {
  return date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function getDailyNotePath(date: Date = new Date()): string {
  return `Daily/${formatIsoDate(date)}.md`;
}

export function parseDailyNoteDate(docPath: string): Date | null {
  const match = docPath.match(/(?:^|\/)(\d{4})-(\d{2})-(\d{2})\.(?:md|markdown|mdx)$/i);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return new Date(year, month - 1, day);
}

export function getAdjacentDailyInfo(
  currentPath: string,
  offsetDays: number
): { path: string; iso: string; label: string } | null {
  const base = parseDailyNoteDate(currentPath);
  if (!base) return null;
  const target = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offsetDays);
  const iso = formatIsoDate(target);
  return {
    path: `Daily/${iso}.md`,
    iso,
    label: target.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
  };
}

export function extractUnfinishedTasks(content: string): string[] {
  const tasks: string[] = [];
  let inFence = false;
  let inFrontmatter = false;
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (i === 0 && trimmed === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === '---' || trimmed === '...') inFrontmatter = false;
      continue;
    }
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const m = trimmed.match(/^[-*+]\s+\[\s\]\s+(.+)$/);
    if (m && m[1].trim()) {
      tasks.push(`- [ ] ${m[1].trim()}`);
    }
  }
  return tasks;
}

export function findMostRecentPriorDailyDoc(
  documents: WorkspaceDocument[],
  targetIso: string
): WorkspaceDocument | null {
  const prior = documents
    .map((doc) => ({ doc, date: parseDailyNoteDate(doc.path) }))
    .filter((entry): entry is { doc: WorkspaceDocument; date: Date } => {
      if (!entry.date) return false;
      return formatIsoDate(entry.date) < targetIso;
    })
    .sort((a, b) => formatIsoDate(b.date).localeCompare(formatIsoDate(a.date)));
  return prior[0]?.doc ?? null;
}

// ================= SMART TEMPLATES =================

export interface NoteTemplate {
  id: string;
  name: string;
  description: string;
  kind: DocKind;
  source: 'workspace' | 'builtin';
  path?: string;
  body: string;
}

export const BUILT_IN_TEMPLATES: NoteTemplate[] = [
  {
    id: 'builtin-daily',
    name: 'Daily Note',
    description: 'Focused day log with priorities, notes, and quick links',
    kind: 'markdown',
    source: 'builtin',
    body: `---
date: {{date}}
tags: [daily]
---

# {{date}} — {{weekday}}

← [[{{yesterday}}]] · [[{{tomorrow}}]] →

## Focus
- [ ] {{cursor}}

## Notes
`,
  },
  {
    id: 'builtin-meeting',
    name: 'Meeting Notes',
    description: 'Agenda, key decisions, and follow-up action items',
    kind: 'markdown',
    source: 'builtin',
    body: `---
date: {{date}}
tags: [meeting]
status: draft
---

# {{title}}

**Date:** {{date}} {{time}}
**Attendees:** 

## Agenda
- {{cursor}}

## Decisions
- 

## Action Items
- [ ] 
`,
  },
  {
    id: 'builtin-essay',
    name: 'Essay Brief',
    description: 'Thesis, tension, outline beats, and working draft',
    kind: 'markdown',
    source: 'builtin',
    body: `---
date: {{date}}
status: drafting
tags: [essay]
---

# {{title}}

> [!NOTE] Core Thesis
> {{cursor}}

## Key Tension
- 

## Outline
1. 
2. 
3. 

## Draft
`,
  },
  {
    id: 'builtin-zettel',
    name: 'Atomic Note',
    description: 'Compact evergreen idea linked to related notes',
    kind: 'markdown',
    source: 'builtin',
    body: `---
date: {{date}}
tags: [note]
---

# {{title}}

{{cursor}}

## Related
- [[{{date}}]]
`,
  },
  {
    id: 'builtin-video-script',
    name: 'Video Script (AV)',
    description: 'Hook, beat structure, and visual cues for teleprompter',
    kind: 'av',
    source: 'builtin',
    body: `# {{title}}

## [BEAT 1 — HOOK (0:00)]
[A-ROLL: Direct to camera, tight energy]
{{cursor}}

## [BEAT 2 — SETUP]
[B-ROLL: Supporting visual]

## [BEAT 3 — PAYOFF]
[GRAPHIC: Key takeaway]
`,
  },
];

export function listWorkspaceTemplates(documents: WorkspaceDocument[]): NoteTemplate[] {
  const workspaceTemplates: NoteTemplate[] = documents
    .filter((d) => /^Templates\//i.test(d.path))
    .map((d) => {
      const baseName = d.name.replace(/\.(av\.md|markdown|mdx|fountain|md|txt)$/i, '');
      return {
        id: `ws-${d.path}`,
        name: baseName,
        description: d.path,
        kind: d.kind,
        source: 'workspace' as const,
        path: d.path,
        body: d.content,
      };
    });

  const wsNames = new Set(workspaceTemplates.map((t) => t.name.toLowerCase()));
  const filteredBuiltins = BUILT_IN_TEMPLATES.filter((t) => !wsNames.has(t.name.toLowerCase()));
  return [...workspaceTemplates, ...filteredBuiltins];
}

export function expandTemplate(
  rawBody: string,
  vars: { title?: string; date?: Date } = {}
): { content: string; cursorOffset: number | null } {
  const now = vars.date ?? new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const iso = formatIsoDate(now);
  const time = formatTimeShort(now);
  const weekday = now.toLocaleDateString(undefined, { weekday: 'long' });
  const title = vars.title?.trim() || iso;

  let expanded = rawBody
    .replace(/\{\{\s*date\s*\}\}/gi, iso)
    .replace(/\{\{\s*time\s*\}\}/gi, time)
    .replace(/\{\{\s*datetime\s*\}\}/gi, `${iso} ${time}`)
    .replace(/\{\{\s*weekday\s*\}\}/gi, weekday)
    .replace(/\{\{\s*yesterday\s*\}\}/gi, formatIsoDate(yesterday))
    .replace(/\{\{\s*tomorrow\s*\}\}/gi, formatIsoDate(tomorrow))
    .replace(/\{\{\s*title\s*\}\}/gi, title);

  const cursorMatch = expanded.match(/\{\{\s*cursor\s*\}\}/i);
  let cursorOffset: number | null = null;
  if (cursorMatch && typeof cursorMatch.index === 'number') {
    cursorOffset = cursorMatch.index;
    expanded =
      expanded.slice(0, cursorMatch.index) +
      expanded.slice(cursorMatch.index + cursorMatch[0].length);
  }

  return { content: expanded, cursorOffset };
}

export function buildDailyNoteContent(
  date: Date,
  documents: WorkspaceDocument[],
  options?: { carryOverTasks?: boolean }
): { content: string; carriedCount: number; priorPath: string | null } {
  const iso = formatIsoDate(date);
  const templates = listWorkspaceTemplates(documents);
  const dailyTemplate =
    templates.find((t) => t.name.toLowerCase() === 'daily note') ||
    templates.find((t) => t.name.toLowerCase() === 'daily') ||
    BUILT_IN_TEMPLATES[0];

  const expanded = expandTemplate(dailyTemplate.body, { title: iso, date });
  let content = expanded.content;
  let carriedCount = 0;
  let priorPath: string | null = null;

  if (options?.carryOverTasks) {
    const prior = findMostRecentPriorDailyDoc(documents, iso);
    if (prior) {
      const openTasks = extractUnfinishedTasks(prior.content);
      if (openTasks.length > 0) {
        carriedCount = openTasks.length;
        priorPath = prior.path;
        const priorTitle = prior.name.replace(/\.(av\.md|markdown|mdx|fountain|md|txt)$/i, '');
        const carryBlock = `\n## Carried Over from [[${priorTitle}]]\n${openTasks.join('\n')}\n`;
        const notesIdx = content.indexOf('\n## Notes');
        if (notesIdx !== -1) {
          content = `${content.slice(0, notesIdx)}\n${carryBlock}${content.slice(notesIdx)}`;
        } else {
          content = `${content.trimEnd()}\n${carryBlock}`;
        }
      }
    }
  }

  return { content, carriedCount, priorPath };
}

// ================= VAULT-WIDE TASKS ROLLUP =================

export interface VaultTaskItem {
  docPath: string;
  docTitle: string;
  lineNumber: number;
  text: string;
  checked: boolean;
  tags: string[];
}

function stripDocExt(path: string): string {
  const base = path.split('/').pop() || path;
  return base.replace(/\.(av\.md|markdown|mdx|fountain|md|txt)$/i, '');
}

function extractTagsJs(line: string): string[] {
  const tags: string[] = [];
  const regex = /(?:^|[\s(])(#[a-zA-Z][a-zA-Z0-9_/-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(line)) !== null) {
    const t = m[1].toLowerCase();
    if (!tags.includes(t)) tags.push(t);
  }
  return tags;
}

export function scanVaultTasksInMemory(documents: WorkspaceDocument[]): VaultTaskItem[] {
  const out: VaultTaskItem[] = [];
  for (const doc of documents) {
    if (doc.kind !== 'markdown' || /^Templates\//i.test(doc.path)) continue;
    const title = stripDocExt(doc.path);
    const lines = doc.content.split(/\r?\n/);
    let inFence = false;
    let inFrontmatter = false;

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trimStart();
      if (i === 0 && trimmed.trimEnd() === '---') {
        inFrontmatter = true;
        continue;
      }
      if (inFrontmatter) {
        if (trimmed.trimEnd() === '---' || trimmed.trimEnd() === '...') inFrontmatter = false;
        continue;
      }
      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;

      const m = trimmed.match(/^(?:[-*+]\s+)?\[([ xX])\]\s+(.+)$/);
      if (m && m[2].trim()) {
        const text = m[2].trim();
        out.push({
          docPath: doc.path,
          docTitle: title,
          lineNumber: i + 1,
          text,
          checked: m[1].toLowerCase() === 'x',
          tags: extractTagsJs(text),
        });
      }
    }
  }
  return out;
}

export async function scanVaultTasks(
  rootPath: string,
  documents: WorkspaceDocument[]
): Promise<VaultTaskItem[]> {
  // Use in-memory documents if any unsaved edits might exist, or offload large disk vaults to Rust
  if (isTauriRuntime() && rootPath && documents.length > 40) {
    try {
      return await invoke<VaultTaskItem[]>('scan_vault_tasks', { rootPath });
    } catch {
      // Fallback to in-memory scan
    }
  }
  return scanVaultTasksInMemory(documents);
}

export function toggleTaskAtLine(content: string, lineNumber: number): string | null {
  const lines = content.split(/\r?\n/);
  const idx = lineNumber - 1;
  if (idx < 0 || idx >= lines.length) return null;
  const line = lines[idx];
  if (/^(\s*(?:[-*+]\s+)?)\[\s\](\s+)/.test(line)) {
    lines[idx] = line.replace(/^(\s*(?:[-*+]\s+)?)\[\s\](\s+)/, '$1[x]$2');
    return lines.join('\n');
  }
  if (/^(\s*(?:[-*+]\s+)?)\[[xX]\](\s+)/.test(line)) {
    lines[idx] = line.replace(/^(\s*(?:[-*+]\s+)?)\[[xX]\](\s+)/, '$1[ ]$2');
    return lines.join('\n');
  }
  return null;
}

// ================= UNLINKED MENTIONS =================

export interface UnlinkedMentionItem {
  docPath: string;
  docTitle: string;
  lineNumber: number;
  excerpt: string;
  matchedText: string;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findUnlinkedMentionsInMemory(
  activeDoc: WorkspaceDocument | undefined,
  documents: WorkspaceDocument[]
): UnlinkedMentionItem[] {
  if (!activeDoc) return [];
  const activeTitle = stripDocExt(activeDoc.path).trim();
  if (activeTitle.length < 3) return [];

  const needleRegex = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(activeTitle)}(?![A-Za-z0-9_])`, 'i');
  const results: UnlinkedMentionItem[] = [];

  for (const doc of documents) {
    if (doc.path === activeDoc.path || /^Templates\//i.test(doc.path)) continue;
    const lines = doc.content.split(/\r?\n/);
    let inFence = false;
    let inFrontmatter = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (i === 0 && trimmed === '---') {
        inFrontmatter = true;
        continue;
      }
      if (inFrontmatter) {
        if (trimmed === '---' || trimmed === '...') inFrontmatter = false;
        continue;
      }
      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        inFence = !inFence;
        continue;
      }
      if (inFence || !trimmed) continue;

      const m = needleRegex.exec(line);
      if (m && typeof m.index === 'number') {
        // Ensure not inside [[...]]
        const before = line.slice(0, m.index);
        const openWiki = before.lastIndexOf('[[');
        if (openWiki !== -1 && !before.slice(openWiki + 2).includes(']]')) {
          continue;
        }
        results.push({
          docPath: doc.path,
          docTitle: stripDocExt(doc.path),
          lineNumber: i + 1,
          excerpt: trimmed.slice(0, 120),
          matchedText: m[0],
        });
        break;
      }
    }
    if (results.length >= 20) break;
  }

  return results;
}

export async function scanUnlinkedMentions(
  rootPath: string,
  activeDoc: WorkspaceDocument | undefined,
  documents: WorkspaceDocument[]
): Promise<UnlinkedMentionItem[]> {
  if (!activeDoc) return [];
  const activeTitle = stripDocExt(activeDoc.path).trim();
  if (activeTitle.length < 3) return [];

  if (isTauriRuntime() && rootPath && documents.length > 40) {
    try {
      return await invoke<UnlinkedMentionItem[]>('scan_unlinked_mentions', {
        rootPath,
        activeDocPath: activeDoc.path,
        activeDocTitle: activeTitle,
      });
    } catch {
      // Fallback to in-memory
    }
  }
  return findUnlinkedMentionsInMemory(activeDoc, documents);
}

export function linkUnlinkedMentionInContent(
  content: string,
  lineNumber: number,
  matchedText: string,
  targetTitle: string
): string | null {
  const lines = content.split(/\r?\n/);
  const idx = lineNumber - 1;
  if (idx < 0 || idx >= lines.length) return null;
  const line = lines[idx];
  const regex = new RegExp(`(?<![A-Za-z0-9_\\[])${escapeRegExp(matchedText)}(?![A-Za-z0-9_\\]])`, 'i');
  const m = regex.exec(line);
  if (!m || typeof m.index !== 'number') return null;

  const replacement =
    m[0].toLowerCase() === targetTitle.toLowerCase()
      ? `[[${targetTitle}]]`
      : `[[${targetTitle}|${m[0]}]]`;
  lines[idx] = line.slice(0, m.index) + replacement + line.slice(m.index + m[0].length);
  return lines.join('\n');
}

// ================= YAML FRONTMATTER PROPERTIES =================

export interface FrontmatterEntry {
  key: string;
  value: string | string[];
}

export interface ParsedFrontmatter {
  entries: FrontmatterEntry[];
  endLine: number; // 1-indexed closing `---` line
  endOffset: number; // char index right after closing `---` (and trailing newline if any)
}

export function parseFrontmatter(content: string): ParsedFrontmatter | null {
  if (!content.startsWith('---')) return null;
  const match = content.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return null;

  const yamlBody = match[1];
  const fullBlock = match[0];
  const endLine = fullBlock.split(/\r?\n/).length - (fullBlock.endsWith('\n') ? 1 : 0);
  const lines = yamlBody.split(/\r?\n/);
  const entries: FrontmatterEntry[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) {
      i++;
      continue;
    }
    const key = kv[1].trim();
    const rawVal = kv[2].trim();

    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      const inner = rawVal.slice(1, -1).trim();
      const list = inner
        ? inner
            .split(',')
            .map((item) => item.trim().replace(/^["']|["']$/g, ''))
            .filter(Boolean)
        : [];
      entries.push({ key, value: list });
      i++;
      continue;
    }

    if (!rawVal) {
      const list: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const listMatch = lines[j].match(/^\s+-\s+(.+)$/);
        if (!listMatch) break;
        list.push(listMatch[1].trim().replace(/^["']|["']$/g, ''));
        j++;
      }
      if (list.length > 0) {
        entries.push({ key, value: list });
        i = j;
        continue;
      }
    }

    entries.push({ key, value: rawVal.replace(/^["']|["']$/g, '') });
    i++;
  }

  return {
    entries,
    endLine,
    endOffset: fullBlock.length,
  };
}

function serializeFrontmatter(entries: FrontmatterEntry[]): string {
  if (entries.length === 0) return '';
  const lines = entries.map((e) => {
    if (Array.isArray(e.value)) {
      return `${e.key}: [${e.value.join(', ')}]`;
    }
    const needsQuotes = /[:#[\]{}]/.test(e.value) && !/^".*"$/.test(e.value);
    return `${e.key}: ${needsQuotes ? `"${e.value.replace(/"/g, '\\"')}"` : e.value}`;
  });
  return `---\n${lines.join('\n')}\n---\n`;
}

export function updateFrontmatterEntries(content: string, nextEntries: FrontmatterEntry[]): string {
  const parsed = parseFrontmatter(content);
  const body = parsed ? content.slice(parsed.endOffset) : content;
  const serialized = serializeFrontmatter(nextEntries);
  if (!serialized) {
    return body.replace(/^\r?\n/, '');
  }
  const cleanBody = body.startsWith('\n') || body === '' ? body : `\n${body}`;
  return `${serialized}${cleanBody}`;
}

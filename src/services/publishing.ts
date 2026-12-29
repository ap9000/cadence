import type {
  ConnectedAccount,
  ConnectionsState,
  PublicationRecord,
  PublishProviderId,
  WorkspaceDocument,
} from '../types';
import {
  buildCleanYoutubeChapters,
  formatDuration,
  parseAvScript,
} from './avScript';
import { parseFountain, renderFountainHtml } from './fountain';
import { renderMarkdownHtml, stripLeadingH1 } from './markdown';
import { isRemoteMode, remotePublish } from './remoteClient';
import { isTauriRuntime } from './storage';

const LS_CONNECTIONS = 'cadence.v1.connections';
const SS_SECRET_PREFIX = 'cadence.session.secret.';

export interface OAuthAccountResult {
  provider: PublishProviderId;
  accountLabel: string;
}

export interface GithubDeviceChallenge {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  interval: number;
  expiresIn: number;
}

export class GithubSlowDownError extends Error {
  intervalSec: number;
  constructor(intervalSec: number) {
    super(`SLOW_DOWN:${intervalSec}`);
    this.name = 'GithubSlowDownError';
    this.intervalSec = intervalSec;
  }
}

export function parseGithubSlowDownError(err: unknown): number | null {
  if (err instanceof GithubSlowDownError) return err.intervalSec;
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/SLOW_DOWN:(\d+)/i);
  if (!m) return null;
  const parsed = Number.parseInt(m[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
}

interface TauriPublishResult {
  provider: PublishProviderId;
  remoteId: string;
  remoteUrl: string;
  status: string;
}

export interface PublishDocumentParams {
  provider: PublishProviderId;
  account: ConnectedAccount;
  doc: WorkspaceDocument;
  title: string;
  tags: string[];
  status: 'draft' | 'published';
  openPr?: boolean;
  speakingWpm: number;
  existingRemoteId?: string;
  secretOverride?: string;
}

export interface BuildPublishHtmlOptions {
  stripTitleH1?: boolean;
  title?: string;
  includeNonPrinting?: boolean;
  paginateFountain?: boolean;
  watermark?: string;
}

export const DEFAULT_CONNECTIONS: ConnectionsState = {
  google: {
    provider: 'google',
    connected: false,
    driveFolder: 'Cadence Drafts',
  },
  github: {
    provider: 'github',
    connected: false,
    branch: 'main',
    targetPath: 'content/posts',
  },
  ghost: {
    provider: 'ghost',
    connected: false,
  },
  wordpress: {
    provider: 'wordpress',
    connected: false,
  },
};

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stripYamlFrontmatter(content: string): string {
  return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '');
}

function cleanFilenameTitle(name: string): string {
  return name
    .replace(/\.av\.md$/i, '')
    .replace(/\.(md|markdown|fountain|txt)$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
}

export function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildGithubFilePath(
  account: ConnectedAccount,
  doc: WorkspaceDocument,
  title: string
): string {
  const dir = (account.targetPath || 'content/posts').trim().replace(/^\/+|\/+$/g, '');
  const ext = doc.kind === 'fountain' ? '.fountain' : doc.kind === 'av' ? '.av.md' : '.md';
  const slug =
    slugifyTitle(title) || slugifyTitle(cleanFilenameTitle(doc.name)) || 'untitled-draft';
  return dir ? `${dir}/${slug}${ext}` : `${slug}${ext}`;
}

export function loadConnections(): ConnectionsState {
  try {
    const raw = localStorage.getItem(LS_CONNECTIONS);
    if (!raw) {
      return {
        google: { ...DEFAULT_CONNECTIONS.google },
        github: { ...DEFAULT_CONNECTIONS.github },
        ghost: { ...DEFAULT_CONNECTIONS.ghost },
        wordpress: { ...DEFAULT_CONNECTIONS.wordpress },
      };
    }
    const parsed = JSON.parse(raw) as Partial<ConnectionsState>;
    return {
      google: { ...DEFAULT_CONNECTIONS.google, ...(parsed.google || {}), provider: 'google' },
      github: { ...DEFAULT_CONNECTIONS.github, ...(parsed.github || {}), provider: 'github' },
      ghost: { ...DEFAULT_CONNECTIONS.ghost, ...(parsed.ghost || {}), provider: 'ghost' },
      wordpress: {
        ...DEFAULT_CONNECTIONS.wordpress,
        ...(parsed.wordpress || {}),
        provider: 'wordpress',
      },
    };
  } catch {
    return {
      google: { ...DEFAULT_CONNECTIONS.google },
      github: { ...DEFAULT_CONNECTIONS.github },
      ghost: { ...DEFAULT_CONNECTIONS.ghost },
      wordpress: { ...DEFAULT_CONNECTIONS.wordpress },
    };
  }
}

export function saveConnections(next: ConnectionsState): void {
  const sanitized: ConnectionsState = {
    google: { ...DEFAULT_CONNECTIONS.google, ...next.google, provider: 'google' },
    github: { ...DEFAULT_CONNECTIONS.github, ...next.github, provider: 'github' },
    ghost: { ...DEFAULT_CONNECTIONS.ghost, ...next.ghost, provider: 'ghost' },
    wordpress: { ...DEFAULT_CONNECTIONS.wordpress, ...next.wordpress, provider: 'wordpress' },
  };
  try {
    localStorage.setItem(LS_CONNECTIONS, JSON.stringify(sanitized));
  } catch {
    // Ignore restricted localStorage
  }
}

export function extractDocTitle(doc: WorkspaceDocument): string {
  if (doc.kind === 'fountain') {
    const parsed = parseFountain(doc.content);
    if (parsed.titlePage.title && parsed.titlePage.title.trim()) {
      return parsed.titlePage.title.trim();
    }
  } else {
    const body = stripYamlFrontmatter(doc.content);
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1 && h1[1].trim()) {
      return h1[1].trim();
    }
  }
  return cleanFilenameTitle(doc.name) || 'Untitled Draft';
}

const FOUNTAIN_STANDALONE_STYLE = `<style>
.ft-standalone{font-family:'Courier Prime','Courier New',Courier,monospace;font-size:12pt;line-height:1.36;color:#111111;max-width:6.5in;margin:0 auto;}
.ft-standalone .ft-page{position:relative;padding:24pt 0;margin-bottom:24pt;border-bottom:1px solid #e2ddd3;page-break-after:always;}
.ft-standalone .ft-page:last-child{border-bottom:none;page-break-after:auto;}
.ft-standalone .ft-page-num{text-align:right;font-size:11pt;color:#555555;margin-bottom:12pt;}
.ft-standalone .ft-title-page{text-align:center;padding:48pt 0 36pt 0;margin-bottom:24pt;border-bottom:1px solid #cccccc;page-break-after:always;}
.ft-standalone .ft-title{font-size:16pt;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;margin-bottom:12pt;}
.ft-standalone .ft-credit,.ft-standalone .ft-author{margin-bottom:6pt;}
.ft-standalone .ft-meta-footer{margin-top:24pt;font-size:10pt;color:#555555;}
.ft-standalone .ft-scene{font-weight:700;text-transform:uppercase;margin:18pt 0 8pt 0;}
.ft-standalone .ft-scene-num{color:#666666;font-weight:400;margin-right:10pt;}
.ft-standalone .ft-action{margin:0 0 10pt 0;}
.ft-standalone .ft-character{margin:12pt 0 0 36%;text-transform:uppercase;font-weight:700;}
.ft-standalone .ft-parenthetical{margin:0 24% 0 28%;color:#333333;}
.ft-standalone .ft-dialogue{margin:0 18% 8pt 20%;}
.ft-standalone .ft-transition{text-align:right;text-transform:uppercase;font-weight:700;margin:12pt 0;}
.ft-standalone .ft-centered{text-align:center;margin:12pt 0;}
.ft-standalone .ft-lyric{font-style:italic;margin:0 18% 6pt 20%;}
.ft-standalone .ft-more{margin:4pt 0 8pt 36%;color:#555555;}
.ft-standalone .ft-dual{display:flex;gap:18pt;margin:10pt 0;}
.ft-standalone .ft-dual-col{flex:1;min-width:0;}
.ft-standalone .ft-dual-col .ft-character{margin-left:18%;}
.ft-standalone .ft-dual-col .ft-parenthetical{margin:0 8% 0 10%;}
.ft-standalone .ft-dual-col .ft-dialogue{margin:0 4% 6pt 4%;}
.ft-standalone .ft-watermark{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:42pt;font-weight:700;color:rgba(0,0,0,0.06);transform:rotate(-35deg);pointer-events:none;user-select:none;}
</style>`;

function buildFountainStandaloneHtml(
  content: string,
  options?: { includeNonPrinting?: boolean; paginate?: boolean; watermark?: string }
): string {
  const parsed = parseFountain(content);
  const rendered = renderFountainHtml(parsed, {
    includeNonPrinting: options?.includeNonPrinting ?? false,
    paginate: options?.paginate ?? true,
    watermark: options?.watermark,
  });
  return `${FOUNTAIN_STANDALONE_STYLE}\n<div class="ft-standalone">\n${rendered}\n</div>`;
}

const AV_INLINE_CUE_RE =
  /\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD|PAUSE)\s*:?[^\]]*\]/gi;

function renderAvSpokenLineHtml(line: string): string {
  const stripped = line.replace(AV_INLINE_CUE_RE, '').replace(/\s{2,}/g, ' ').trim();
  if (!stripped) return '';
  const html = renderMarkdownHtml(stripped).trim();
  // Unwrap single <p ...>...</p> so we can apply consistent AV spoken paragraph styling
  const unwrapped = html.replace(/^<p(?:\s[^>]*)?>([\s\S]*?)<\/p>$/i, '$1');
  return unwrapped;
}

function buildAvScriptHtml(content: string, speakingWpm: number): string {
  const parsed = parseAvScript(content, speakingWpm);
  const parts: string[] = [];

  parts.push(
    '<div style="font-family:Georgia,\'Times New Roman\',serif;color:#1b1a17;max-width:820px;margin:0 auto;">'
  );
  parts.push(
    '<div style="margin-bottom:16px;padding-bottom:10px;border-bottom:2px solid #2b2925;">'
  );
  parts.push(
    `<h1 style="margin:0 0 6px 0;font-size:22px;font-weight:600;">${escapeHtml(parsed.title)}</h1>`
  );
  parts.push(
    `<div style="font-family:monospace;font-size:11px;color:#66615a;">${parsed.totalSpokenWords} spoken words &middot; Est. runtime ${formatDuration(
      parsed.totalDurationSec
    )} (${speakingWpm} WPM)</div>`
  );
  parts.push('</div>');

  parts.push('<table style="width:100%;border-collapse:collapse;table-layout:fixed;">');
  parts.push('<thead>');
  parts.push('<tr style="border-bottom:1.5px solid #2b2925;background:#f7f5f0;">');
  parts.push(
    '<th style="width:36%;text-align:left;padding:8px 10px;font-family:monospace;font-size:10.5px;text-transform:uppercase;letter-spacing:0.05em;color:#55504a;">Visual / Cue</th>'
  );
  parts.push(
    '<th style="width:52%;text-align:left;padding:8px 10px;font-family:monospace;font-size:10.5px;text-transform:uppercase;letter-spacing:0.05em;color:#55504a;">Spoken Audio</th>'
  );
  parts.push(
    '<th style="width:12%;text-align:right;padding:8px 10px;font-family:monospace;font-size:10.5px;text-transform:uppercase;letter-spacing:0.05em;color:#55504a;">Time</th>'
  );
  parts.push('</tr>');
  parts.push('</thead>');
  parts.push('<tbody>');

  // Precompute section durations by unique beatId (avoids duplicate beat title double-counting)
  const beatDurations = new Map<string, number>();
  for (const row of parsed.rows) {
    beatDurations.set(row.beatId, (beatDurations.get(row.beatId) || 0) + row.durationSec);
  }

  let lastBeatId = '';

  for (const row of parsed.rows) {
    if (row.beatId !== lastBeatId) {
      lastBeatId = row.beatId;
      const sectionSec = beatDurations.get(row.beatId) || 0;
      parts.push(
        '<tr style="background:#f3efe7;border-top:1px solid #d8d2c7;border-bottom:1px solid #d8d2c7;">'
      );
      parts.push(
        `<td colspan="2" style="padding:8px 10px;font-family:sans-serif;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#9c4622;">${escapeHtml(
          row.section
        )}</td>`
      );
      parts.push(
        `<td style="padding:8px 10px;text-align:right;font-family:monospace;font-size:10.5px;color:#6e685f;white-space:nowrap;">${formatDuration(
          row.startSec
        )} &middot; ~${formatDuration(sectionSec)}</td>`
      );
      parts.push('</tr>');
    }

    const cueHtml =
      row.cues.length > 0
        ? row.cues
            .map((c) => {
              const durBadge =
                c.durationSec && c.durationSec > 0
                  ? ` <span style="font-family:monospace;font-size:10px;color:#7a6f63;">(${formatDuration(
                      c.durationSec
                    )})</span>`
                  : '';
              return `<div style="margin-bottom:6px;font-family:sans-serif;font-size:12px;line-height:1.45;color:#4a463f;"><span style="display:inline-block;font-family:monospace;font-size:10px;font-weight:700;padding:1px 5px;border-radius:3px;background:#f1e3dc;color:#9c4622;margin-right:6px;">${escapeHtml(
                c.tag
              )}</span>${escapeHtml(c.detail)}${durBadge}</div>`;
            })
            .join('')
        : '<span style="font-family:sans-serif;font-size:11.5px;color:#9a948a;">&mdash;</span>';

    const renderedSpoken = row.spoken
      .map((line) => renderAvSpokenLineHtml(line))
      .filter(Boolean);

    const spokenHtml =
      renderedSpoken.length > 0
        ? renderedSpoken
            .map(
              (lineHtml) =>
                `<p style="margin:0 0 8px 0;font-size:14.5px;line-height:1.62;color:#1b1a17;">${lineHtml}</p>`
            )
            .join('')
        : row.cueDurationSec > 0
          ? `<span style="font-family:sans-serif;font-size:11.5px;color:#7a7267;font-style:italic;">(Timed visual beat &middot; ${formatDuration(
              row.cueDurationSec
            )})</span>`
          : '<span style="font-family:sans-serif;font-size:11.5px;color:#9a948a;">(Visual beat)</span>';

    const timeLabel = row.durationSec > 0 ? `~${formatDuration(row.durationSec)}` : '—';

    parts.push('<tr style="border-bottom:1px solid #e7e2d9;">');
    parts.push(`<td style="vertical-align:top;padding:10px;">${cueHtml}</td>`);
    parts.push(`<td style="vertical-align:top;padding:10px;">${spokenHtml}</td>`);
    parts.push(
      `<td style="vertical-align:top;padding:10px;text-align:right;font-family:monospace;font-size:11px;color:#6e685f;white-space:nowrap;"><div>${formatDuration(
        row.startSec
      )}</div><div style="font-size:10px;color:#9a948a;">${timeLabel}</div></td>`
    );
    parts.push('</tr>');
  }

  parts.push('</tbody>');
  parts.push('</table>');
  parts.push('</div>');
  return parts.join('\n');
}

export function buildPublishHtml(
  doc: WorkspaceDocument,
  speakingWpm: number,
  options?: BuildPublishHtmlOptions
): string {
  if (doc.kind === 'fountain') {
    return buildFountainStandaloneHtml(doc.content, {
      includeNonPrinting: options?.includeNonPrinting ?? false,
      paginate: options?.paginateFountain ?? true,
      watermark: options?.watermark,
    });
  }
  if (doc.kind === 'av') {
    return buildAvScriptHtml(doc.content, speakingWpm);
  }
  const html = renderMarkdownHtml(stripYamlFrontmatter(doc.content));
  if (options?.stripTitleH1) {
    return stripLeadingH1(html, options.title);
  }
  return html;
}

function escapeYamlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

interface ParsedFrontmatter {
  entries: Array<{ key: string; rawBlock: string }>;
  body: string;
}

function parseYamlFrontmatterBlocks(content: string): ParsedFrontmatter {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { entries: [], body: content.replace(/^\n+/, '') };
  }

  const yamlBlock = match[1];
  const body = content.slice(match[0].length).replace(/^\n+/, '');
  const lines = yamlBlock.split(/\r?\n/);
  const entries: Array<{ key: string; rawBlock: string }> = [];

  let currentKey: string | null = null;
  let currentLines: string[] = [];

  const flush = () => {
    if (currentKey !== null) {
      entries.push({ key: currentKey, rawBlock: currentLines.join('\n') });
      currentKey = null;
      currentLines = [];
    }
  };

  for (const line of lines) {
    const keyMatch = line.match(/^([A-Za-z0-9_-]+)\s*:/);
    if (keyMatch && !line.startsWith(' ') && !line.startsWith('\t')) {
      flush();
      currentKey = keyMatch[1];
      currentLines = [line];
    } else if (currentKey !== null) {
      currentLines.push(line);
    } else if (line.trim()) {
      entries.push({ key: `__raw_${entries.length}`, rawBlock: line });
    }
  }
  flush();

  return { entries, body };
}

export function buildGithubMarkdown(
  doc: WorkspaceDocument,
  tags: string[],
  draft: boolean,
  titleOverride?: string
): string {
  if (doc.kind !== 'markdown') {
    return doc.content;
  }

  const title = (titleOverride || extractDocTitle(doc)).trim() || 'Untitled Draft';
  const cleanTags = tags.map((t) => t.trim()).filter(Boolean);
  const dateStr = new Date().toISOString().slice(0, 10);

  const { entries, body } = parseYamlFrontmatterBlocks(doc.content);
  const managed = new Map<string, string>();
  managed.set('title', `title: ${escapeYamlString(title)}`);
  managed.set('draft', `draft: ${draft ? 'true' : 'false'}`);
  if (cleanTags.length > 0) {
    managed.set('tags', `tags: [${cleanTags.map(escapeYamlString).join(', ')}]`);
  }

  const seenKeys = new Set<string>();
  const mergedLines: string[] = [];

  // Preserve all existing custom fields (slug, subtitle, image, author, date, etc.) in order
  for (const entry of entries) {
    const lowerKey = entry.key.toLowerCase();
    seenKeys.add(lowerKey);
    if (managed.has(lowerKey)) {
      mergedLines.push(managed.get(lowerKey)!);
    } else {
      mergedLines.push(entry.rawBlock);
    }
  }

  // Append any managed keys that weren't already present
  if (!seenKeys.has('title')) {
    mergedLines.unshift(managed.get('title')!);
  }
  if (!seenKeys.has('date')) {
    // Insert date right after title
    const titleIdx = mergedLines.findIndex((l) => /^title\s*:/i.test(l));
    if (titleIdx >= 0) {
      mergedLines.splice(titleIdx + 1, 0, `date: ${dateStr}`);
    } else {
      mergedLines.push(`date: ${dateStr}`);
    }
  }
  if (!seenKeys.has('draft')) {
    mergedLines.push(managed.get('draft')!);
  }
  if (cleanTags.length > 0 && !seenKeys.has('tags')) {
    mergedLines.push(managed.get('tags')!);
  }

  return `---\n${mergedLines.join('\n')}\n---\n\n${body}`;
}

const AV_CUE_LINE_RE =
  /^\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD|PAUSE)\s*:?.*\]$/i;
const AV_CUE_INLINE_RE =
  /\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD|PAUSE)\s*:?[^\]]*\]/gi;

export function buildTeleprompterText(content: string): string {
  const lines = stripYamlFrontmatter(content).split('\n');
  const out: string[] = [];

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== '') {
        out.push('');
      }
      continue;
    }

    // Strip markdown headings, dividers, and AV cue lines
    if (/^#{1,6}\s+/.test(trimmed)) continue;
    if (/^---+$|^\*\*\*+$/.test(trimmed)) continue;
    if (AV_CUE_LINE_RE.test(trimmed)) continue;

    const spoken = trimmed
      .replace(AV_CUE_INLINE_RE, '')
      .replace(/^>\s?/, '')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
      .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/_([^_]+)_/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (spoken) {
      out.push(spoken);
    }
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function buildYoutubeChapters(content: string, speakingWpm: number): string {
  const parsed = parseAvScript(content, speakingWpm);
  return buildCleanYoutubeChapters(parsed);
}

export async function copyRichHtmlToClipboard(
  html: string,
  plainText: string
): Promise<{ format: 'html' | 'plain' }> {
  const cleanPlain = stripYamlFrontmatter(plainText);

  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  ) {
    try {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([cleanPlain], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      return { format: 'html' };
    } catch {
      // Fall through to plain text clipboard write and report honestly
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(cleanPlain);
    return { format: 'plain' };
  }

  throw new Error('Clipboard access is unavailable in this environment.');
}

/**
 * Copies clean, duplicate-H1-free rich HTML suitable for pasting directly into Substack or Medium.
 * Honestly reports `{ format: 'plain' }` (with frontmatter stripped) if rich `ClipboardItem` fails.
 */
export async function copyRichHtmlForSubstack(
  doc: WorkspaceDocument,
  speakingWpm: number,
  title?: string
): Promise<{ format: 'html' | 'plain' }> {
  const cleanTitle = (title || extractDocTitle(doc)).trim();
  const html = buildPublishHtml(doc, speakingWpm, {
    stripTitleH1: doc.kind === 'markdown',
    title: cleanTitle,
    includeNonPrinting: false,
  });
  const plainText = stripYamlFrontmatter(doc.content).trim();
  return copyRichHtmlToClipboard(html, plainText);
}

export async function saveProviderSecret(key: string, value: string): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke<void>('save_secret', { key, value });
    return;
  }
  try {
    sessionStorage.setItem(`${SS_SECRET_PREFIX}${key}`, value);
  } catch {
    // Ignore restricted sessionStorage contexts
  }
}

export async function getProviderSecret(key: string): Promise<string | null> {
  if (isTauriRuntime()) {
    return tauriInvoke<string | null>('get_secret', { key });
  }
  try {
    return sessionStorage.getItem(`${SS_SECRET_PREFIX}${key}`);
  } catch {
    return null;
  }
}

export async function connectGoogleOAuth(
  clientId: string,
  clientSecret?: string
): Promise<OAuthAccountResult> {
  const cleanedId = clientId.trim();
  if (!cleanedId) {
    throw new Error('Enter your Google OAuth Desktop Client ID before connecting.');
  }
  if (!isTauriRuntime()) {
    throw new Error(
      'Google PKCE OAuth opens a local loopback callback in the Cadence desktop app. Run the Tauri desktop build to sign in with Google Docs & Drive.'
    );
  }
  return tauriInvoke<OAuthAccountResult>('oauth_start_google', {
    clientId: cleanedId,
    clientSecret: clientSecret?.trim() || null,
  });
}

export async function startGithubDeviceFlow(clientId: string): Promise<GithubDeviceChallenge> {
  const cleanedId = clientId.trim();
  if (!cleanedId) {
    throw new Error('Enter your GitHub OAuth App Client ID first.');
  }
  if (!isTauriRuntime()) {
    throw new Error(
      'GitHub OAuth Device Flow executes natively in the Cadence desktop app (browser preview blocks direct CORS requests to github.com). You can still save a Personal Access Token for session testing, or connect in the desktop app.'
    );
  }
  return tauriInvoke<GithubDeviceChallenge>('oauth_start_github_device', {
    clientId: cleanedId,
  });
}

export async function pollGithubDeviceFlow(
  clientId: string,
  deviceCode: string,
  onSlowDown?: (newIntervalSec: number) => void
): Promise<OAuthAccountResult> {
  if (!isTauriRuntime()) {
    throw new Error('GitHub Device Flow polling requires the Cadence desktop app.');
  }
  try {
    return await tauriInvoke<OAuthAccountResult>('oauth_poll_github_device', {
      clientId: clientId.trim(),
      deviceCode,
    });
  } catch (err) {
    const slowDownSec = parseGithubSlowDownError(err);
    if (slowDownSec !== null) {
      onSlowDown?.(slowDownSec);
      throw new GithubSlowDownError(slowDownSec);
    }
    throw err;
  }
}

export async function connectGithubCli(): Promise<OAuthAccountResult> {
  if (!isTauriRuntime()) {
    throw new Error('GitHub CLI (`gh`) auto-connect runs natively in the Cadence desktop app.');
  }
  return tauriInvoke<OAuthAccountResult>('oauth_connect_github_cli');
}

export async function disconnectProvider(provider: PublishProviderId): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke<void>('oauth_disconnect', { provider });
  }
  // Clear any browser session fallback secrets for this provider
  try {
    const keysByProvider: Record<PublishProviderId, string[]> = {
      google: ['oauth:google:access_token', 'oauth:google:refresh_token'],
      github: ['oauth:github:access_token'],
      ghost: ['secret:ghost:admin_key'],
      wordpress: ['secret:wordpress:app_password'],
    };
    for (const key of keysByProvider[provider]) {
      sessionStorage.removeItem(`${SS_SECRET_PREFIX}${key}`);
    }
  } catch {
    // Ignore restricted sessionStorage
  }
}

export async function publishDocument(params: PublishDocumentParams): Promise<PublicationRecord> {
  const {
    provider,
    account,
    doc,
    title,
    tags,
    status,
    openPr = false,
    speakingWpm,
    existingRemoteId,
    secretOverride,
  } = params;

  const cleanTitle = title.trim() || extractDocTitle(doc);
  const cleanTags = tags.map((t) => t.trim()).filter(Boolean);
  const remoteMode = isRemoteMode();

  if (!isTauriRuntime() && !remoteMode) {
    const providerNames: Record<PublishProviderId, string> = {
      google: 'Google Docs & Drive',
      github: 'GitHub',
      ghost: 'Ghost',
      wordpress: 'WordPress',
    };
    throw new Error(
      `Direct publishing to ${providerNames[provider]} runs natively from the Cadence desktop app using your OS Keychain (or from a paired Remote Companion session). In browser preview, use Smart Exports on the left (Rich Copy for Substack/Medium, Teleprompter Copy, or YouTube Chapters).`
    );
  }

  let res: TauriPublishResult;

  if (provider === 'ghost') {
    const siteUrl = (account.siteUrl || '').trim();
    if (!siteUrl) {
      throw new Error('Ghost Site URL is missing. Configure it in Settings → Connections.');
    }
    const html = buildPublishHtml(doc, speakingWpm, {
      stripTitleH1: doc.kind === 'markdown',
      title: cleanTitle,
      includeNonPrinting: false,
    });
    if (remoteMode) {
      res = await remotePublish({
        provider: 'ghost',
        siteUrl,
        title: cleanTitle,
        html,
        tags: cleanTags,
        status,
        existingId: existingRemoteId || null,
      });
    } else {
      res = await tauriInvoke<TauriPublishResult>('publish_to_ghost', {
        siteUrl,
        adminApiKey: secretOverride?.trim() || null,
        title: cleanTitle,
        html,
        tags: cleanTags,
        status,
        existingId: existingRemoteId || null,
      });
    }
  } else if (provider === 'github') {
    const repo = (account.repo || '').trim();
    if (!repo || !repo.includes('/')) {
      throw new Error(
        'GitHub repository must be in owner/repo format. Check Settings → Connections.'
      );
    }
    const branch = (account.branch || 'main').trim() || 'main';
    const filePath = buildGithubFilePath(account, doc, cleanTitle);
    const content = buildGithubMarkdown(doc, cleanTags, status === 'draft', cleanTitle);
    const verb = existingRemoteId ? 'Update' : status === 'draft' ? 'Draft' : 'Publish';
    const commitMessage = `Cadence: ${verb} "${cleanTitle}"`;

    if (remoteMode) {
      res = await remotePublish({
        provider: 'github',
        repo,
        branch,
        filePath,
        title: cleanTitle,
        content,
        commitMessage,
        openPr,
        existingId: existingRemoteId || null,
      });
    } else {
      res = await tauriInvoke<TauriPublishResult>('publish_to_github', {
        repo,
        branch,
        filePath,
        content,
        commitMessage,
        openPr,
        tokenOverride: secretOverride?.trim() || null,
        existingId: existingRemoteId || null,
      });
    }
  } else if (provider === 'google') {
    const html = buildPublishHtml(doc, speakingWpm, {
      stripTitleH1: doc.kind === 'markdown',
      title: cleanTitle,
      includeNonPrinting: false,
    });
    if (remoteMode) {
      res = await remotePublish({
        provider: 'google',
        title: cleanTitle,
        html,
        folderName: account.driveFolder?.trim() || undefined,
        existingId: existingRemoteId || null,
      });
    } else {
      res = await tauriInvoke<TauriPublishResult>('publish_to_google_docs', {
        title: cleanTitle,
        html,
        folderName: account.driveFolder?.trim() || null,
        existingFileId: existingRemoteId || null,
      });
    }
  } else {
    const siteUrl = (account.siteUrl || '').trim();
    const username = (account.username || '').trim();
    if (!siteUrl || !username) {
      throw new Error(
        'WordPress Site URL and Username are required. Configure them in Settings → Connections.'
      );
    }
    const html = buildPublishHtml(doc, speakingWpm, {
      stripTitleH1: doc.kind === 'markdown',
      title: cleanTitle,
      includeNonPrinting: false,
    });
    const wpStatus = status === 'published' ? 'publish' : 'draft';
    if (remoteMode) {
      res = await remotePublish({
        provider: 'wordpress',
        siteUrl,
        username,
        title: cleanTitle,
        html,
        tags: cleanTags,
        status: wpStatus,
        existingId: existingRemoteId || null,
      });
    } else {
      res = await tauriInvoke<TauriPublishResult>('publish_to_wordpress', {
        siteUrl,
        username,
        appPassword: secretOverride?.trim() || null,
        title: cleanTitle,
        html,
        status: wpStatus,
        existingId: existingRemoteId || null,
        tags: cleanTags,
      });
    }
  }

  return {
    provider: res.provider || provider,
    remoteId: res.remoteId,
    remoteUrl: res.remoteUrl,
    publishedAt: new Date().toISOString(),
    status: res.status === 'published' || res.status === 'publish' ? 'published' : 'draft',
  };
}

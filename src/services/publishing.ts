import type {
  ConnectedAccount,
  ConnectionsState,
  PublicationRecord,
  PublishProviderId,
  WorkspaceDocument,
} from '../types';
import { formatDuration, parseAvScript } from './avScript';
import { parseFountain } from './fountain';
import { renderMarkdownHtml } from './markdown';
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

function formatFountainInline(raw: string): string {
  let out = escapeHtml(raw);
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/_([^_]+)_/g, '<u>$1</u>');
  return out;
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
  const slug = slugifyTitle(title) || slugifyTitle(cleanFilenameTitle(doc.name)) || 'untitled-draft';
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
      wordpress: { ...DEFAULT_CONNECTIONS.wordpress, ...(parsed.wordpress || {}), provider: 'wordpress' },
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
  localStorage.setItem(LS_CONNECTIONS, JSON.stringify(sanitized));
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

function buildFountainStandaloneHtml(content: string): string {
  const parsed = parseFountain(content);
  const parts: string[] = [];

  parts.push(
    '<div style="font-family:\'Courier Prime\',\'Courier New\',Courier,monospace;font-size:12pt;line-height:1.38;color:#111111;max-width:6.5in;margin:0 auto;">'
  );

  if (parsed.titlePage.title) {
    parts.push(
      '<div style="text-align:center;padding:36pt 0 32pt 0;margin-bottom:28pt;border-bottom:1px solid #cccccc;">'
    );
    parts.push(
      `<div style="font-size:16pt;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;margin-bottom:12pt;">${escapeHtml(
        parsed.titlePage.title
      )}</div>`
    );
    if (parsed.titlePage.credit) {
      parts.push(`<div style="margin-bottom:6pt;">${escapeHtml(parsed.titlePage.credit)}</div>`);
    }
    if (parsed.titlePage.author || parsed.titlePage.authors) {
      parts.push(
        `<div style="margin-bottom:6pt;">${escapeHtml(
          parsed.titlePage.author || parsed.titlePage.authors
        )}</div>`
      );
    }
    const footer = [parsed.titlePage['draft date'] || parsed.titlePage.date, parsed.titlePage.contact]
      .filter(Boolean)
      .join('  ·  ');
    if (footer) {
      parts.push(`<div style="margin-top:20pt;font-size:10pt;color:#555555;">${escapeHtml(footer)}</div>`);
    }
    parts.push('</div>');
  }

  let sceneNum = 0;
  for (const tok of parsed.tokens) {
    switch (tok.type) {
      case 'scene_heading':
        sceneNum++;
        parts.push(
          `<p style="font-weight:700;text-transform:uppercase;margin:18pt 0 8pt 0;"><span style="color:#666666;font-weight:400;margin-right:10pt;">${sceneNum}.</span>${formatFountainInline(
            tok.text
          )}</p>`
        );
        break;
      case 'action':
        parts.push(`<p style="margin:0 0 10pt 0;">${formatFountainInline(tok.text)}</p>`);
        break;
      case 'character':
        parts.push(
          `<p style="margin:12pt 0 0 36%;text-transform:uppercase;font-weight:700;">${formatFountainInline(
            tok.text
          )}</p>`
        );
        break;
      case 'parenthetical':
        parts.push(
          `<p style="margin:0 24% 0 28%;color:#333333;">${formatFountainInline(tok.text)}</p>`
        );
        break;
      case 'dialogue':
        parts.push(`<p style="margin:0 18% 8pt 20%;">${formatFountainInline(tok.text)}</p>`);
        break;
      case 'transition': {
        const alignStyle =
          tok.text === 'FADE IN:'
            ? 'margin:0 0 10pt 0;'
            : 'text-align:right;text-transform:uppercase;font-weight:700;margin:12pt 0;';
        parts.push(`<p style="${alignStyle}">${formatFountainInline(tok.text)}</p>`);
        break;
      }
      case 'centered':
        parts.push(
          `<p style="text-align:center;margin:12pt 0;">${formatFountainInline(tok.text)}</p>`
        );
        break;
      case 'section':
        parts.push(
          `<p style="font-family:sans-serif;font-size:9.5pt;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#8a4320;margin:20pt 0 6pt 0;">${formatFountainInline(
            tok.text
          )}</p>`
        );
        break;
      case 'synopsis':
      case 'note':
        parts.push(
          `<p style="font-family:sans-serif;font-size:10pt;font-style:italic;color:#666666;margin:4pt 0 10pt 0;">${formatFountainInline(
            tok.text
          )}</p>`
        );
        break;
      default:
        break;
    }
  }

  parts.push('</div>');
  return parts.join('\n');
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
  parts.push(`<h1 style="margin:0 0 6px 0;font-size:22px;font-weight:600;">${escapeHtml(parsed.title)}</h1>`);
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

  // Precompute section durations
  const sectionDurations = new Map<string, number>();
  for (const row of parsed.rows) {
    sectionDurations.set(row.section, (sectionDurations.get(row.section) || 0) + row.durationSec);
  }

  let lastSection = '';
  let runningSec = 0;

  for (const row of parsed.rows) {
    if (row.section !== lastSection) {
      lastSection = row.section;
      const sectionSec = sectionDurations.get(row.section) || 0;
      parts.push('<tr style="background:#f3efe7;border-top:1px solid #d8d2c7;border-bottom:1px solid #d8d2c7;">');
      parts.push(
        `<td colspan="2" style="padding:8px 10px;font-family:sans-serif;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#9c4622;">${escapeHtml(
          row.section
        )}</td>`
      );
      parts.push(
        `<td style="padding:8px 10px;text-align:right;font-family:monospace;font-size:10.5px;color:#6e685f;white-space:nowrap;">${formatDuration(
          runningSec
        )} &middot; ~${formatDuration(sectionSec)}</td>`
      );
      parts.push('</tr>');
    }

    const cueHtml =
      row.cues.length > 0
        ? row.cues
            .map(
              (c) =>
                `<div style="margin-bottom:6px;font-family:sans-serif;font-size:12px;line-height:1.45;color:#4a463f;"><span style="display:inline-block;font-family:monospace;font-size:10px;font-weight:700;padding:1px 5px;border-radius:3px;background:#f1e3dc;color:#9c4622;margin-right:6px;">${escapeHtml(
                  c.tag
                )}</span>${escapeHtml(c.detail)}</div>`
            )
            .join('')
        : '<span style="font-family:sans-serif;font-size:11.5px;color:#9a948a;">&mdash;</span>';

    const spokenHtml =
      row.spoken.length > 0
        ? row.spoken
            .map(
              (line) =>
                `<p style="margin:0 0 8px 0;font-size:14.5px;line-height:1.62;color:#1b1a17;">${escapeHtml(
                  line
                )}</p>`
            )
            .join('')
        : '<span style="font-family:sans-serif;font-size:11.5px;color:#9a948a;">(Visual beat)</span>';

    const timeLabel = row.durationSec > 0 ? `~${formatDuration(row.durationSec)}` : '—';

    parts.push('<tr style="border-bottom:1px solid #e7e2d9;">');
    parts.push(`<td style="vertical-align:top;padding:10px;">${cueHtml}</td>`);
    parts.push(`<td style="vertical-align:top;padding:10px;">${spokenHtml}</td>`);
    parts.push(
      `<td style="vertical-align:top;padding:10px;text-align:right;font-family:monospace;font-size:11px;color:#6e685f;white-space:nowrap;"><div>${formatDuration(
        runningSec
      )}</div><div style="font-size:10px;color:#9a948a;">${timeLabel}</div></td>`
    );
    parts.push('</tr>');

    runningSec += row.durationSec;
  }

  parts.push('</tbody>');
  parts.push('</table>');
  parts.push('</div>');
  return parts.join('\n');
}

export function buildPublishHtml(doc: WorkspaceDocument, speakingWpm: number): string {
  if (doc.kind === 'fountain') {
    return buildFountainStandaloneHtml(doc.content);
  }
  if (doc.kind === 'av') {
    return buildAvScriptHtml(doc.content, speakingWpm);
  }
  return renderMarkdownHtml(stripYamlFrontmatter(doc.content));
}

function escapeYamlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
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
  const body = stripYamlFrontmatter(doc.content).replace(/^\n+/, '');

  const fmLines = [
    '---',
    `title: ${escapeYamlString(title)}`,
    `date: ${dateStr}`,
    `draft: ${draft ? 'true' : 'false'}`,
  ];

  if (cleanTags.length > 0) {
    fmLines.push(`tags: [${cleanTags.map(escapeYamlString).join(', ')}]`);
  }

  fmLines.push('---', '');
  return `${fmLines.join('\n')}\n${body}`;
}

const AV_CUE_LINE_RE =
  /^\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD)\s*:?.*\]$/i;
const AV_CUE_INLINE_RE =
  /\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD)\s*:?[^\]]*\]/gi;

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

    let spoken = trimmed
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
  const levelTwoBeats = parsed.beats.filter((b) => b.level === 2);

  if (levelTwoBeats.length === 0) {
    const fallbackTitle = parsed.title || 'Intro';
    return `0:00 ${fallbackTitle}`;
  }

  const lines: string[] = [];
  let runningSec = 0;

  // Include any spoken lines that appear before the first ## Beat as 0:00 Intro
  const beatLabels = new Set(levelTwoBeats.map((b) => b.label));
  const introRows = parsed.rows.filter((r) => !beatLabels.has(r.section));
  if (introRows.length > 0) {
    const introSec = introRows.reduce((s, r) => s + r.durationSec, 0);
    lines.push('0:00 Intro');
    runningSec += introSec;
  }

  for (const beat of levelTwoBeats) {
    const cleanLabel = beat.label.replace(/^\d{1,2}:\d{2}\s*[-–—·]?\s*/, '').trim() || beat.label;
    lines.push(`${formatDuration(runningSec)} ${cleanLabel}`);
    const beatRows = parsed.rows.filter((r) => r.section === beat.label);
    runningSec += beatRows.reduce((s, r) => s + r.durationSec, 0);
  }

  return lines.join('\n');
}

export async function copyRichHtmlToClipboard(html: string, plainText: string): Promise<void> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  ) {
    try {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plainText], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      return;
    } catch {
      // Fall through to plain text clipboard write
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(plainText);
    return;
  }

  throw new Error('Clipboard access is unavailable in this environment.');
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
  deviceCode: string
): Promise<OAuthAccountResult> {
  if (!isTauriRuntime()) {
    throw new Error('GitHub Device Flow polling requires the Cadence desktop app.');
  }
  return tauriInvoke<OAuthAccountResult>('oauth_poll_github_device', {
    clientId: clientId.trim(),
    deviceCode,
  });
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

  if (!isTauriRuntime()) {
    const providerNames: Record<PublishProviderId, string> = {
      google: 'Google Docs & Drive',
      github: 'GitHub',
      ghost: 'Ghost',
      wordpress: 'WordPress',
    };
    throw new Error(
      `Direct publishing to ${providerNames[provider]} runs natively from the Cadence desktop app using your OS Keychain (no intermediary servers). In browser preview, use Smart Exports on the left (Rich Copy for Substack/Medium, Teleprompter Copy, or YouTube Chapters) or inspect the output payload preview below.`
    );
  }

  let res: TauriPublishResult;

  if (provider === 'ghost') {
    const siteUrl = (account.siteUrl || '').trim();
    if (!siteUrl) {
      throw new Error('Ghost Site URL is missing. Configure it in Settings → Connections.');
    }
    const html = buildPublishHtml(doc, speakingWpm);
    res = await tauriInvoke<TauriPublishResult>('publish_to_ghost', {
      siteUrl,
      adminApiKey: secretOverride?.trim() || null,
      title: cleanTitle,
      html,
      tags: cleanTags,
      status,
      existingId: existingRemoteId || null,
    });
  } else if (provider === 'github') {
    const repo = (account.repo || '').trim();
    if (!repo || !repo.includes('/')) {
      throw new Error('GitHub repository must be in owner/repo format. Check Settings → Connections.');
    }
    const branch = (account.branch || 'main').trim() || 'main';
    const filePath = buildGithubFilePath(account, doc, cleanTitle);
    const content = buildGithubMarkdown(doc, cleanTags, status === 'draft', cleanTitle);
    const verb = existingRemoteId ? 'Update' : status === 'draft' ? 'Draft' : 'Publish';
    const commitMessage = `Cadence: ${verb} "${cleanTitle}"`;

    res = await tauriInvoke<TauriPublishResult>('publish_to_github', {
      repo,
      branch,
      filePath,
      content,
      commitMessage,
      openPr,
      tokenOverride: secretOverride?.trim() || null,
    });
  } else if (provider === 'google') {
    const html = buildPublishHtml(doc, speakingWpm);
    res = await tauriInvoke<TauriPublishResult>('publish_to_google_docs', {
      title: cleanTitle,
      html,
      folderName: account.driveFolder?.trim() || null,
      existingFileId: existingRemoteId || null,
    });
  } else {
    const siteUrl = (account.siteUrl || '').trim();
    const username = (account.username || '').trim();
    if (!siteUrl || !username) {
      throw new Error(
        'WordPress Site URL and Username are required. Configure them in Settings → Connections.'
      );
    }
    const html = buildPublishHtml(doc, speakingWpm);
    const wpStatus = status === 'published' ? 'publish' : 'draft';
    res = await tauriInvoke<TauriPublishResult>('publish_to_wordpress', {
      siteUrl,
      username,
      appPassword: secretOverride?.trim() || null,
      title: cleanTitle,
      html,
      status: wpStatus,
      existingId: existingRemoteId || null,
    });
  }

  return {
    provider: res.provider || provider,
    remoteId: res.remoteId,
    remoteUrl: res.remoteUrl,
    publishedAt: new Date().toISOString(),
    status: res.status === 'published' || res.status === 'publish' ? 'published' : 'draft',
  };
}

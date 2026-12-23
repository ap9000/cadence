import type { OutlineItem } from '../types';

export type FountainTokenType =
  | 'title_meta'
  | 'scene_heading'
  | 'action'
  | 'character'
  | 'dialogue'
  | 'parenthetical'
  | 'transition'
  | 'centered'
  | 'section'
  | 'synopsis'
  | 'note'
  | 'blank';

export interface FountainToken {
  type: FountainTokenType;
  text: string;
  line: number;
  key?: string;
}

export interface ParsedFountain {
  titlePage: Record<string, string>;
  tokens: FountainToken[];
  scenes: OutlineItem[];
  characters: string[];
  estimatedPages: number;
}

const SCENE_HEADING_RE = /^(INT\.|EXT\.|EST\.|INT\.\/EXT\.|INT\/EXT\.|I\/E\.)/i;
const TRANSITION_RE = /^[A-Z0-9\s]+TO:$/;
const BUILTIN_TRANSITIONS = new Set(['FADE IN:', 'FADE OUT.', 'FADE TO BLACK.', 'CUT TO BLACK.']);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatFountainInline(raw: string): string {
  let out = escapeHtml(raw);
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/_([^_]+)_/g, '<u>$1</u>');
  return out;
}

export function parseFountain(content: string): ParsedFountain {
  const lines = content.split('\n');
  const titlePage: Record<string, string> = {};
  const tokens: FountainToken[] = [];
  const scenes: OutlineItem[] = [];
  const characterSet = new Set<string>();

  let i = 0;
  // Parse optional Fountain title page key: value block at top of file
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      if (Object.keys(titlePage).length > 0) {
        i++;
      }
      break;
    }
    const metaMatch = line.match(/^(Title|Credit|Author|Authors|Source|Notes|Draft date|Date|Contact|Copyright)\s*:\s*(.*)$/i);
    if (metaMatch) {
      titlePage[metaMatch[1].toLowerCase()] = metaMatch[2].trim();
      tokens.push({ type: 'title_meta', key: metaMatch[1], text: metaMatch[2].trim(), line: i + 1 });
      i++;
    } else {
      break;
    }
  }

  let inDialogue = false;
  let sceneCounter = 0;

  for (; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const prevBlank = i === 0 || lines[i - 1].trim() === '';
    const nextNonBlank = i + 1 < lines.length && lines[i + 1].trim() !== '';

    if (!trimmed) {
      inDialogue = false;
      tokens.push({ type: 'blank', text: '', line: i + 1 });
      continue;
    }

    // Section heading (# Act I)
    if (trimmed.startsWith('#')) {
      inDialogue = false;
      const lvl = (trimmed.match(/^#+/) || ['#'])[0].length;
      const label = trimmed.replace(/^#+\s*/, '');
      tokens.push({ type: 'section', text: label, line: i + 1 });
      scenes.push({
        id: `sec-${i + 1}`,
        label,
        line: i + 1,
        level: lvl,
        kind: 'beat',
      });
      continue;
    }

    // Synopsis (= brief description)
    if (trimmed.startsWith('=')) {
      inDialogue = false;
      tokens.push({ type: 'synopsis', text: trimmed.replace(/^=\s*/, ''), line: i + 1 });
      continue;
    }

    // Inline note [[...]]
    if (trimmed.startsWith('[[') && trimmed.endsWith(']]')) {
      tokens.push({ type: 'note', text: trimmed.slice(2, -2).trim(), line: i + 1 });
      continue;
    }

    // Centered >TEXT<
    if (trimmed.startsWith('>') && trimmed.endsWith('<') && trimmed.length > 2) {
      inDialogue = false;
      tokens.push({ type: 'centered', text: trimmed.slice(1, -1).trim(), line: i + 1 });
      continue;
    }

    // Forced or standard Transition
    if (
      (trimmed.startsWith('>') && !trimmed.endsWith('<')) ||
      (prevBlank && (TRANSITION_RE.test(trimmed) || BUILTIN_TRANSITIONS.has(trimmed.toUpperCase())))
    ) {
      inDialogue = false;
      tokens.push({
        type: 'transition',
        text: trimmed.replace(/^>\s*/, '').toUpperCase(),
        line: i + 1,
      });
      continue;
    }

    // Scene Heading (INT. / EXT. or forced .HEADING)
    if (
      (trimmed.startsWith('.') && trimmed.length > 1 && !trimmed.startsWith('..')) ||
      (prevBlank && SCENE_HEADING_RE.test(trimmed))
    ) {
      inDialogue = false;
      sceneCounter++;
      const text = trimmed.replace(/^\./, '').toUpperCase();
      tokens.push({ type: 'scene_heading', text, line: i + 1 });
      scenes.push({
        id: `sc-${i + 1}`,
        label: text,
        detail: `Scene ${sceneCounter}`,
        line: i + 1,
        level: 2,
        kind: 'scene',
      });
      continue;
    }

    // Parenthetical inside dialogue
    if (inDialogue && trimmed.startsWith('(') && trimmed.endsWith(')')) {
      tokens.push({ type: 'parenthetical', text: trimmed, line: i + 1 });
      continue;
    }

    // Dialogue continuation
    if (inDialogue) {
      tokens.push({ type: 'dialogue', text: trimmed, line: i + 1 });
      continue;
    }

    // Character cue: ALL CAPS line after a blank line, followed by dialogue/parenthetical
    const isForcedChar = trimmed.startsWith('@');
    const cleanedChar = isForcedChar ? trimmed.slice(1).trim() : trimmed;
    const isAllCapsChar =
      prevBlank &&
      nextNonBlank &&
      cleanedChar.length <= 42 &&
      /[A-Z]/.test(cleanedChar) &&
      cleanedChar === cleanedChar.toUpperCase() &&
      !SCENE_HEADING_RE.test(cleanedChar) &&
      !TRANSITION_RE.test(cleanedChar) &&
      !BUILTIN_TRANSITIONS.has(cleanedChar);

    if (isForcedChar || isAllCapsChar) {
      inDialogue = true;
      const baseName = cleanedChar.replace(/\s*\([^)]*\)\s*$/, '').replace(/\^$/, '').trim();
      if (baseName) characterSet.add(baseName);
      tokens.push({ type: 'character', text: cleanedChar, line: i + 1 });
      continue;
    }

    // Default: Action line
    tokens.push({ type: 'action', text: trimmed, line: i + 1 });
  }

  // Approximate industry page count (~54 weighted lines per page)
  let weightedLines = 0;
  for (const t of tokens) {
    switch (t.type) {
      case 'scene_heading':
        weightedLines += 2.5;
        break;
      case 'action':
        weightedLines += Math.max(1, Math.ceil(t.text.length / 60)) + 0.5;
        break;
      case 'character':
        weightedLines += 1.5;
        break;
      case 'dialogue':
        weightedLines += Math.max(1, Math.ceil(t.text.length / 35));
        break;
      case 'parenthetical':
      case 'transition':
        weightedLines += 1.5;
        break;
      default:
        break;
    }
  }

  const estimatedPages = weightedLines > 0 ? Math.max(0.5, Math.round((weightedLines / 54) * 10) / 10) : 0;

  return {
    titlePage,
    tokens,
    scenes,
    characters: Array.from(characterSet),
    estimatedPages,
  };
}

export function renderFountainHtml(parsed: ParsedFountain): string {
  const parts: string[] = [];

  if (parsed.titlePage.title) {
    parts.push('<div class="fountain-title-page">');
    parts.push(`<div class="fountain-title">${escapeHtml(parsed.titlePage.title)}</div>`);
    if (parsed.titlePage.credit) {
      parts.push(`<div class="fountain-credit">${escapeHtml(parsed.titlePage.credit)}</div>`);
    }
    if (parsed.titlePage.author || parsed.titlePage.authors) {
      parts.push(
        `<div class="fountain-author">${escapeHtml(parsed.titlePage.author || parsed.titlePage.authors)}</div>`
      );
    }
    const metaFooter = [parsed.titlePage['draft date'] || parsed.titlePage.date, parsed.titlePage.contact]
      .filter(Boolean)
      .join('  ·  ');
    if (metaFooter) {
      parts.push(`<div class="fountain-meta-footer">${escapeHtml(metaFooter)}</div>`);
    }
    parts.push('</div>');
  }

  parts.push('<div class="fountain-body">');
  let sceneNum = 0;
  for (const tok of parsed.tokens) {
    switch (tok.type) {
      case 'scene_heading':
        sceneNum++;
        parts.push(
          `<div class="fountain-scene"><span class="fountain-scene-num">${sceneNum}</span>${formatFountainInline(tok.text)}</div>`
        );
        break;
      case 'action':
        parts.push(`<div class="fountain-action">${formatFountainInline(tok.text)}</div>`);
        break;
      case 'character':
        parts.push(`<div class="fountain-character">${formatFountainInline(tok.text)}</div>`);
        break;
      case 'parenthetical':
        parts.push(`<div class="fountain-parenthetical">${formatFountainInline(tok.text)}</div>`);
        break;
      case 'dialogue':
        parts.push(`<div class="fountain-dialogue">${formatFountainInline(tok.text)}</div>`);
        break;
      case 'transition': {
        const cls = tok.text === 'FADE IN:' ? 'fountain-action' : 'fountain-transition';
        parts.push(`<div class="${cls}">${formatFountainInline(tok.text)}</div>`);
        break;
      }
      case 'centered':
        parts.push(`<div class="fountain-centered">${formatFountainInline(tok.text)}</div>`);
        break;
      case 'section':
        parts.push(`<div class="fountain-section">${formatFountainInline(tok.text)}</div>`);
        break;
      case 'synopsis':
        parts.push(`<div class="fountain-synopsis">${formatFountainInline(tok.text)}</div>`);
        break;
      case 'note':
        parts.push(`<div class="fountain-note">${formatFountainInline(tok.text)}</div>`);
        break;
      default:
        break;
    }
  }
  parts.push('</div>');
  return parts.join('\n');
}

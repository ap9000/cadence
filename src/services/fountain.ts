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
  | 'boneyard'
  | 'page_break'
  | 'lyric'
  | 'blank';

export interface FountainNote {
  id: string;
  text: string;
  rawText: string;
  color?: string;
  line: number;
  inline: boolean;
}

export interface FountainToken {
  type: FountainTokenType;
  text: string;
  line: number;
  endLine?: number;
  key?: string;
  sceneNumber?: string;
  dual?: 'left' | 'right';
  depth?: number;
  color?: string;
  character?: string;
  extension?: string;
  forced?: boolean;
  notes?: FountainNote[];
  /** Text before stripping inline [[notes]] (with boneyard removed), for includeNonPrinting preview. */
  rawText?: string;
}

export interface ParsedFountain {
  titlePage: Record<string, string>;
  titlePageLines: Record<string, string[]>;
  tokens: FountainToken[];
  scenes: OutlineItem[];
  characters: string[];
  notes: FountainNote[];
  estimatedPages: number;
  pageCount: number;
}

export interface RenderFountainOptions {
  includeNonPrinting?: boolean;
  paginate?: boolean;
  watermark?: string;
  highlightCharacter?: string;
  autoSceneNumbers?: boolean;
}

export interface PaginatedElement {
  type: FountainTokenType | 'more' | 'dual_dialogue';
  text: string;
  rawText?: string;
  line: number;
  sceneNumber?: string;
  autoSceneNumber?: number;
  character?: string;
  color?: string;
  depth?: number;
  synthetic?: boolean;
  left?: PaginatedElement[];
  right?: PaginatedElement[];
  lineCount: number;
}

export interface FountainPage {
  pageNumber: number;
  elements: PaginatedElement[];
  lineCount: number;
}

export interface PaginatedFountain {
  hasTitlePage: boolean;
  titlePage: Record<string, string>;
  titlePageLines: Record<string, string[]>;
  pages: FountainPage[];
  totalPages: number;
}

export interface FountainSmartType {
  characters: string[];
  locations: string[];
  sceneIntros: string[];
  timesOfDay: string[];
  transitions: string[];
  extensions: string[];
}

export type CharacterGender = 'F' | 'M' | 'NB' | 'U';

export interface FountainCharacterStats {
  name: string;
  dialogueBlocks: number;
  lineCount: number;
  wordCount: number;
  wordSharePct: number;
  sceneCount: number;
  scenes: number[];
  gender: CharacterGender;
}

export interface FountainSceneStats {
  index: number;
  sceneNumber: string;
  heading: string;
  line: number;
  endLine: number;
  estimatedLines: number;
  estimatedPages: number;
  proportionPct: number;
  actionLines: number;
  dialogueLines: number;
  characters: string[];
}

export interface FountainGenderBucket {
  characters: number;
  dialogueBlocks: number;
  words: number;
  wordSharePct: number;
}

export interface FountainGenderStats {
  F: FountainGenderBucket;
  M: FountainGenderBucket;
  NB: FountainGenderBucket;
  U: FountainGenderBucket;
}

export interface FountainAnalytics {
  totalWords: number;
  dialogueWords: number;
  actionWords: number;
  dialogueLines: number;
  actionLines: number;
  dialogueToActionRatio: number;
  dialoguePct: number;
  actionPct: number;
  sceneCount: number;
  pageCount: number;
  estimatedPages: number;
  characters: FountainCharacterStats[];
  scenes: FountainSceneStats[];
  genderBreakdown: FountainGenderStats;
}

// 12pt Courier Prime US Letter screenplay pagination metrics
export const FOUNTAIN_LINES_PER_PAGE = 55;
export const FOUNTAIN_ACTION_CPL = 60;
export const FOUNTAIN_DIALOGUE_CPL = 35;
export const FOUNTAIN_DUAL_DIALOGUE_CPL = 28;
export const FOUNTAIN_PARENTHETICAL_CPL = 25;
export const FOUNTAIN_SCENE_CPL = 60;
export const FOUNTAIN_CENTERED_CPL = 55;

const SCENE_HEADING_RE =
  /^(?:INT\.\/EXT\.?|INT\/EXT\.?|I\/E\.?|INT\.|EXT\.|EST\.|(?:INT|EXT|EST)\s)/i;
const SCENE_NUMBER_RE = /\s+#([A-Za-z0-9.-]+)#\s*$/;
const TRANSITION_RE = /^[A-Z0-9\s]+TO:$/;
const BUILTIN_TRANSITIONS = new Set([
  'FADE IN:',
  'FADE OUT.',
  'FADE TO BLACK.',
  'CUT TO BLACK.',
  'SMASH CUT TO:',
  'MATCH CUT TO:',
  'DISSOLVE TO:',
  'INTERCUT:',
]);
const PAGE_BREAK_RE = /^={3,}\s*$/;

const KNOWN_TITLE_KEYS = new Set([
  'title',
  'credit',
  'author',
  'authors',
  'source',
  'notes',
  'draft date',
  'date',
  'contact',
  'copyright',
  'revision',
  'episode',
  'series',
  'written by',
]);

const NOTE_COLOR_RE =
  /^(red|blue|green|yellow|orange|purple|pink|gray|grey|cyan|magenta|brown|#[0-9a-fA-F]{3,6})\s*:\s*([\s\S]*)$/i;

const DEFAULT_SCENE_INTROS = ['INT.', 'EXT.', 'INT./EXT.', 'EXT./INT.', 'EST.', 'I/E.'];
const DEFAULT_TIMES_OF_DAY = [
  'DAY',
  'NIGHT',
  'CONTINUOUS',
  'LATER',
  'MOMENTS LATER',
  'SAME',
  'DAWN',
  'DUSK',
  'MORNING',
  'EVENING',
];
const DEFAULT_TRANSITIONS = [
  'CUT TO:',
  'SMASH CUT TO:',
  'MATCH CUT TO:',
  'DISSOLVE TO:',
  'FADE IN:',
  'FADE OUT.',
  'FADE TO BLACK.',
  'CUT TO BLACK.',
  'INTERCUT:',
];
const DEFAULT_EXTENSIONS = ['V.O.', 'O.S.', 'O.C.', "CONT'D", 'PRE-LAP', 'FILTERED', 'ON PHONE'];

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countTextWords(text: string): number {
  const cleaned = text
    .replace(/\*\*\*|\*\*|\*|_/g, '')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

export function parseNoteContent(raw: string): { text: string; color?: string } {
  const trimmed = raw.trim();
  const m = trimmed.match(NOTE_COLOR_RE);
  if (m) {
    const color = m[1].toLowerCase() === 'grey' ? 'gray' : m[1].toLowerCase();
    return { text: m[2].trim(), color };
  }
  return { text: trimmed };
}

export function formatFountainInline(raw: string, includeInlineNotes = false): string {
  // Handle escaped asterisks and underscores cleanly using private-use placeholders
  const escStar = '\uE001';
  const escUnder = '\uE002';
  let prepared = raw
    .replace(/\\\*/g, escStar)
    .replace(/\\_/g, escUnder);

  // Protect inline [[notes]] before escaping/formatting
  const notePlaceholders: string[] = [];
  prepared = prepared.replace(/\[\[([\s\S]*?)\]\]/g, (_match, inner: string) => {
    if (!includeInlineNotes) return '';
    const { text, color } = parseNoteContent(inner);
    const colorClass = color && !color.startsWith('#') ? ` ft-note-${color}` : '';
    const colorStyle =
      color && color.startsWith('#') ? ` style="--ft-note-accent:${escapeHtml(color)}"` : '';
    const rendered = `<span class="fountain-note fountain-note-inline${colorClass}"${colorStyle}>${escapeHtml(
      text
    )}</span>`;
    const idx = notePlaceholders.length;
    notePlaceholders.push(rendered);
    return `\uE010${idx}\uE011`;
  });

  let out = escapeHtml(prepared);
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/_([^_]+)_/g, '<u>$1</u>');

  out = out
    .replace(new RegExp(escStar, 'g'), '*')
    .replace(new RegExp(escUnder, 'g'), '_');

  if (notePlaceholders.length > 0) {
    out = out.replace(/\uE010(\d+)\uE011/g, (_m, idxStr: string) => {
      return notePlaceholders[Number(idxStr)] ?? '';
    });
  }

  return out;
}

/** Strip inline [[notes]] from a line, returning clean text and extracted notes. */
function extractInlineNotes(
  text: string,
  lineNum: number,
  noteCounter: { count: number }
): { clean: string; notes: FountainNote[] } {
  const notes: FountainNote[] = [];
  if (!text.includes('[[')) {
    return { clean: text, notes };
  }
  const clean = text
    .replace(/\[\[([\s\S]*?)\]\]/g, (_m, inner: string) => {
      const parsed = parseNoteContent(inner);
      noteCounter.count++;
      notes.push({
        id: `note-${lineNum}-${noteCounter.count}`,
        text: parsed.text,
        rawText: inner.trim(),
        color: parsed.color,
        line: lineNum,
        inline: true,
      });
      return '';
    })
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();

  return { clean, notes };
}

/** Parse character cue into baseName, optional extension, and dual flag. */
function parseCharacterCue(rawCue: string): {
  display: string;
  baseName: string;
  extension?: string;
  isDual: boolean;
} {
  let working = rawCue.trim();
  const isDual = /\^$/.test(working);
  if (isDual) {
    working = working.replace(/\s*\^$/, '').trim();
  }

  let extension: string | undefined;
  const extMatch = working.match(/\(([^)]+)\)\s*$/);
  if (extMatch) {
    extension = extMatch[1].trim();
  }

  const baseName = working.replace(/\s*\([^)]*\)\s*$/, '').trim();
  return {
    display: working,
    baseName,
    extension,
    isDual,
  };
}

/** Check if a line can start a Fountain title page block. */
function matchTitlePageKey(line: string, nextLine?: string): { key: string; value: string } | null {
  const m = line.match(/^([A-Za-z][A-Za-z0-9 _-]{0,30})\s*:\s*(.*)$/);
  if (!m) return null;
  const key = m[1].trim();
  const lowerKey = key.toLowerCase();
  const value = m[2].trim();

  // Never mistake transitions like "FADE IN:" or "CUT TO:" for title page metadata
  const upperWhole = line.trim().toUpperCase();
  if (BUILTIN_TRANSITIONS.has(upperWhole) || TRANSITION_RE.test(upperWhole)) {
    return null;
  }

  if (KNOWN_TITLE_KEYS.has(lowerKey)) {
    return { key, value };
  }

  // Allow custom Fountain title-page keys (e.g. "Episode: Pilot") only if not ALL CAPS
  // and either have an inline value or indented continuation on the next line.
  const isAllCaps = key === key.toUpperCase() && /[A-Z]/.test(key);
  if (!isAllCaps && (value.length > 0 || (nextLine !== undefined && /^(?:\t| {2,})\S/.test(nextLine)))) {
    return { key, value };
  }

  return null;
}

/** Mark the immediately preceding dialogue block as dual: 'left' if valid. */
function markPreviousDialogueAsDualLeft(tokens: FountainToken[]): boolean {
  let idx = tokens.length - 1;
  // Walk backwards over trailing blank / non-printing tokens
  while (
    idx >= 0 &&
    (tokens[idx].type === 'blank' ||
      tokens[idx].type === 'note' ||
      tokens[idx].type === 'boneyard')
  ) {
    idx--;
  }

  if (idx < 0) return false;

  const dialogueTypes = new Set<FountainTokenType>(['dialogue', 'parenthetical', 'lyric']);
  if (!dialogueTypes.has(tokens[idx].type) && tokens[idx].type !== 'character') {
    return false;
  }

  const endIdx = idx;
  while (idx >= 0 && dialogueTypes.has(tokens[idx].type)) {
    idx--;
  }

  if (idx < 0 || tokens[idx].type !== 'character') {
    return false;
  }

  // Do not chain a 3rd block onto an already-paired right block
  if (tokens[idx].dual === 'right') {
    return false;
  }

  for (let k = idx; k <= endIdx; k++) {
    tokens[k].dual = 'left';
  }
  return true;
}

export function parseFountain(content: string): ParsedFountain {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const titlePage: Record<string, string> = {};
  const titlePageLines: Record<string, string[]> = {};
  const tokens: FountainToken[] = [];
  const scenes: OutlineItem[] = [];
  const notes: FountainNote[] = [];
  const characterSet = new Set<string>();
  const noteCounter = { count: 0 };

  let i = 0;

  // 1. Parse optional Fountain 1.1 Title Page (including multi-line indented values)
  let currentTitleKey: string | null = null;
  let currentTitleDisplayKey: string | null = null;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      if (Object.keys(titlePage).length > 0) {
        i++;
      }
      break;
    }

    // Indented continuation line for previous title page key (2+ spaces or tab)
    if (currentTitleKey && /^(?:\t| {2,})\S/.test(line)) {
      const val = line.trim();
      titlePageLines[currentTitleKey].push(val);
      titlePage[currentTitleKey] = titlePageLines[currentTitleKey].join('\n');
      // Update the corresponding title_meta token text too
      for (let t = tokens.length - 1; t >= 0; t--) {
        if (tokens[t].type === 'title_meta' && tokens[t].key === currentTitleDisplayKey) {
          tokens[t].text = titlePage[currentTitleKey];
          tokens[t].endLine = i + 1;
          break;
        }
      }
      i++;
      continue;
    }

    const meta = matchTitlePageKey(line, lines[i + 1]);
    if (meta) {
      currentTitleKey = meta.key.toLowerCase();
      currentTitleDisplayKey = meta.key;
      titlePageLines[currentTitleKey] = meta.value ? [meta.value] : [];
      titlePage[currentTitleKey] = meta.value;
      tokens.push({
        type: 'title_meta',
        key: meta.key,
        text: meta.value,
        line: i + 1,
        endLine: i + 1,
      });
      i++;
    } else {
      break;
    }
  }

  // 2. Pre-process Boneyard (/* ... */) blocks and scan Fountain body
  let inDialogue = false;
  let currentDialogueDual: 'right' | undefined;
  let currentDialogueCharacter: string | undefined;
  let sceneCounter = 0;

  let inBoneyard = false;
  let boneyardStartLine = 0;
  let boneyardLines: string[] = [];

  let inMultiNote = false;
  let multiNoteStartLine = 0;
  let multiNoteLines: string[] = [];

  const nextLineHasContent = (index: number): boolean => {
    for (let j = index + 1; j < lines.length; j++) {
      const l = lines[j];
      if (/^ {2,}$/.test(l)) return true;
      if (l.trim() === '') return false;
      // Skip pure boneyard/note lines when looking ahead? No, standard Fountain checks next physical line
      return true;
    }
    return false;
  };

  for (; i < lines.length; i++) {
    const rawOriginal = lines[i];
    const lineNum = i + 1;

    // Continue an open multi-line boneyard /* ... */
    if (inBoneyard) {
      const closeIdx = rawOriginal.indexOf('*/');
      if (closeIdx === -1) {
        boneyardLines.push(rawOriginal);
        continue;
      }
      boneyardLines.push(rawOriginal.slice(0, closeIdx));
      tokens.push({
        type: 'boneyard',
        text: boneyardLines.join('\n').trim(),
        line: boneyardStartLine,
        endLine: lineNum,
      });
      inBoneyard = false;
      boneyardLines = [];

      const afterClose = rawOriginal.slice(closeIdx + 2);
      if (!afterClose.trim()) {
        continue;
      }
      // Process remainder of line after */
      lines[i] = afterClose;
      i--;
      continue;
    }

    // Continue an open multi-line full-line note [[ ... ]]
    if (inMultiNote) {
      const closeIdx = rawOriginal.indexOf(']]');
      if (closeIdx === -1) {
        multiNoteLines.push(rawOriginal);
        continue;
      }
      multiNoteLines.push(rawOriginal.slice(0, closeIdx));
      const fullRaw = multiNoteLines.join('\n').trim();
      const parsedNote = parseNoteContent(fullRaw);
      noteCounter.count++;
      const noteObj: FountainNote = {
        id: `note-${multiNoteStartLine}-${noteCounter.count}`,
        text: parsedNote.text,
        rawText: fullRaw,
        color: parsedNote.color,
        line: multiNoteStartLine,
        inline: false,
      };
      notes.push(noteObj);
      tokens.push({
        type: 'note',
        text: parsedNote.text,
        rawText: fullRaw,
        color: parsedNote.color,
        line: multiNoteStartLine,
        endLine: lineNum,
      });
      inMultiNote = false;
      multiNoteLines = [];
      continue;
    }

    // Handle boneyard starting on this line (full-line, inline, or multi-line start)
    let raw = rawOriginal;
    if (raw.includes('/*')) {
      // Full-line single-line boneyard: /* ... */
      const trimmedCheck = raw.trim();
      if (trimmedCheck.startsWith('/*') && trimmedCheck.endsWith('*/') && trimmedCheck.indexOf('*/') === trimmedCheck.length - 2) {
        tokens.push({
          type: 'boneyard',
          text: trimmedCheck.slice(2, -2).trim(),
          line: lineNum,
          endLine: lineNum,
        });
        continue;
      }

      // Strip complete inline /* ... */ segments first
      const inlineBoneyards: string[] = [];
      raw = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => {
        inlineBoneyards.push(m.slice(2, -2).trim());
        return '';
      });

      // Check if an unclosed /* remains on this line
      const openIdx = raw.indexOf('/*');
      if (openIdx !== -1) {
        const beforeOpen = raw.slice(0, openIdx);
        inBoneyard = true;
        boneyardStartLine = lineNum;
        boneyardLines = [raw.slice(openIdx + 2)];
        raw = beforeOpen;
        if (!raw.trim()) {
          continue;
        }
      } else if (!raw.trim() && inlineBoneyards.length > 0) {
        tokens.push({
          type: 'boneyard',
          text: inlineBoneyards.join('\n'),
          line: lineNum,
          endLine: lineNum,
        });
        continue;
      }
    }

    // Fountain 1.1: Two or more spaces on an otherwise empty line inside dialogue
    // represents an intentional blank line inside dialogue (does NOT end dialogue!)
    if (inDialogue && /^ {2,}$/.test(raw)) {
      tokens.push({
        type: 'dialogue',
        text: '',
        line: lineNum,
        dual: currentDialogueDual,
        character: currentDialogueCharacter,
      });
      continue;
    }

    const trimmed = raw.trim();
    const prevToken = tokens.length > 0 ? tokens[tokens.length - 1] : null;
    const prevBlank =
      i === 0 ||
      prevToken === null ||
      prevToken.type === 'blank' ||
      prevToken.type === 'title_meta' ||
      prevToken.type === 'page_break' ||
      prevToken.type === 'boneyard' ||
      prevToken.type === 'section' ||
      prevToken.type === 'synopsis' ||
      (prevToken.type === 'note' && (i === 0 || lines[i - 1].trim() === '' || lines[i - 1].trim().startsWith('[[')));
    const nextNonBlank = nextLineHasContent(i);

    if (!trimmed) {
      inDialogue = false;
      currentDialogueDual = undefined;
      currentDialogueCharacter = undefined;
      tokens.push({ type: 'blank', text: '', line: lineNum });
      continue;
    }

    // Full-line note [[...]] (single-line or multi-line start)
    if (trimmed.startsWith('[[')) {
      if (trimmed.endsWith(']]') && trimmed.indexOf(']]') === trimmed.length - 2) {
        const inner = trimmed.slice(2, -2).trim();
        const parsedNote = parseNoteContent(inner);
        noteCounter.count++;
        notes.push({
          id: `note-${lineNum}-${noteCounter.count}`,
          text: parsedNote.text,
          rawText: inner,
          color: parsedNote.color,
          line: lineNum,
          inline: false,
        });
        tokens.push({
          type: 'note',
          text: parsedNote.text,
          rawText: inner,
          color: parsedNote.color,
          line: lineNum,
        });
        continue;
      } else if (!trimmed.includes(']]')) {
        inMultiNote = true;
        multiNoteStartLine = lineNum;
        multiNoteLines = [trimmed.slice(2)];
        continue;
      }
    }

    // Page Break (=== or more) — MUST precede Synopsis (=)
    if (PAGE_BREAK_RE.test(trimmed)) {
      inDialogue = false;
      currentDialogueDual = undefined;
      currentDialogueCharacter = undefined;
      tokens.push({ type: 'page_break', text: '', line: lineNum });
      continue;
    }

    // Section heading (# Act I, ## Sequence 1, etc.)
    if (trimmed.startsWith('#')) {
      inDialogue = false;
      currentDialogueDual = undefined;
      currentDialogueCharacter = undefined;
      const lvl = (trimmed.match(/^#+/) || ['#'])[0].length;
      const label = trimmed.replace(/^#+\s*/, '');
      tokens.push({ type: 'section', text: label, depth: lvl, line: lineNum });
      scenes.push({
        id: `sec-${lineNum}`,
        label,
        line: lineNum,
        level: lvl,
        kind: 'beat',
      });
      continue;
    }

    // Synopsis (= brief description)
    if (trimmed.startsWith('=')) {
      inDialogue = false;
      currentDialogueDual = undefined;
      currentDialogueCharacter = undefined;
      tokens.push({ type: 'synopsis', text: trimmed.replace(/^=\s*/, ''), line: lineNum });
      continue;
    }

    // Forced Action (!text)
    if (trimmed.startsWith('!')) {
      inDialogue = false;
      currentDialogueDual = undefined;
      currentDialogueCharacter = undefined;
      const rawBody = raw.trimStart().slice(1).trimEnd();
      const { clean, notes: inlineNotes } = extractInlineNotes(rawBody, lineNum, noteCounter);
      if (inlineNotes.length > 0) notes.push(...inlineNotes);
      tokens.push({
        type: 'action',
        text: clean,
        rawText: inlineNotes.length > 0 ? rawBody : undefined,
        notes: inlineNotes.length > 0 ? inlineNotes : undefined,
        forced: true,
        line: lineNum,
      });
      continue;
    }

    // Lyrics (~text)
    if (trimmed.startsWith('~')) {
      const rawBody = trimmed.slice(1).trim();
      const { clean, notes: inlineNotes } = extractInlineNotes(rawBody, lineNum, noteCounter);
      if (inlineNotes.length > 0) notes.push(...inlineNotes);
      tokens.push({
        type: 'lyric',
        text: clean,
        rawText: inlineNotes.length > 0 ? rawBody : undefined,
        notes: inlineNotes.length > 0 ? inlineNotes : undefined,
        dual: inDialogue ? currentDialogueDual : undefined,
        character: inDialogue ? currentDialogueCharacter : undefined,
        line: lineNum,
      });
      continue;
    }

    // Centered (>TEXT<)
    if (trimmed.startsWith('>') && trimmed.endsWith('<') && trimmed.length >= 2) {
      inDialogue = false;
      currentDialogueDual = undefined;
      currentDialogueCharacter = undefined;
      const rawBody = trimmed.slice(1, -1).trim();
      const { clean, notes: inlineNotes } = extractInlineNotes(rawBody, lineNum, noteCounter);
      if (inlineNotes.length > 0) notes.push(...inlineNotes);
      tokens.push({
        type: 'centered',
        text: clean,
        rawText: inlineNotes.length > 0 ? rawBody : undefined,
        notes: inlineNotes.length > 0 ? inlineNotes : undefined,
        line: lineNum,
      });
      continue;
    }

    // Forced (>TRANSITION) or Standard Transition
    const isForcedTransition = trimmed.startsWith('>') && !trimmed.endsWith('<');
    if (
      isForcedTransition ||
      (prevBlank && (TRANSITION_RE.test(trimmed) || BUILTIN_TRANSITIONS.has(trimmed.toUpperCase())))
    ) {
      inDialogue = false;
      currentDialogueDual = undefined;
      currentDialogueCharacter = undefined;
      const rawBody = isForcedTransition ? trimmed.replace(/^>\s*/, '') : trimmed.toUpperCase();
      const { clean, notes: inlineNotes } = extractInlineNotes(rawBody, lineNum, noteCounter);
      if (inlineNotes.length > 0) notes.push(...inlineNotes);
      tokens.push({
        type: 'transition',
        text: clean,
        rawText: inlineNotes.length > 0 ? rawBody : undefined,
        notes: inlineNotes.length > 0 ? inlineNotes : undefined,
        forced: isForcedTransition || undefined,
        line: lineNum,
      });
      continue;
    }

    // Scene Heading (INT./EXT./etc. or forced .HEADING) with optional #12A# scene number
    const isForcedScene = trimmed.startsWith('.') && trimmed.length > 1 && !trimmed.startsWith('..');
    if (isForcedScene || (prevBlank && SCENE_HEADING_RE.test(trimmed))) {
      inDialogue = false;
      currentDialogueDual = undefined;
      currentDialogueCharacter = undefined;
      sceneCounter++;

      let rawHeading = isForcedScene ? trimmed.slice(1).trim() : trimmed;
      const { clean: withoutNotes, notes: inlineNotes } = extractInlineNotes(
        rawHeading,
        lineNum,
        noteCounter
      );
      if (inlineNotes.length > 0) notes.push(...inlineNotes);

      let sceneNumber: string | undefined;
      let cleanHeading = withoutNotes;
      const numMatch = cleanHeading.match(SCENE_NUMBER_RE);
      if (numMatch) {
        sceneNumber = numMatch[1];
        cleanHeading = cleanHeading.replace(SCENE_NUMBER_RE, '').trim();
        rawHeading = rawHeading.replace(SCENE_NUMBER_RE, '').trim();
      }

      const upperHeading = cleanHeading.toUpperCase();
      tokens.push({
        type: 'scene_heading',
        text: upperHeading,
        rawText: inlineNotes.length > 0 ? rawHeading.toUpperCase() : undefined,
        notes: inlineNotes.length > 0 ? inlineNotes : undefined,
        sceneNumber,
        forced: isForcedScene || undefined,
        line: lineNum,
      });
      scenes.push({
        id: `sc-${lineNum}`,
        label: upperHeading,
        detail: sceneNumber ? `Scene ${sceneNumber}` : `Scene ${sceneCounter}`,
        line: lineNum,
        level: 2,
        kind: 'scene',
      });
      continue;
    }

    // Parenthetical inside dialogue
    if (inDialogue && trimmed.startsWith('(') && trimmed.endsWith(')')) {
      const { clean, notes: inlineNotes } = extractInlineNotes(trimmed, lineNum, noteCounter);
      if (inlineNotes.length > 0) notes.push(...inlineNotes);
      tokens.push({
        type: 'parenthetical',
        text: clean,
        rawText: inlineNotes.length > 0 ? trimmed : undefined,
        notes: inlineNotes.length > 0 ? inlineNotes : undefined,
        dual: currentDialogueDual,
        character: currentDialogueCharacter,
        line: lineNum,
      });
      continue;
    }

    // Dialogue continuation
    if (inDialogue) {
      const { clean, notes: inlineNotes } = extractInlineNotes(trimmed, lineNum, noteCounter);
      if (inlineNotes.length > 0) notes.push(...inlineNotes);
      tokens.push({
        type: 'dialogue',
        text: clean,
        rawText: inlineNotes.length > 0 ? trimmed : undefined,
        notes: inlineNotes.length > 0 ? inlineNotes : undefined,
        dual: currentDialogueDual,
        character: currentDialogueCharacter,
        line: lineNum,
      });
      continue;
    }

    // Character cue: forced @CHARACTER or ALL CAPS line after blank line followed by dialogue
    const isForcedChar = trimmed.startsWith('@');
    const rawCharLine = isForcedChar ? trimmed.slice(1).trim() : trimmed;
    const { clean: cleanCharLine, notes: charInlineNotes } = extractInlineNotes(
      rawCharLine,
      lineNum,
      noteCounter
    );
    const parsedChar = parseCharacterCue(cleanCharLine);

    const isAllCapsChar =
      prevBlank &&
      nextNonBlank &&
      !cleanCharLine.startsWith('(') &&
      parsedChar.baseName.length > 0 &&
      parsedChar.display.length <= 48 &&
      /[A-Z]/.test(parsedChar.baseName) &&
      parsedChar.baseName === parsedChar.baseName.toUpperCase() &&
      !SCENE_HEADING_RE.test(parsedChar.display) &&
      !TRANSITION_RE.test(parsedChar.display) &&
      !BUILTIN_TRANSITIONS.has(parsedChar.display.toUpperCase());

    if (isForcedChar || isAllCapsChar) {
      if (charInlineNotes.length > 0) notes.push(...charInlineNotes);
      inDialogue = true;
      currentDialogueCharacter = parsedChar.baseName.toUpperCase();
      currentDialogueDual = undefined;

      if (parsedChar.isDual) {
        const paired = markPreviousDialogueAsDualLeft(tokens);
        if (paired) {
          currentDialogueDual = 'right';
        }
      }

      if (parsedChar.baseName) {
        characterSet.add(parsedChar.baseName.toUpperCase());
      }

      tokens.push({
        type: 'character',
        text: parsedChar.display,
        rawText: charInlineNotes.length > 0 ? rawCharLine.replace(/\s*\^$/, '').trim() : undefined,
        notes: charInlineNotes.length > 0 ? charInlineNotes : undefined,
        character: parsedChar.baseName.toUpperCase(),
        extension: parsedChar.extension,
        dual: currentDialogueDual,
        forced: isForcedChar || undefined,
        line: lineNum,
      });
      continue;
    }

    // Default: Action line
    const { clean, notes: inlineNotes } = extractInlineNotes(trimmed, lineNum, noteCounter);
    if (inlineNotes.length > 0) notes.push(...inlineNotes);
    tokens.push({
      type: 'action',
      text: clean,
      rawText: inlineNotes.length > 0 ? trimmed : undefined,
      notes: inlineNotes.length > 0 ? inlineNotes : undefined,
      line: lineNum,
    });
  }

  // Close any unclosed boneyard / multi-line note gracefully at EOF
  if (inBoneyard && boneyardLines.length > 0) {
    tokens.push({
      type: 'boneyard',
      text: boneyardLines.join('\n').trim(),
      line: boneyardStartLine,
      endLine: lines.length,
    });
  }
  if (inMultiNote && multiNoteLines.length > 0) {
    const fullRaw = multiNoteLines.join('\n').trim();
    const parsedNote = parseNoteContent(fullRaw);
    noteCounter.count++;
    notes.push({
      id: `note-${multiNoteStartLine}-${noteCounter.count}`,
      text: parsedNote.text,
      rawText: fullRaw,
      color: parsedNote.color,
      line: multiNoteStartLine,
      inline: false,
    });
    tokens.push({
      type: 'note',
      text: parsedNote.text,
      rawText: fullRaw,
      color: parsedNote.color,
      line: multiNoteStartLine,
      endLine: lines.length,
    });
  }

  const partial: ParsedFountain = {
    titlePage,
    titlePageLines,
    tokens,
    scenes,
    characters: Array.from(characterSet),
    notes,
    estimatedPages: 0,
    pageCount: 0,
  };

  // Compute accurate pagination based on 12pt Courier Prime metrics
  const paginated = paginateFountain(partial, { includeNonPrinting: false });
  const totalPages = paginated.totalPages;
  let estimatedPages = 0;
  if (totalPages > 0) {
    const lastPage = paginated.pages[paginated.pages.length - 1];
    const exactFraction = (totalPages - 1) + Math.min(1, lastPage.lineCount / FOUNTAIN_LINES_PER_PAGE);
    estimatedPages = Math.max(0.5, Math.round(exactFraction * 10) / 10);
  }

  partial.estimatedPages = estimatedPages;
  partial.pageCount = totalPages;

  return partial;
}

/** Word-wrap text into exact Courier line chunks at `maxChars` columns. */
export function wrapCourierLines(text: string, maxChars: number): string[] {
  if (!text) return [''];
  const stripped = text.replace(/\*\*\*|\*\*|\*|_/g, '');
  if (stripped.length <= maxChars) return [text];

  const words = text.split(/\s+/);
  const result: string[] = [];
  let current = '';
  let currentVisibleLen = 0;

  for (const word of words) {
    const visibleWordLen = word.replace(/\*\*\*|\*\*|\*|_/g, '').length;
    if (!current) {
      if (visibleWordLen <= maxChars) {
        current = word;
        currentVisibleLen = visibleWordLen;
      } else {
        // Hard-break a single overlong token
        let remaining = word;
        while (remaining.length > maxChars) {
          result.push(remaining.slice(0, maxChars));
          remaining = remaining.slice(maxChars);
        }
        current = remaining;
        currentVisibleLen = remaining.length;
      }
    } else if (currentVisibleLen + 1 + visibleWordLen <= maxChars) {
      current += ` ${word}`;
      currentVisibleLen += 1 + visibleWordLen;
    } else {
      result.push(current);
      current = word;
      currentVisibleLen = visibleWordLen;
    }
  }

  if (current) {
    result.push(current);
  }
  return result.length > 0 ? result : [''];
}

interface DialogueBlockUnit {
  kind: 'dialogue_block';
  character: FountainToken;
  items: FountainToken[];
  dual?: 'left' | 'right';
}

interface DualDialogueUnit {
  kind: 'dual_dialogue';
  left: DialogueBlockUnit;
  right: DialogueBlockUnit;
  line: number;
}

interface SingleTokenUnit {
  kind: 'single';
  token: FountainToken;
  autoSceneNumber?: number;
}

type FlowUnit = SingleTokenUnit | DialogueBlockUnit | DualDialogueUnit;

function buildFlowUnits(tokens: FountainToken[], includeNonPrinting: boolean): FlowUnit[] {
  const units: FlowUnit[] = [];
  let autoSceneCounter = 0;
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];

    if (tok.type === 'title_meta' || tok.type === 'blank') {
      i++;
      continue;
    }

    if (
      !includeNonPrinting &&
      (tok.type === 'section' ||
        tok.type === 'synopsis' ||
        tok.type === 'note' ||
        tok.type === 'boneyard')
    ) {
      i++;
      continue;
    }

    if (tok.type === 'scene_heading') {
      autoSceneCounter++;
      units.push({ kind: 'single', token: tok, autoSceneNumber: autoSceneCounter });
      i++;
      continue;
    }

    if (tok.type === 'character') {
      const charTok = tok;
      const items: FountainToken[] = [];
      i++;
      while (
        i < tokens.length &&
        (tokens[i].type === 'dialogue' ||
          tokens[i].type === 'parenthetical' ||
          tokens[i].type === 'lyric')
      ) {
        items.push(tokens[i]);
        i++;
      }

      const block: DialogueBlockUnit = {
        kind: 'dialogue_block',
        character: charTok,
        items,
        dual: charTok.dual,
      };

      // Pair dual: 'left' + dual: 'right' into a single side-by-side DualDialogueUnit
      if (charTok.dual === 'right' && units.length > 0) {
        const prev = units[units.length - 1];
        if (prev.kind === 'dialogue_block' && prev.dual === 'left') {
          units[units.length - 1] = {
            kind: 'dual_dialogue',
            left: prev,
            right: block,
            line: prev.character.line,
          };
          continue;
        }
      }

      units.push(block);
      continue;
    }

    units.push({ kind: 'single', token: tok });
    i++;
  }

  return units;
}

function estimateSingleTokenLines(tok: FountainToken): number {
  switch (tok.type) {
    case 'scene_heading':
      return wrapCourierLines(tok.text, FOUNTAIN_SCENE_CPL).length;
    case 'action':
      return wrapCourierLines(tok.text, FOUNTAIN_ACTION_CPL).length;
    case 'centered':
      return wrapCourierLines(tok.text, FOUNTAIN_CENTERED_CPL).length;
    case 'transition':
      return 1;
    case 'lyric':
      return wrapCourierLines(tok.text, FOUNTAIN_DIALOGUE_CPL).length;
    case 'section':
    case 'synopsis':
    case 'note':
    case 'boneyard':
      return Math.max(1, wrapCourierLines(tok.text, FOUNTAIN_ACTION_CPL).length);
    default:
      return 0;
  }
}

function buildDualSideElements(block: DialogueBlockUnit): {
  elements: PaginatedElement[];
  totalLines: number;
} {
  const elements: PaginatedElement[] = [];
  let totalLines = 1;
  elements.push({
    type: 'character',
    text: block.character.text,
    rawText: block.character.rawText,
    line: block.character.line,
    character: block.character.character,
    lineCount: 1,
  });

  for (const item of block.items) {
    const cpl =
      item.type === 'parenthetical'
        ? Math.min(FOUNTAIN_PARENTHETICAL_CPL, FOUNTAIN_DUAL_DIALOGUE_CPL)
        : FOUNTAIN_DUAL_DIALOGUE_CPL;
    const lines = item.text === '' ? 1 : wrapCourierLines(item.text, cpl).length;
    totalLines += lines;
    elements.push({
      type: item.type,
      text: item.text,
      rawText: item.rawText,
      line: item.line,
      character: block.character.character,
      lineCount: lines,
    });
  }

  return { elements, totalLines };
}

function formatContdCue(charTok: FountainToken): string {
  const base = charTok.text.trim();
  if (/\(CONT['’]D\)/i.test(base)) return base;
  return `${base} (CONT'D)`;
}

/**
 * True 12pt Courier Prime Paginator.
 * - 55 lines/page, 60 chars/line action, 35 chars/line dialogue, 25 chars/line parenthetical
 * - Automatic (MORE) at bottom & CHARACTER (CONT'D) at top of split dialogue blocks (render-time only)
 * - Scene heading orphan protection (keeps scene heading with its first following element)
 * - Dual dialogue grouped side-by-side
 */
export function paginateFountain(
  parsed: ParsedFountain,
  options?: { includeNonPrinting?: boolean }
): PaginatedFountain {
  const includeNonPrinting = options?.includeNonPrinting ?? false;
  const units = buildFlowUnits(parsed.tokens, includeNonPrinting);

  const pages: FountainPage[] = [];
  let currentElements: PaginatedElement[] = [];
  let currentLineCount = 0;

  const flushPage = () => {
    if (currentElements.length > 0) {
      pages.push({
        pageNumber: pages.length + 1,
        elements: currentElements,
        lineCount: currentLineCount,
      });
      currentElements = [];
      currentLineCount = 0;
    }
  };

  const getLeadingBlankLines = (type: FountainTokenType | 'dual_dialogue'): number => {
    if (currentLineCount === 0) return 0;
    if (type === 'scene_heading') return 2;
    return 1;
  };

  for (let u = 0; u < units.length; u++) {
    const unit = units[u];

    if (unit.kind === 'single') {
      const tok = unit.token;

      if (tok.type === 'page_break') {
        flushPage();
        continue;
      }

      const elLines = estimateSingleTokenLines(tok);
      const leading = getLeadingBlankLines(tok.type);

      // Scene heading orphan protection: keep heading with at least the first line of the next element
      if (tok.type === 'scene_heading') {
        let minFollowerLines = 0;
        const nextUnit = units[u + 1];
        if (nextUnit) {
          if (nextUnit.kind === 'single' && nextUnit.token.type !== 'page_break') {
            minFollowerLines = 1 + Math.min(2, estimateSingleTokenLines(nextUnit.token));
          } else if (nextUnit.kind === 'dialogue_block') {
            // Blank + character + first dialogue line
            minFollowerLines = 1 + 2;
          } else if (nextUnit.kind === 'dual_dialogue') {
            minFollowerLines = 1 + 2;
          }
        }

        if (
          currentLineCount > 0 &&
          currentLineCount + leading + elLines + minFollowerLines > FOUNTAIN_LINES_PER_PAGE
        ) {
          flushPage();
        }
      } else if (
        currentLineCount > 0 &&
        currentLineCount + leading + elLines > FOUNTAIN_LINES_PER_PAGE
      ) {
        flushPage();
      }

      const finalLeading = getLeadingBlankLines(tok.type);
      currentElements.push({
        type: tok.type,
        text: tok.text,
        rawText: tok.rawText,
        line: tok.line,
        sceneNumber: tok.sceneNumber,
        autoSceneNumber: unit.autoSceneNumber,
        color: tok.color,
        depth: tok.depth,
        lineCount: elLines,
      });
      currentLineCount += finalLeading + elLines;
      continue;
    }

    if (unit.kind === 'dual_dialogue') {
      const leftSide = buildDualSideElements(unit.left);
      const rightSide = buildDualSideElements(unit.right);
      const dualLines = Math.max(leftSide.totalLines, rightSide.totalLines);
      const leading = getLeadingBlankLines('dual_dialogue');

      if (
        currentLineCount > 0 &&
        currentLineCount + leading + dualLines > FOUNTAIN_LINES_PER_PAGE
      ) {
        flushPage();
      }

      const finalLeading = getLeadingBlankLines('dual_dialogue');
      currentElements.push({
        type: 'dual_dialogue',
        text: '',
        line: unit.line,
        left: leftSide.elements,
        right: rightSide.elements,
        lineCount: dualLines,
      });
      currentLineCount += finalLeading + dualLines;
      continue;
    }

    // Dialogue block: handle full fit, orphan protection, and (MORE) / (CONT'D) splitting
    const charTok = unit.character;
    interface WrappedSubItem {
      type: FountainTokenType;
      line: number;
      rawText?: string;
      wrappedLines: string[];
    }
    const subItems: WrappedSubItem[] = unit.items.map((item) => {
      const cpl =
        item.type === 'parenthetical' ? FOUNTAIN_PARENTHETICAL_CPL : FOUNTAIN_DIALOGUE_CPL;
      return {
        type: item.type,
        line: item.line,
        rawText: item.rawText,
        wrappedLines: item.text === '' ? [''] : wrapCourierLines(item.text, cpl),
      };
    });

    const totalDialogueLines =
      1 + subItems.reduce((sum, item) => sum + item.wrappedLines.length, 0);
    const leading = getLeadingBlankLines('character');

    // Case A: Entire dialogue block fits cleanly on the current page
    if (currentLineCount + leading + totalDialogueLines <= FOUNTAIN_LINES_PER_PAGE) {
      currentElements.push({
        type: 'character',
        text: charTok.text,
        rawText: charTok.rawText,
        line: charTok.line,
        character: charTok.character,
        lineCount: 1,
      });
      for (const item of unit.items) {
        const cpl =
          item.type === 'parenthetical' ? FOUNTAIN_PARENTHETICAL_CPL : FOUNTAIN_DIALOGUE_CPL;
        const lines = item.text === '' ? 1 : wrapCourierLines(item.text, cpl).length;
        currentElements.push({
          type: item.type,
          text: item.text,
          rawText: item.rawText,
          line: item.line,
          character: charTok.character,
          lineCount: lines,
        });
      }
      currentLineCount += leading + totalDialogueLines;
      continue;
    }

    // Case B: Check whether we should push the entire block to the next page or split with (MORE)/(CONT'D)
    // Flatten into atomic wrapped lines so we can split cleanly across page breaks
    interface AtomicDialogueLine {
      type: FountainTokenType;
      text: string;
      rawText?: string;
      line: number;
      itemIndex: number;
    }
    const atomicLines: AtomicDialogueLine[] = [];
    subItems.forEach((si, idx) => {
      si.wrappedLines.forEach((wl, wIdx) => {
        atomicLines.push({
          type: si.type,
          text: wl,
          rawText: wIdx === 0 && si.wrappedLines.length === 1 ? si.rawText : undefined,
          line: si.line,
          itemIndex: idx,
        });
      });
    });

    // Helper: minimum lines needed to start a split dialogue on current page:
    // leading + 1 (char) + at least 1 dialogue line (skipping leading parentheticals) + 1 ((MORE))
    const firstDialogueIdx = atomicLines.findIndex((a) => a.type !== 'parenthetical');
    const minPrefixLines = firstDialogueIdx === -1 ? atomicLines.length : firstDialogueIdx + 1;
    const availableForBody = FOUNTAIN_LINES_PER_PAGE - currentLineCount - leading - 1; // minus char line

    if (
      currentLineCount > 0 &&
      (availableForBody < minPrefixLines + 1 || atomicLines.length <= minPrefixLines)
    ) {
      // Not enough room to place meaningful dialogue + (MORE): push whole block to next page
      flushPage();
    }

    // Now emit the dialogue block, splitting across as many pages as needed with (MORE)/(CONT'D)
    let cursor = 0;
    let isContinuation = false;

    while (cursor < atomicLines.length || (!isContinuation && atomicLines.length === 0)) {
      const lead = getLeadingBlankLines('character');
      const remainingAfterChar = FOUNTAIN_LINES_PER_PAGE - currentLineCount - lead - 1;
      const linesLeft = atomicLines.length - cursor;

      // Emit Character cue (original on first chunk, synthetic CONT'D on continuation)
      currentElements.push({
        type: 'character',
        text: isContinuation ? formatContdCue(charTok) : charTok.text,
        rawText: isContinuation ? undefined : charTok.rawText,
        line: charTok.line,
        character: charTok.character,
        synthetic: isContinuation || undefined,
        lineCount: 1,
      });
      currentLineCount += lead + 1;

      if (linesLeft === 0) {
        break;
      }

      if (linesLeft <= remainingAfterChar) {
        // Everything left fits on this page
        appendCoalescedDialogueSlice(
          currentElements,
          atomicLines.slice(cursor),
          charTok.character
        );
        currentLineCount += linesLeft;
        cursor = atomicLines.length;
      } else {
        // Reserve 1 line for (MORE)
        let take = Math.max(1, remainingAfterChar - 1);
        // Never leave a trailing parenthetical right before (MORE)
        while (take > 1 && atomicLines[cursor + take - 1].type === 'parenthetical') {
          take--;
        }
        // Ensure we don't accidentally take everything
        if (take >= linesLeft) {
          take = Math.max(1, linesLeft - 1);
        }

        appendCoalescedDialogueSlice(
          currentElements,
          atomicLines.slice(cursor, cursor + take),
          charTok.character
        );
        currentLineCount += take;
        cursor += take;

        // Synthetic (MORE) at bottom of page
        currentElements.push({
          type: 'more',
          text: '(MORE)',
          line: atomicLines[cursor - 1]?.line ?? charTok.line,
          character: charTok.character,
          synthetic: true,
          lineCount: 1,
        });
        currentLineCount += 1;

        flushPage();
        isContinuation = true;
      }
    }
  }

  flushPage();

  const hasTitlePage = Object.keys(parsed.titlePage).length > 0;
  return {
    hasTitlePage,
    titlePage: parsed.titlePage,
    titlePageLines: parsed.titlePageLines,
    pages,
    totalPages: pages.length,
  };
}

function appendCoalescedDialogueSlice(
  target: PaginatedElement[],
  slice: { type: FountainTokenType; text: string; rawText?: string; line: number; itemIndex: number }[],
  character?: string
): void {
  let i = 0;
  while (i < slice.length) {
    const start = slice[i];
    const parts: string[] = [start.text];
    let count = 1;
    let j = i + 1;
    while (j < slice.length && slice[j].itemIndex === start.itemIndex && slice[j].type === start.type) {
      parts.push(slice[j].text);
      count++;
      j++;
    }
    target.push({
      type: start.type,
      text: parts.join(' '),
      rawText: count === 1 ? start.rawText : undefined,
      line: start.line,
      character,
      lineCount: count,
    });
    i = j;
  }
}

function renderTitlePageHtml(
  titlePage: Record<string, string>,
  titlePageLines: Record<string, string[]>
): string {
  if (!titlePage.title && Object.keys(titlePage).length === 0) return '';

  const formatField = (key: string): string => {
    const lines = titlePageLines[key];
    if (lines && lines.length > 0) {
      return lines.map((l) => formatFountainInline(l)).join('<br />');
    }
    return titlePage[key] ? formatFountainInline(titlePage[key]).replace(/\n/g, '<br />') : '';
  };

  const parts: string[] = ['<div class="fountain-title-page">'];
  if (titlePage.title) {
    parts.push(`<div class="fountain-title">${formatField('title')}</div>`);
  }
  if (titlePage.credit) {
    parts.push(`<div class="fountain-credit">${formatField('credit')}</div>`);
  }
  const authorKey = titlePage.author ? 'author' : titlePage.authors ? 'authors' : '';
  if (authorKey) {
    parts.push(`<div class="fountain-author">${formatField(authorKey)}</div>`);
  }
  if (titlePage.source) {
    parts.push(`<div class="fountain-source">${formatField('source')}</div>`);
  }

  const footerItems: string[] = [];
  if (titlePage['draft date']) footerItems.push(formatField('draft date'));
  else if (titlePage.date) footerItems.push(formatField('date'));
  if (titlePage.contact) footerItems.push(formatField('contact'));
  if (titlePage.copyright) footerItems.push(formatField('copyright'));
  if (titlePage.notes) footerItems.push(formatField('notes'));

  if (footerItems.length > 0) {
    parts.push(`<div class="fountain-meta-footer">${footerItems.join('<br />')}</div>`);
  }
  parts.push('</div>');
  return parts.join('\n');
}

function renderPaginatedElementHtml(
  el: PaginatedElement,
  opts: {
    includeNonPrinting: boolean;
    highlightCharNorm: string | null;
    autoSceneNumbers: boolean;
  }
): string {
  const { includeNonPrinting, highlightCharNorm, autoSceneNumbers } = opts;
  const displaySource = includeNonPrinting && el.rawText ? el.rawText : el.text;

  const isHighlighted =
    highlightCharNorm !== null &&
    el.character !== undefined &&
    el.character.toUpperCase() === highlightCharNorm;
  const isDimmed =
    highlightCharNorm !== null &&
    el.character !== undefined &&
    el.character.toUpperCase() !== highlightCharNorm;

  const hlClass = isHighlighted ? ' ft-char-highlight' : isDimmed ? ' ft-char-dim' : '';
  const lineAttr = ` data-line="${el.line}"`;

  switch (el.type) {
    case 'scene_heading': {
      const explicitNum = el.sceneNumber;
      const numLabel = explicitNum ?? (autoSceneNumbers && el.autoSceneNumber ? String(el.autoSceneNumber) : '');
      const leftNum = numLabel
        ? `<span class="fountain-scene-num fountain-scene-num-left">${escapeHtml(numLabel)}</span>`
        : '';
      const rightNum = explicitNum
        ? `<span class="fountain-scene-num fountain-scene-num-right">${escapeHtml(explicitNum)}</span>`
        : '';
      return `<div class="fountain-scene"${lineAttr}>${leftNum}<span class="fountain-scene-text">${formatFountainInline(
        displaySource,
        includeNonPrinting
      )}</span>${rightNum}</div>`;
    }
    case 'action':
      return `<div class="fountain-action"${lineAttr}>${formatFountainInline(
        displaySource,
        includeNonPrinting
      )}</div>`;
    case 'character':
      return `<div class="fountain-character${hlClass}"${lineAttr}>${formatFountainInline(
        displaySource,
        includeNonPrinting
      )}</div>`;
    case 'parenthetical':
      return `<div class="fountain-parenthetical${hlClass}"${lineAttr}>${formatFountainInline(
        displaySource,
        includeNonPrinting
      )}</div>`;
    case 'dialogue': {
      const body =
        displaySource === ''
          ? '&nbsp;'
          : formatFountainInline(displaySource, includeNonPrinting);
      return `<div class="fountain-dialogue${hlClass}"${lineAttr}>${body}</div>`;
    }
    case 'more':
      return `<div class="fountain-more${hlClass}"${lineAttr}>${escapeHtml(el.text)}</div>`;
    case 'lyric':
      return `<div class="fountain-lyric${hlClass}"${lineAttr}>${formatFountainInline(
        displaySource,
        includeNonPrinting
      )}</div>`;
    case 'transition': {
      const cls = el.text.toUpperCase() === 'FADE IN:' ? 'fountain-action' : 'fountain-transition';
      return `<div class="${cls}"${lineAttr}>${formatFountainInline(
        displaySource,
        includeNonPrinting
      )}</div>`;
    }
    case 'centered':
      return `<div class="fountain-centered"${lineAttr}>${formatFountainInline(
        displaySource,
        includeNonPrinting
      )}</div>`;
    case 'page_break':
      return `<div class="fountain-page-break"${lineAttr}></div>`;
    case 'dual_dialogue': {
      const leftHtml = (el.left || [])
        .map((child) => renderPaginatedElementHtml(child, opts))
        .join('\n');
      const rightHtml = (el.right || [])
        .map((child) => renderPaginatedElementHtml(child, opts))
        .join('\n');
      return `<div class="fountain-dual-dialogue"${lineAttr}><div class="fountain-dual-col fountain-dual-left">${leftHtml}</div><div class="fountain-dual-col fountain-dual-right">${rightHtml}</div></div>`;
    }
    case 'section':
      if (!includeNonPrinting) return '';
      return `<div class="fountain-section fountain-section-d${el.depth || 1}"${lineAttr}>${formatFountainInline(
        el.text
      )}</div>`;
    case 'synopsis':
      if (!includeNonPrinting) return '';
      return `<div class="fountain-synopsis"${lineAttr}>${formatFountainInline(el.text)}</div>`;
    case 'note': {
      if (!includeNonPrinting) return '';
      const colorClass = el.color && !el.color.startsWith('#') ? ` ft-note-${el.color}` : '';
      const colorStyle =
        el.color && el.color.startsWith('#')
          ? ` style="--ft-note-accent:${escapeHtml(el.color)}"`
          : '';
      return `<div class="fountain-note${colorClass}"${colorStyle}${lineAttr}>${formatFountainInline(
        el.text
      )}</div>`;
    }
    case 'boneyard':
      if (!includeNonPrinting) return '';
      return `<div class="fountain-boneyard"${lineAttr}>${escapeHtml(el.text).replace(/\n/g, '<br />')}</div>`;
    default:
      return '';
  }
}

export function renderFountainHtml(
  parsed: ParsedFountain,
  options: RenderFountainOptions = {}
): string {
  const includeNonPrinting = options.includeNonPrinting ?? false;
  const paginate = options.paginate ?? false;
  const watermark = options.watermark?.trim() || '';
  const highlightCharNorm = options.highlightCharacter?.trim()
    ? options.highlightCharacter.trim().toUpperCase()
    : null;
  const autoSceneNumbers = options.autoSceneNumbers ?? true;

  const renderOpts = { includeNonPrinting, highlightCharNorm, autoSceneNumbers };
  const parts: string[] = [];

  if (paginate) {
    const paginated = paginateFountain(parsed, { includeNonPrinting });
    const watermarkHtml = watermark
      ? `<div class="ft-watermark" aria-hidden="true">${escapeHtml(watermark)}</div>`
      : '';

    parts.push('<div class="ft-pages">');
    if (paginated.hasTitlePage) {
      parts.push('<div class="ft-page ft-title-sheet" data-page="0">');
      if (watermarkHtml) parts.push(watermarkHtml);
      parts.push(renderTitlePageHtml(paginated.titlePage, paginated.titlePageLines));
      parts.push('</div>');
    }

    for (const page of paginated.pages) {
      parts.push(`<div class="ft-page" data-page="${page.pageNumber}">`);
      if (watermarkHtml) parts.push(watermarkHtml);
      if (page.pageNumber > 1) {
        parts.push(`<div class="ft-page-number">${page.pageNumber}.</div>`);
      }
      parts.push('<div class="ft-page-content">');
      for (const el of page.elements) {
        const html = renderPaginatedElementHtml(el, renderOpts);
        if (html) parts.push(html);
      }
      parts.push('</div>');
      parts.push('</div>');
    }
    parts.push('</div>');
    return parts.join('\n');
  }

  // Continuous (non-paginated) screenplay render — still strictly Fountain 1.1 compliant
  if (Object.keys(parsed.titlePage).length > 0) {
    parts.push(renderTitlePageHtml(parsed.titlePage, parsed.titlePageLines));
  }

  parts.push('<div class="fountain-body">');
  if (watermark) {
    parts.push(`<div class="ft-watermark" aria-hidden="true">${escapeHtml(watermark)}</div>`);
  }

  const units = buildFlowUnits(parsed.tokens, includeNonPrinting);
  for (const unit of units) {
    if (unit.kind === 'single') {
      const tok = unit.token;
      const html = renderPaginatedElementHtml(
        {
          type: tok.type,
          text: tok.text,
          rawText: tok.rawText,
          line: tok.line,
          sceneNumber: tok.sceneNumber,
          autoSceneNumber: unit.autoSceneNumber,
          color: tok.color,
          depth: tok.depth,
          lineCount: 1,
        },
        renderOpts
      );
      if (html) parts.push(html);
    } else if (unit.kind === 'dialogue_block') {
      const charHtml = renderPaginatedElementHtml(
        {
          type: 'character',
          text: unit.character.text,
          rawText: unit.character.rawText,
          line: unit.character.line,
          character: unit.character.character,
          lineCount: 1,
        },
        renderOpts
      );
      if (charHtml) parts.push(charHtml);
      for (const item of unit.items) {
        const itemHtml = renderPaginatedElementHtml(
          {
            type: item.type,
            text: item.text,
            rawText: item.rawText,
            line: item.line,
            character: unit.character.character,
            lineCount: 1,
          },
          renderOpts
        );
        if (itemHtml) parts.push(itemHtml);
      }
    } else if (unit.kind === 'dual_dialogue') {
      const leftSide = buildDualSideElements(unit.left);
      const rightSide = buildDualSideElements(unit.right);
      const dualHtml = renderPaginatedElementHtml(
        {
          type: 'dual_dialogue',
          text: '',
          line: unit.line,
          left: leftSide.elements,
          right: rightSide.elements,
          lineCount: Math.max(leftSide.totalLines, rightSide.totalLines),
        },
        renderOpts
      );
      if (dualHtml) parts.push(dualHtml);
    }
  }

  parts.push('</div>');
  return parts.join('\n');
}

function rankByFrequency(counts: Map<string, number>, defaults: string[] = []): string[] {
  const ranked = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k]) => k);

  const seen = new Set(ranked.map((s) => s.toUpperCase()));
  for (const def of defaults) {
    if (!seen.has(def.toUpperCase())) {
      ranked.push(def);
      seen.add(def.toUpperCase());
    }
  }
  return ranked;
}

/**
 * Extract deduplicated, frequency-sorted SmartType dictionaries for live CodeMirror autocomplete.
 */
export function extractFountainSmartType(content: string): FountainSmartType {
  const parsed = parseFountain(content);
  const charCounts = new Map<string, number>();
  const locCounts = new Map<string, number>();
  const introCounts = new Map<string, number>();
  const todCounts = new Map<string, number>();
  const transCounts = new Map<string, number>();
  const extCounts = new Map<string, number>();

  const introExtractRe = /^(INT\.\/EXT\.?|INT\/EXT\.?|EXT\.\/INT\.?|I\/E\.?|INT\.|EXT\.|EST\.|INT|EXT|EST)\s+/i;

  for (const tok of parsed.tokens) {
    if (tok.type === 'character') {
      const name = tok.character || parseCharacterCue(tok.text).baseName.toUpperCase();
      if (name) {
        charCounts.set(name, (charCounts.get(name) || 0) + 1);
      }
      if (tok.extension) {
        const ext = tok.extension.toUpperCase();
        extCounts.set(ext, (extCounts.get(ext) || 0) + 1);
      }
    } else if (tok.type === 'scene_heading') {
      let rest = tok.text.trim();
      const introMatch = rest.match(introExtractRe);
      if (introMatch) {
        let intro = introMatch[1].toUpperCase();
        if (!intro.endsWith('.')) intro += '.';
        introCounts.set(intro, (introCounts.get(intro) || 0) + 1);
        rest = rest.slice(introMatch[0].length).trim();
      }

      // Split trailing " - TIME OF DAY"
      const dashIdx = rest.lastIndexOf(' - ');
      let location = rest;
      if (dashIdx !== -1) {
        location = rest.slice(0, dashIdx).trim();
        const tod = rest.slice(dashIdx + 3).trim().toUpperCase();
        if (tod) {
          todCounts.set(tod, (todCounts.get(tod) || 0) + 1);
        }
      }
      if (location) {
        locCounts.set(location.toUpperCase(), (locCounts.get(location.toUpperCase()) || 0) + 1);
      }
    } else if (tok.type === 'transition') {
      const t = tok.text.trim().toUpperCase();
      if (t) {
        transCounts.set(t, (transCounts.get(t) || 0) + 1);
      }
    }
  }

  return {
    characters: rankByFrequency(charCounts),
    locations: rankByFrequency(locCounts),
    sceneIntros: rankByFrequency(introCounts, DEFAULT_SCENE_INTROS),
    timesOfDay: rankByFrequency(todCounts, DEFAULT_TIMES_OF_DAY),
    transitions: rankByFrequency(transCounts, DEFAULT_TRANSITIONS),
    extensions: rankByFrequency(extCounts, DEFAULT_EXTENSIONS),
  };
}

/**
 * Script Analytics: per-character stats, dialogue-to-action ratio, scene length distribution,
 * and optional gender breakdown (compatible with DocMeta.characterGenders).
 */
export function analyzeFountainScript(
  parsed: ParsedFountain,
  genderMap?: Record<string, CharacterGender>
): FountainAnalytics {
  const charMap = new Map<
    string,
    { dialogueBlocks: number; lineCount: number; wordCount: number; sceneSet: Set<number> }
  >();

  const sceneEntries: {
    index: number;
    sceneNumber: string;
    heading: string;
    line: number;
    endLine: number;
    actionLines: number;
    dialogueLines: number;
    otherLines: number;
    charSet: Set<string>;
  }[] = [];

  let currentSceneIdx = 0;
  let currentChar: string | null = null;
  let totalDialogueWords = 0;
  let totalActionWords = 0;
  let totalDialogueLines = 0;
  let totalActionLines = 0;

  const ensureChar = (name: string) => {
    let entry = charMap.get(name);
    if (!entry) {
      entry = { dialogueBlocks: 0, lineCount: 0, wordCount: 0, sceneSet: new Set<number>() };
      charMap.set(name, entry);
    }
    return entry;
  };

  for (const tok of parsed.tokens) {
    if (
      tok.type === 'title_meta' ||
      tok.type === 'blank' ||
      tok.type === 'section' ||
      tok.type === 'synopsis' ||
      tok.type === 'note' ||
      tok.type === 'boneyard' ||
      tok.type === 'page_break'
    ) {
      if (tok.type === 'blank' || tok.type === 'page_break') {
        currentChar = null;
      }
      continue;
    }

    if (tok.type === 'scene_heading') {
      currentChar = null;
      currentSceneIdx++;
      sceneEntries.push({
        index: currentSceneIdx,
        sceneNumber: tok.sceneNumber || String(currentSceneIdx),
        heading: tok.text,
        line: tok.line,
        endLine: tok.line,
        actionLines: 0,
        dialogueLines: 0,
        otherLines: 2 + wrapCourierLines(tok.text, FOUNTAIN_SCENE_CPL).length,
        charSet: new Set<string>(),
      });
      continue;
    }

    const activeScene = sceneEntries.length > 0 ? sceneEntries[sceneEntries.length - 1] : null;
    if (activeScene) {
      activeScene.endLine = Math.max(activeScene.endLine, tok.endLine ?? tok.line);
    }

    if (tok.type === 'character') {
      const name = (tok.character || parseCharacterCue(tok.text).baseName).toUpperCase();
      currentChar = name || null;
      if (currentChar) {
        const entry = ensureChar(currentChar);
        entry.dialogueBlocks++;
        if (currentSceneIdx > 0) {
          entry.sceneSet.add(currentSceneIdx);
        }
        if (activeScene) {
          activeScene.charSet.add(currentChar);
          activeScene.dialogueLines += 2; // blank + character cue
        }
      }
      continue;
    }

    if (tok.type === 'parenthetical') {
      const lines = wrapCourierLines(tok.text, FOUNTAIN_PARENTHETICAL_CPL).length;
      if (activeScene) activeScene.dialogueLines += lines;
      continue;
    }

    if (tok.type === 'dialogue' || tok.type === 'lyric') {
      const words = countTextWords(tok.text);
      const lines = tok.text === '' ? 1 : wrapCourierLines(tok.text, FOUNTAIN_DIALOGUE_CPL).length;
      totalDialogueWords += words;
      totalDialogueLines += lines;
      if (activeScene) activeScene.dialogueLines += lines;

      const speaker = currentChar || tok.character;
      if (speaker) {
        const entry = ensureChar(speaker);
        entry.lineCount += lines;
        entry.wordCount += words;
        if (currentSceneIdx > 0) entry.sceneSet.add(currentSceneIdx);
        if (activeScene) activeScene.charSet.add(speaker);
      }
      continue;
    }

    if (tok.type === 'action' || tok.type === 'centered' || tok.type === 'transition') {
      currentChar = null;
      const words = countTextWords(tok.text);
      const cpl = tok.type === 'centered' ? FOUNTAIN_CENTERED_CPL : FOUNTAIN_ACTION_CPL;
      const lines = wrapCourierLines(tok.text, cpl).length;
      totalActionWords += words;
      totalActionLines += lines;
      if (activeScene) activeScene.actionLines += lines + 1;
    }
  }

  const resolveGender = (name: string): CharacterGender => {
    if (!genderMap) return 'U';
    if (genderMap[name]) return genderMap[name];
    const upper = name.toUpperCase();
    for (const [k, v] of Object.entries(genderMap)) {
      if (k.toUpperCase() === upper) return v;
    }
    return 'U';
  };

  const characters: FountainCharacterStats[] = Array.from(charMap.entries())
    .map(([name, info]) => ({
      name,
      dialogueBlocks: info.dialogueBlocks,
      lineCount: info.lineCount,
      wordCount: info.wordCount,
      wordSharePct:
        totalDialogueWords > 0
          ? Math.round((info.wordCount / totalDialogueWords) * 1000) / 10
          : 0,
      sceneCount: info.sceneSet.size,
      scenes: Array.from(info.sceneSet).sort((a, b) => a - b),
      gender: resolveGender(name),
    }))
    .sort((a, b) => b.wordCount - a.wordCount || b.dialogueBlocks - a.dialogueBlocks || a.name.localeCompare(b.name));

  const genderBreakdown: FountainGenderStats = {
    F: { characters: 0, dialogueBlocks: 0, words: 0, wordSharePct: 0 },
    M: { characters: 0, dialogueBlocks: 0, words: 0, wordSharePct: 0 },
    NB: { characters: 0, dialogueBlocks: 0, words: 0, wordSharePct: 0 },
    U: { characters: 0, dialogueBlocks: 0, words: 0, wordSharePct: 0 },
  };

  for (const ch of characters) {
    const bucket = genderBreakdown[ch.gender];
    bucket.characters++;
    bucket.dialogueBlocks += ch.dialogueBlocks;
    bucket.words += ch.wordCount;
  }
  for (const g of ['F', 'M', 'NB', 'U'] as CharacterGender[]) {
    const bucket = genderBreakdown[g];
    bucket.wordSharePct =
      totalDialogueWords > 0 ? Math.round((bucket.words / totalDialogueWords) * 1000) / 10 : 0;
  }

  const totalSceneLines = sceneEntries.reduce(
    (sum, s) => sum + s.actionLines + s.dialogueLines + s.otherLines,
    0
  );

  const scenes: FountainSceneStats[] = sceneEntries.map((s) => {
    const estLines = s.actionLines + s.dialogueLines + s.otherLines;
    return {
      index: s.index,
      sceneNumber: s.sceneNumber,
      heading: s.heading,
      line: s.line,
      endLine: s.endLine,
      estimatedLines: estLines,
      estimatedPages: Math.round((estLines / FOUNTAIN_LINES_PER_PAGE) * 100) / 100,
      proportionPct:
        totalSceneLines > 0 ? Math.round((estLines / totalSceneLines) * 1000) / 10 : 0,
      actionLines: s.actionLines,
      dialogueLines: s.dialogueLines,
      characters: Array.from(s.charSet),
    };
  });

  const totalWords = totalDialogueWords + totalActionWords;
  const dialoguePct = totalWords > 0 ? Math.round((totalDialogueWords / totalWords) * 1000) / 10 : 0;
  const actionPct = totalWords > 0 ? Math.round((totalActionWords / totalWords) * 1000) / 10 : 0;
  const dialogueToActionRatio =
    totalActionWords > 0
      ? Math.round((totalDialogueWords / totalActionWords) * 100) / 100
      : totalDialogueWords > 0
        ? totalDialogueWords
        : 0;

  return {
    totalWords,
    dialogueWords: totalDialogueWords,
    actionWords: totalActionWords,
    dialogueLines: totalDialogueLines,
    actionLines: totalActionLines,
    dialogueToActionRatio,
    dialoguePct,
    actionPct,
    sceneCount: scenes.length,
    pageCount: parsed.pageCount,
    estimatedPages: parsed.estimatedPages,
    characters,
    scenes,
    genderBreakdown,
  };
}

function toTitleCase(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

/**
 * Globally rename a character across character cues (preserving @, extensions like (O.S.), and dual ^)
 * and optionally across action/dialogue prose mentions with case-style preservation.
 */
export function globalRenameCharacter(
  content: string,
  oldName: string,
  newName: string,
  includeActionMentions = false
): { content: string; replacements: number } {
  const cleanOld = oldName.trim();
  const cleanNew = newName.trim();
  if (!cleanOld || !cleanNew || cleanOld.toUpperCase() === cleanNew.toUpperCase()) {
    return { content, replacements: 0 };
  }

  const parsed = parseFountain(content);
  const lines = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const oldUpper = cleanOld.toUpperCase();
  const newUpper = cleanNew.toUpperCase();

  let replacements = 0;

  // Map 1-indexed line -> token for quick lookup
  const tokenByLine = new Map<number, FountainToken>();
  for (const tok of parsed.tokens) {
    if (tok.type === 'boneyard' && tok.endLine && tok.endLine > tok.line) {
      for (let l = tok.line; l <= tok.endLine; l++) {
        tokenByLine.set(l, tok);
      }
    } else {
      tokenByLine.set(tok.line, tok);
    }
  }

  const mentionRe = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(cleanOld)}(?![A-Za-z0-9_])`, 'gi');

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const tok = tokenByLine.get(lineNum);
    if (!tok || tok.type === 'title_meta' || tok.type === 'boneyard' || tok.type === 'blank') {
      continue;
    }

    if (tok.type === 'character') {
      const cueName = (tok.character || parseCharacterCue(tok.text).baseName).toUpperCase();
      if (cueName === oldUpper) {
        // Preserve leading whitespace, optional @, optional (EXTENSION), optional ^, and inline [[notes]]
        const rawLine = lines[idx];
        const cuePattern = new RegExp(
          `^(\\s*@?\\s*)${escapeRegExp(cleanOld)}(\\s*(?:\\([^)]*\\))?\\s*\\^?(?:\\s*\\[\\[[\\s\\S]*?\\]\\])?\\s*)$`,
          'i'
        );
        if (cuePattern.test(rawLine)) {
          lines[idx] = rawLine.replace(cuePattern, `$1${newUpper}$2`);
          replacements++;
        } else {
          // Fallback: replace first occurrence on the character cue line
          lines[idx] = rawLine.replace(new RegExp(escapeRegExp(cleanOld), 'i'), newUpper);
          replacements++;
        }
      }
      continue;
    }

    if (
      includeActionMentions &&
      (tok.type === 'action' ||
        tok.type === 'dialogue' ||
        tok.type === 'parenthetical' ||
        tok.type === 'lyric' ||
        tok.type === 'centered' ||
        tok.type === 'synopsis')
    ) {
      lines[idx] = lines[idx].replace(mentionRe, (matched) => {
        replacements++;
        if (matched === matched.toUpperCase()) return newUpper;
        if (matched[0] === matched[0].toUpperCase() && matched.slice(1) === matched.slice(1).toLowerCase()) {
          return toTitleCase(cleanNew);
        }
        return cleanNew;
      });
    }
  }

  return { content: lines.join('\n'), replacements };
}

interface OutlineBlockSpan {
  startIdx: number; // 0-indexed inclusive
  endIdx: number;   // 0-indexed exclusive
}

function getFountainOutlineSpan(lines: string[], startLine1: number): OutlineBlockSpan | null {
  const startIdx = startLine1 - 1;
  if (startIdx < 0 || startIdx >= lines.length) return null;

  const trimmedStart = lines[startIdx].trim();
  const isSection = trimmedStart.startsWith('#');
  const sectionDepth = isSection ? (trimmedStart.match(/^#+/) || ['#'])[0].length : 0;

  let endIdx = lines.length;
  let inBoneyard = false;

  for (let i = startIdx + 1; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (inBoneyard) {
      if (raw.includes('*/')) inBoneyard = false;
      continue;
    }
    if (trimmed.startsWith('/*') && !trimmed.includes('*/')) {
      inBoneyard = true;
      continue;
    }

    if (trimmed.startsWith('#')) {
      const depth = (trimmed.match(/^#+/) || ['#'])[0].length;
      if (isSection) {
        if (depth <= sectionDepth) {
          endIdx = i;
          break;
        }
      } else {
        // Scene block ends before any section heading
        endIdx = i;
        break;
      }
    }

    if (!isSection) {
      const prevBlank = i === 0 || lines[i - 1].trim() === '';
      const isForcedScene = trimmed.startsWith('.') && trimmed.length > 1 && !trimmed.startsWith('..');
      if (isForcedScene || (prevBlank && SCENE_HEADING_RE.test(trimmed))) {
        endIdx = i;
        break;
      }
    }
  }

  // Trim trailing blank lines from the moved block so re-insertion spacing stays clean
  while (endIdx > startIdx + 1 && lines[endIdx - 1].trim() === '') {
    endIdx--;
  }

  return { startIdx, endIdx };
}

/**
 * Safely move a Fountain scene or `#` section block from `fromLine` to `toLine` (both 1-indexed).
 * Matches standard outline drag-reorder behavior: moving up inserts before `toLine`,
 * moving down inserts after `toLine`'s block.
 */
export function reorderFountainScene(content: string, fromLine: number, toLine: number): string {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  if (fromLine === toLine || fromLine < 1 || fromLine > lines.length) {
    return content;
  }

  const fromSpan = getFountainOutlineSpan(lines, fromLine);
  if (!fromSpan) return content;

  const toIdxRaw = Math.max(0, Math.min(lines.length, toLine - 1));
  // Ignore drops inside the moved block itself
  if (toIdxRaw >= fromSpan.startIdx && toIdxRaw < fromSpan.endIdx) {
    return content;
  }

  let insertBeforeIdx: number;
  if (toLine < fromLine) {
    insertBeforeIdx = toIdxRaw;
  } else if (toIdxRaw >= lines.length) {
    insertBeforeIdx = lines.length;
  } else {
    const targetSpan = getFountainOutlineSpan(lines, toLine);
    insertBeforeIdx = targetSpan ? targetSpan.endIdx : toIdxRaw;
  }

  const movedBlock = lines.slice(fromSpan.startIdx, fromSpan.endIdx);

  // Remove the moved block (and one adjacent blank separator line if present)
  let removeStart = fromSpan.startIdx;
  let removeEnd = fromSpan.endIdx;
  if (removeEnd < lines.length && lines[removeEnd].trim() === '') {
    removeEnd++;
  } else if (removeStart > 0 && lines[removeStart - 1].trim() === '') {
    removeStart--;
  }

  const removedLen = removeEnd - removeStart;
  const remaining = [...lines.slice(0, removeStart), ...lines.slice(removeEnd)];

  let adjustedInsert = insertBeforeIdx;
  if (insertBeforeIdx > removeStart) {
    adjustedInsert = Math.max(removeStart, insertBeforeIdx - removedLen);
  }
  adjustedInsert = Math.max(0, Math.min(remaining.length, adjustedInsert));

  // Ensure clean single blank-line separation before and after the inserted block
  const before = remaining.slice(0, adjustedInsert);
  const after = remaining.slice(adjustedInsert);

  while (before.length > 0 && before[before.length - 1].trim() === '') {
    before.pop();
  }
  while (after.length > 0 && after[0].trim() === '') {
    after.shift();
  }

  const result: string[] = [];
  if (before.length > 0) {
    result.push(...before, '');
  }
  result.push(...movedBlock);
  if (after.length > 0) {
    result.push('', ...after);
  }

  return result.join('\n');
}

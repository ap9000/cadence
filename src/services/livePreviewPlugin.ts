import { StateEffect, StateField, type EditorState, type Range, type Text } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import type {
  AppPreferences,
  AuthorshipSpan,
  DocKind,
  MarginComment,
  StyleIssue,
} from '../types';
import { splitSentences } from './styleEngine';
import { tagTextPOS } from './posTagger';
import { parseInlineMarkdown, type RichInlineNode } from './inlineMarkdown';

export interface CadenceEditorConfig {
  docKind: DocKind;
  prefs: AppPreferences;
  styleIssues: StyleIssue[];
  authorshipSpans: AuthorshipSpan[];
  changedLines?: Set<number>;
  highlightCharacter?: string | null;
  marginComments?: MarginComment[];
  onOpenWikiLink?: (target: string) => void;
}

export type TextAnimKind =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'code'
  | 'link'
  | 'quote'
  | 'heading'
  | 'copy'
  | 'paste';

export interface TextAnimSpec {
  id: number;
  kind: TextAnimKind;
  from: number;
  to: number;
  lineMode?: boolean;
}

export const setCadenceConfig = StateEffect.define<CadenceEditorConfig>();
export const triggerTextAnim = StateEffect.define<TextAnimSpec>();
export const clearTextAnim = StateEffect.define<number>();

export const cadenceConfigField = StateField.define<CadenceEditorConfig>({
  create() {
    return {
      docKind: 'markdown',
      prefs: {
        theme: 'paper',
        font: 'mono',
        fontSize: 16,
        focusMode: 'off',
        typewriterScroll: false,
        syntaxHighlight: false,
        styleCheck: false,
        showAuthorship: false,
        showMarkdownSyntax: false,
        speakingWpm: 145,
        autoFadeChrome: true,
      },
      styleIssues: [],
      authorshipSpans: [],
    };
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setCadenceConfig)) {
        return effect.value;
      }
    }
    return value;
  },
});

// ================= DOCUMENT BLOCK STRUCTURE CACHE =================
// Recomputed ONLY when doc text or docKind changes — never on cursor move or scroll.

const FENCE_NORMAL = 0;
const FENCE_DELIM_OPEN = 1;
const FENCE_BODY = 2;
const FENCE_DELIM_CLOSE = 3;
const FENCE_FRONTMATTER = 4;

const TABLE_NONE = 0;
const TABLE_HEADER = 1;
const TABLE_SEP = 2;
const TABLE_BODY = 3;

const FT_BLANK = 0;
const FT_ACTION = 1;
const FT_TITLE_META = 2;
const FT_SCENE = 3;
const FT_CHARACTER = 4;
const FT_DIALOGUE = 5;
const FT_PAREN = 6;
const FT_TRANSITION = 7;
const FT_CENTERED = 8;
const FT_SECTION = 9;
const FT_SYNOPSIS = 10;
const FT_BONEYARD = 11;
const FT_PAGEBREAK = 12;
const FT_LYRIC = 13;

export interface TableBlockRange {
  startLine: number;
  endLine: number;
}

export interface DocStructure {
  docKind: DocKind;
  lineCount: number;
  fenceState: Uint8Array;
  tableState: Uint8Array;
  tableBlockByLine: Map<number, TableBlockRange>;
  fountainKinds: Uint8Array;
  fountainSpeakers: Map<number, string>;
  fountainDualLines: Set<number>;
}

const SCENE_HEADING_RE = /^(?:INT\.\/EXT\.?|INT\/EXT\.?|EXT\.\/INT\.?|I\/E\.?|INT\.|EXT\.|EST\.)(?:\s|$)/i;
const TRANSITION_RE = /^([A-Z0-9\s]+TO:|FADE IN:|FADE OUT\.|CUT TO BLACK\.|FADE TO BLACK\.)$/;
const TITLE_META_RE = /^(?:Title|Credit|Author|Authors|Source|Notes|Draft date|Date|Contact|Copyright)\s*:/i;
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$|^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/;

function isPipeTableRow(trimmed: string): boolean {
  if (!trimmed.includes('|')) return false;
  // Must have at least 2 cells or leading/trailing pipes
  const unescapedPipes = trimmed.replace(/\\\|/g, '').match(/\|/g);
  return Boolean(unescapedPipes && unescapedPipes.length >= 1 && trimmed.length >= 3);
}

function extractFountainBaseCharacter(rawTrimmed: string): { name: string; isDual: boolean } {
  let text = rawTrimmed;
  if (text.startsWith('@')) text = text.slice(1).trim();
  let isDual = false;
  if (text.endsWith('^')) {
    isDual = true;
    text = text.slice(0, -1).trim();
  }
  // Strip character extensions like (V.O.), (O.S.), (CONT'D)
  const stripped = text.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  return { name: stripped.toUpperCase(), isDual };
}

function computeDocStructure(doc: Text, docKind: DocKind): DocStructure {
  const lineCount = doc.lines;
  const fenceState = new Uint8Array(lineCount + 1);
  const tableState = new Uint8Array(lineCount + 1);
  const tableBlockByLine = new Map<number, TableBlockRange>();
  const fountainKinds = new Uint8Array(docKind === 'fountain' ? lineCount + 1 : 1);
  const fountainSpeakers = new Map<number, string>();
  const fountainDualLines = new Set<number>();

  // 1. YAML Frontmatter detection (markdown / av)
  let bodyStartLine = 1;
  if (docKind !== 'fountain' && lineCount >= 3 && doc.line(1).text.trim() === '---') {
    for (let l = 2; l <= lineCount; l++) {
      const t = doc.line(l).text.trim();
      if (t === '---' || t === '...') {
        for (let k = 1; k <= l; k++) {
          fenceState[k] = FENCE_FRONTMATTER;
        }
        bodyStartLine = l + 1;
        break;
      }
      // Bail if frontmatter looks unclosed after 80 lines
      if (l > 80) break;
    }
  }

  // 2. Fenced code block tracking (``` or ~~~)
  if (docKind !== 'fountain') {
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;

    for (let l = bodyStartLine; l <= lineCount; l++) {
      const text = doc.line(l).text;
      const trimmed = text.trim();
      if (!inFence) {
        const openMatch = trimmed.match(/^(`{3,}|~{3,})/);
        if (openMatch) {
          inFence = true;
          fenceChar = openMatch[1][0];
          fenceLen = openMatch[1].length;
          fenceState[l] = FENCE_DELIM_OPEN;
        }
      } else {
        const closeMatch = trimmed.match(/^(`{3,}|~{3,})\s*$/);
        if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
          fenceState[l] = FENCE_DELIM_CLOSE;
          inFence = false;
          fenceChar = '';
          fenceLen = 0;
        } else {
          fenceState[l] = FENCE_BODY;
        }
      }
    }

    // 3. GFM Pipe Table detection (outside frontmatter and code fences)
    let l = bodyStartLine;
    while (l <= lineCount) {
      if (fenceState[l] !== FENCE_NORMAL) {
        l++;
        continue;
      }
      const curTrimmed = doc.line(l).text.trim();
      if (
        l + 1 <= lineCount &&
        fenceState[l + 1] === FENCE_NORMAL &&
        isPipeTableRow(curTrimmed) &&
        TABLE_SEP_RE.test(doc.line(l + 1).text)
      ) {
        const startLine = l;
        tableState[l] = TABLE_HEADER;
        tableState[l + 1] = TABLE_SEP;
        let endLine = l + 1;
        let r = l + 2;
        while (r <= lineCount && fenceState[r] === FENCE_NORMAL) {
          const rowTrimmed = doc.line(r).text.trim();
          if (!rowTrimmed || !isPipeTableRow(rowTrimmed)) break;
          tableState[r] = TABLE_BODY;
          endLine = r;
          r++;
        }
        const block: TableBlockRange = { startLine, endLine };
        for (let k = startLine; k <= endLine; k++) {
          tableBlockByLine.set(k, block);
        }
        l = endLine + 1;
        continue;
      }
      l++;
    }
  } else {
    // 4. Fountain 1.1 state machine (Title Page, Boneyard, Dialogue, Dual Dialogue, Sections, Synopses)
    let inTitlePage = true;
    let foundTitleMeta = false;
    let inBoneyard = false;
    let inDialogue = false;
    let currentSpeaker = '';
    let currentIsDual = false;

    for (let l = 1; l <= lineCount; l++) {
      const raw = doc.line(l).text;
      const trimmed = raw.trim();

      // Multi-line boneyard /* ... */
      if (inBoneyard) {
        fountainKinds[l] = FT_BONEYARD;
        if (raw.includes('*/')) {
          inBoneyard = false;
        }
        continue;
      }

      if (trimmed.startsWith('/*')) {
        fountainKinds[l] = FT_BONEYARD;
        if (!trimmed.includes('*/') || trimmed.indexOf('*/') < 2) {
          inBoneyard = true;
        }
        continue;
      }

      // Title page block at top of script
      if (inTitlePage) {
        if (!trimmed) {
          fountainKinds[l] = FT_BLANK;
          if (foundTitleMeta) {
            inTitlePage = false;
          }
          continue;
        }
        if (TITLE_META_RE.test(trimmed)) {
          foundTitleMeta = true;
          fountainKinds[l] = FT_TITLE_META;
          continue;
        }
        if (foundTitleMeta && /^(?: {2,}|\t)/.test(raw)) {
          fountainKinds[l] = FT_TITLE_META;
          continue;
        }
        inTitlePage = false;
      }

      // Blank line vs 2-space intentional dialogue blank line
      if (!trimmed) {
        if (inDialogue && raw.length >= 2 && /^ {2,}$/.test(raw)) {
          fountainKinds[l] = FT_DIALOGUE;
          if (currentSpeaker) fountainSpeakers.set(l, currentSpeaker);
          if (currentIsDual) fountainDualLines.add(l);
        } else {
          fountainKinds[l] = FT_BLANK;
          inDialogue = false;
          currentSpeaker = '';
          currentIsDual = false;
        }
        continue;
      }

      // Page break ===
      if (/^={3,}$/.test(trimmed)) {
        fountainKinds[l] = FT_PAGEBREAK;
        inDialogue = false;
        currentSpeaker = '';
        currentIsDual = false;
        continue;
      }

      // Section heading # ...
      if (/^#{1,6}\s*/.test(trimmed) && !/^#\d/.test(trimmed)) {
        fountainKinds[l] = FT_SECTION;
        inDialogue = false;
        currentSpeaker = '';
        currentIsDual = false;
        continue;
      }

      // Synopsis = ...
      if (trimmed.startsWith('=') && !/^={3,}$/.test(trimmed)) {
        fountainKinds[l] = FT_SYNOPSIS;
        inDialogue = false;
        currentSpeaker = '';
        currentIsDual = false;
        continue;
      }

      // Centered > text <
      if (trimmed.startsWith('>') && trimmed.endsWith('<') && trimmed.length > 2) {
        fountainKinds[l] = FT_CENTERED;
        inDialogue = false;
        currentSpeaker = '';
        currentIsDual = false;
        continue;
      }

      // Lyric ~ ...
      if (trimmed.startsWith('~')) {
        fountainKinds[l] = FT_LYRIC;
        if (inDialogue && currentSpeaker) fountainSpeakers.set(l, currentSpeaker);
        continue;
      }

      // Forced action ! ...
      if (trimmed.startsWith('!')) {
        fountainKinds[l] = FT_ACTION;
        inDialogue = false;
        currentSpeaker = '';
        currentIsDual = false;
        continue;
      }

      // Scene heading (INT./EXT. or forced .SCENE)
      if (
        SCENE_HEADING_RE.test(trimmed) ||
        (trimmed.startsWith('.') && trimmed.length > 1 && !trimmed.startsWith('..'))
      ) {
        fountainKinds[l] = FT_SCENE;
        inDialogue = false;
        currentSpeaker = '';
        currentIsDual = false;
        continue;
      }

      // Transition (forced > or ALL CAPS TO:)
      const prevBlank = l === 1 || doc.line(l - 1).text.trim() === '';
      const nextBlank = l === lineCount || doc.line(l + 1).text.trim() === '';
      if (
        (trimmed.startsWith('>') && !trimmed.endsWith('<')) ||
        (prevBlank && nextBlank && TRANSITION_RE.test(trimmed))
      ) {
        fountainKinds[l] = FT_TRANSITION;
        inDialogue = false;
        currentSpeaker = '';
        currentIsDual = false;
        continue;
      }

      // Inside active dialogue block -> parenthetical or dialogue
      if (inDialogue) {
        if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
          fountainKinds[l] = FT_PAREN;
        } else {
          fountainKinds[l] = FT_DIALOGUE;
        }
        if (currentSpeaker) fountainSpeakers.set(l, currentSpeaker);
        if (currentIsDual) fountainDualLines.add(l);
        continue;
      }

      // Character cue (prev line blank, next line non-blank, forced @ or ALL-CAPS)
      const nextNonBlank = l < lineCount && doc.line(l + 1).text.trim() !== '';
      const isForcedChar = trimmed.startsWith('@') && trimmed.length > 1;
      const withoutExt = trimmed.replace(/\s*\^$/, '').replace(/\s*\([^)]*\)\s*/g, '').trim();
      const isUpperChar =
        prevBlank &&
        nextNonBlank &&
        trimmed.length <= 55 &&
        /[A-Z]/.test(withoutExt) &&
        withoutExt === withoutExt.toUpperCase() &&
        !/^\[/.test(trimmed);

      if ((isForcedChar && nextNonBlank) || isUpperChar) {
        fountainKinds[l] = FT_CHARACTER;
        const parsed = extractFountainBaseCharacter(trimmed);
        inDialogue = true;
        currentSpeaker = parsed.name;
        currentIsDual = parsed.isDual;
        if (currentSpeaker) fountainSpeakers.set(l, currentSpeaker);
        if (currentIsDual) fountainDualLines.add(l);
        continue;
      }

      // Standalone parenthetical
      if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
        fountainKinds[l] = FT_PAREN;
        continue;
      }

      fountainKinds[l] = FT_ACTION;
    }
  }

  return {
    docKind,
    lineCount,
    fenceState,
    tableState,
    tableBlockByLine,
    fountainKinds,
    fountainSpeakers,
    fountainDualLines,
  };
}

export const documentStructureField = StateField.define<DocStructure>({
  create(state) {
    const docKind = state.field(cadenceConfigField, false)?.docKind ?? 'markdown';
    return computeDocStructure(state.doc, docKind);
  },
  update(value, tr) {
    let nextKind = value.docKind;
    for (const effect of tr.effects) {
      if (effect.is(setCadenceConfig)) {
        nextKind = effect.value.docKind;
      }
    }
    if (!tr.docChanged && nextKind === value.docKind) {
      return value;
    }
    return computeDocStructure(tr.state.doc, nextKind);
  },
});

// ================= TRANSIENT TEXT ANIMATIONS =================

interface ActiveAnimEntry {
  id: number;
  kind: TextAnimKind;
  from: number;
  to: number;
  lineMode: boolean;
}

function buildAnimDecorations(doc: EditorState['doc'], entries: ActiveAnimEntry[]): DecorationSet {
  if (entries.length === 0) return Decoration.none;
  const ranges: Range<Decoration>[] = [];
  for (const item of entries) {
    const from = Math.max(0, Math.min(doc.length, item.from));
    const to = Math.max(from, Math.min(doc.length, item.to));
    if (item.lineMode) {
      const startLine = doc.lineAt(from).number;
      const endLine = doc.lineAt(to).number;
      const cls = `cm-anim-line cm-anim-line-${item.kind}`;
      for (let ln = startLine; ln <= endLine; ln++) {
        ranges.push(Decoration.line({ class: cls }).range(doc.line(ln).from));
      }
    } else if (to > from) {
      const startLine = doc.lineAt(from).number;
      const endLine = doc.lineAt(to).number;
      const cls = `cm-anim-pulse cm-anim-${item.kind}`;
      for (let ln = startLine; ln <= endLine; ln++) {
        const line = doc.line(ln);
        const segFrom = Math.max(from, line.from);
        const segTo = Math.min(to, line.to);
        if (segTo > segFrom) {
          ranges.push(Decoration.mark({ class: cls }).range(segFrom, segTo));
        }
      }
    }
  }
  return Decoration.set(ranges, true);
}

/**
 * Transient, non-intrusive animation decoration field for formatting, copy, and paste actions.
 */
export const textAnimField = StateField.define<{
  entries: ActiveAnimEntry[];
  decos: DecorationSet;
}>({
  create() {
    return { entries: [], decos: Decoration.none };
  },
  update(state, tr) {
    let entries = state.entries;
    let dirty = false;

    if (tr.docChanged && entries.length > 0) {
      entries = entries.map((e) => ({
        ...e,
        from: tr.changes.mapPos(e.from, 1),
        to: tr.changes.mapPos(e.to, -1),
      }));
      dirty = true;
    }

    for (const effect of tr.effects) {
      if (effect.is(triggerTextAnim)) {
        const spec = effect.value;
        entries = [
          ...entries.slice(-4),
          {
            id: spec.id,
            kind: spec.kind,
            from: spec.from,
            to: spec.to,
            lineMode: Boolean(spec.lineMode),
          },
        ];
        dirty = true;
      } else if (effect.is(clearTextAnim)) {
        const prevLen = entries.length;
        entries = entries.filter((e) => e.id !== effect.value);
        if (entries.length !== prevLen) dirty = true;
      }
    }

    if (!dirty) return state;
    return {
      entries,
      decos: buildAnimDecorations(tr.state.doc, entries),
    };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
});

// ================= WIDGETS =================

class BulletWidget extends WidgetType {
  depth: number;
  constructor(depth = 0) {
    super();
    this.depth = depth;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = `cm-bullet-dot is-depth-${Math.min(2, this.depth)}`;
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
  eq(other: BulletWidget): boolean {
    return this.depth === other.depth;
  }
}

class HorizontalRuleWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-hr-rule';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
  eq(): boolean {
    return true;
  }
}

class TaskCheckboxWidget extends WidgetType {
  checked: boolean;
  checkPos: number;

  constructor(checked: boolean, checkPos: number) {
    super();
    this.checked = checked;
    this.checkPos = checkPos;
  }

  eq(other: TaskCheckboxWidget): boolean {
    return this.checked === other.checked && this.checkPos === other.checkPos;
  }

  toDOM(view: EditorView): HTMLElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cm-task-checkbox ${this.checked ? 'is-checked' : ''}`;
    btn.setAttribute('role', 'checkbox');
    btn.setAttribute('aria-checked', this.checked ? 'true' : 'false');
    btn.setAttribute('aria-label', this.checked ? 'Mark task incomplete' : 'Mark task complete');
    btn.innerHTML =
      '<svg viewBox="0 0 12 12" width="10" height="10" fill="none" aria-hidden="true"><path d="M2.5 6.3L5 8.8L9.6 3.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.checkPos >= 0 && this.checkPos + 1 <= view.state.doc.length) {
        const cur = view.state.doc.sliceString(this.checkPos, this.checkPos + 1);
        const next = cur === ' ' ? 'x' : ' ';
        view.dispatch({
          changes: { from: this.checkPos, to: this.checkPos + 1, insert: next },
          userEvent: 'input.task',
        });
      }
    });
    return btn;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class CalloutBadgeWidget extends WidgetType {
  kind: string;

  constructor(kind: string) {
    super();
    this.kind = kind.toUpperCase();
  }

  eq(other: CalloutBadgeWidget): boolean {
    return this.kind === other.kind;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = `cm-callout-badge is-${this.kind.toLowerCase()}`;
    const label = this.kind.charAt(0) + this.kind.slice(1).toLowerCase();
    span.textContent = label;
    return span;
  }
}

function sanitizeImageUrl(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (/^(javascript|vbscript|file):/i.test(url)) return null;
  if (/^data:/i.test(url)) {
    return /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i.test(url) ? url : null;
  }
  if (/^(?:https?:\/\/|\/|\.\/|\.\.\/|asset:\/\/|tauri:\/\/)/i.test(url)) {
    return url;
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    return url;
  }
  return null;
}

class ImagePreviewWidget extends WidgetType {
  src: string;
  alt: string;
  tokenFrom: number;

  constructor(src: string, alt: string, tokenFrom: number) {
    super();
    this.src = src;
    this.alt = alt;
    this.tokenFrom = tokenFrom;
  }

  eq(other: ImagePreviewWidget): boolean {
    return this.src === other.src && this.alt === other.alt && this.tokenFrom === other.tokenFrom;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = 'cm-inline-image-wrap';
    wrap.title = `${this.alt || this.src} (Click to edit Markdown)`;

    const revealSyntax = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const targetPos = Math.min(view.state.doc.length, this.tokenFrom + 2);
      view.dispatch({ selection: { anchor: targetPos } });
      view.focus();
    };
    wrap.addEventListener('click', revealSyntax);

    const safeUrl = sanitizeImageUrl(this.src);
    const fallbackLabel = this.alt || this.src.split('/').pop() || 'Image';

    const showFallback = () => {
      wrap.innerHTML = '';
      const chip = document.createElement('span');
      chip.className = 'cm-inline-image-fallback';
      chip.textContent = `IMG · ${fallbackLabel}`;
      wrap.appendChild(chip);
    };

    if (!safeUrl) {
      showFallback();
      return wrap;
    }

    const img = document.createElement('img');
    img.className = 'cm-inline-image';
    img.src = safeUrl;
    img.alt = this.alt;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.addEventListener('error', showFallback);
    wrap.appendChild(img);

    if (this.alt) {
      const caption = document.createElement('span');
      caption.className = 'cm-inline-image-caption';
      caption.textContent = this.alt;
      wrap.appendChild(caption);
    }

    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class RevisionStarWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-revision-star';
    span.textContent = '*';
    span.title = 'Modified since revision baseline';
    span.setAttribute('aria-label', 'Modified line');
    return span;
  }
  eq(): boolean {
    return true;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

// ================= STATIC DECORATIONS =================

const bulletDecos = [
  Decoration.replace({ widget: new BulletWidget(0) }),
  Decoration.replace({ widget: new BulletWidget(1) }),
  Decoration.replace({ widget: new BulletWidget(2) }),
];
const listNumDeco = Decoration.mark({ class: 'cm-md-list-num' });
const listNumStrongDeco = Decoration.mark({ class: 'cm-md-list-num cm-md-list-num-strong' });
const hrDeco = Decoration.replace({ widget: new HorizontalRuleWidget() });
const revisionStarWidget = new RevisionStarWidget();
const hiddenMarkerDeco = Decoration.replace({});
const visibleMarkerDeco = Decoration.mark({ class: 'cm-md-marker' });
const quotePrefixDeco = Decoration.mark({ class: 'cm-md-marker cm-md-quote-prefix' });
const listBulletDeco = Decoration.mark({ class: 'cm-md-list-bullet' });
const tablePipeDeco = Decoration.mark({ class: 'cm-md-table-pipe' });
const tablePipeRawDeco = Decoration.mark({ class: 'cm-md-marker cm-md-table-pipe-raw' });
const tableSepTextDeco = Decoration.mark({ class: 'cm-md-table-sep-text' });

const headingPrefixDecos: Record<number, Decoration> = {
  1: Decoration.mark({ class: 'cm-md-marker cm-md-heading-prefix cm-md-heading-prefix-1' }),
  2: Decoration.mark({ class: 'cm-md-marker cm-md-heading-prefix cm-md-heading-prefix-2' }),
  3: Decoration.mark({ class: 'cm-md-marker cm-md-heading-prefix cm-md-heading-prefix-3' }),
  4: Decoration.mark({ class: 'cm-md-marker cm-md-heading-prefix cm-md-heading-prefix-4' }),
  5: Decoration.mark({ class: 'cm-md-marker cm-md-heading-prefix cm-md-heading-prefix-5' }),
  6: Decoration.mark({ class: 'cm-md-marker cm-md-heading-prefix cm-md-heading-prefix-6' }),
};

const inlineStyleDecos: Record<string, Decoration> = {
  bold: Decoration.mark({ class: 'cm-inline-bold' }),
  italic: Decoration.mark({ class: 'cm-inline-italic' }),
  'bold-italic': Decoration.mark({ class: 'cm-inline-bold cm-inline-italic' }),
  underline: Decoration.mark({ class: 'cm-inline-underline' }),
  strike: Decoration.mark({ class: 'cm-inline-strike' }),
  highlight: Decoration.mark({ class: 'cm-inline-highlight' }),
  code: Decoration.mark({ class: 'cm-inline-code' }),
  link: Decoration.mark({ class: 'cm-inline-link' }),
  wikilink: Decoration.mark({ class: 'cm-inline-wikilink' }),
  footnote: Decoration.mark({ class: 'cm-inline-footnote' }),
  image: Decoration.mark({ class: 'cm-inline-image-src' }),
};

const AV_FULL_CUE_RE =
  /^\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|ON SCREEN|LOWER THIRD|CUT|SHOT|PAUSE)(\s*:.*)?\]$/i;
const AV_INLINE_CUE_RE =
  /\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|ON SCREEN|LOWER THIRD|CUT|SHOT|PAUSE)(\s*:[^\]\n]*)?\]/gi;

function getAvCueToneClass(rawTag: string): string {
  const tag = rawTag.trim().toUpperCase();
  switch (tag) {
    case 'B-ROLL':
      return 'cm-av-cue-broll';
    case 'SFX':
      return 'cm-av-cue-sfx';
    case 'GFX':
    case 'LOWER THIRD':
      return 'cm-av-cue-gfx';
    case 'MUSIC':
      return 'cm-av-cue-music';
    case 'PAUSE':
      return 'cm-av-cue-pause';
    case 'VISUAL':
    case 'ON SCREEN':
    case 'CUT':
    case 'SHOT':
    default:
      return 'cm-av-cue-visual';
  }
}

// ================= SELECTION & FOCUS HELPERS =================

function selectionTouches(view: EditorView, from: number, to: number): boolean {
  if (!view.hasFocus) return false;
  for (const r of view.state.selection.ranges) {
    if (r.from <= to && r.to >= from) {
      return true;
    }
  }
  return false;
}

/**
 * Unfolds inline markers (**, *, ~~, <u>, `, [..](url)) ONLY when the editor has focus
 * AND a collapsed caret sits strictly inside the token (not merely brushing its outer edge).
 */
function inlineTokenUnfolded(view: EditorView, tokenFrom: number, tokenTo: number): boolean {
  if (!view.hasFocus) return false;
  for (const r of view.state.selection.ranges) {
    if (!r.empty) continue;
    if (r.from > tokenFrom && r.to < tokenTo) {
      return true;
    }
  }
  return false;
}

function getParagraphLineBounds(state: EditorState, cursorLineNum: number): [number, number] {
  const totalLines = state.doc.lines;
  const cursorEmpty = state.doc.line(cursorLineNum).text.trim() === '';
  if (cursorEmpty) {
    const prevNonEmpty =
      cursorLineNum > 1 && state.doc.line(cursorLineNum - 1).text.trim() !== '';
    const nextEmptyOrEof =
      cursorLineNum === totalLines || state.doc.line(cursorLineNum + 1).text.trim() === '';
    // Single Enter at the end of a paragraph keeps that paragraph lit (iA Writer behavior)
    if (prevNonEmpty && nextEmptyOrEof) {
      let start = cursorLineNum - 1;
      while (start > 1 && state.doc.line(start - 1).text.trim() !== '') start--;
      return [start, cursorLineNum];
    }
    return [cursorLineNum, cursorLineNum];
  }
  let start = cursorLineNum;
  while (start > 1 && state.doc.line(start - 1).text.trim() !== '') start--;
  let end = cursorLineNum;
  while (end < totalLines && state.doc.line(end + 1).text.trim() !== '') end++;
  return [start, end];
}

/**
 * O(paragraph length) sentence bounds around `cursor` using abbreviation/decimal/ellipsis-aware
 * `splitSentences` from `styleEngine.ts` — NEVER serializes the full document.
 */
function getActiveSentenceBounds(state: EditorState, cursor: number): [number, number] {
  const doc = state.doc;
  const cursorLine = doc.lineAt(cursor);
  const [paraStartLine, paraEndLine] = getParagraphLineBounds(state, cursorLine.number);
  const paraFrom = doc.line(paraStartLine).from;
  const paraTo = doc.line(paraEndLine).to;
  const paraText = doc.sliceString(paraFrom, paraTo);

  if (!paraText.trim()) {
    return [cursorLine.from, cursorLine.to];
  }

  const relCursor = cursor - paraFrom;
  const spans = splitSentences(paraText);
  if (spans.length === 0) {
    return [paraFrom, paraTo];
  }

  for (const s of spans) {
    if (relCursor >= s.startOffset && relCursor <= s.endOffset) {
      return [paraFrom + s.startOffset, paraFrom + s.endOffset];
    }
  }

  // Caret in inter-sentence whitespace: highlight the sentence right before or after
  for (let i = 0; i < spans.length; i++) {
    if (relCursor < spans[i].startOffset) {
      if (i > 0) {
        const prev = spans[i - 1];
        if (relCursor - prev.endOffset <= 2) {
          return [paraFrom + prev.startOffset, paraFrom + prev.endOffset];
        }
      }
      return [paraFrom + spans[i].startOffset, paraFrom + spans[i].endOffset];
    }
  }

  const last = spans[spans.length - 1];
  return [paraFrom + last.startOffset, paraFrom + last.endOffset];
}

// ================= INLINE NODE DECORATION EMITTER =================

function emitInlineNodeDecorations(
  view: EditorView,
  nodes: RichInlineNode[],
  bodyBase: number,
  showRawAlways: boolean,
  entries: Range<Decoration>[],
  posSkipRanges?: Array<[number, number]>
): void {
  for (const node of nodes) {
    const tokenFrom = bodyBase + node.from;
    const tokenTo = bodyBase + node.to;
    const innerFrom = tokenFrom + node.openLen;
    const innerTo = tokenTo - node.closeLen;

    // Protect inline code, images, and link URL tails from POS highlighting
    if (posSkipRanges) {
      if (node.kind === 'code' || node.kind === 'image' || node.kind === 'footnote') {
        posSkipRanges.push([node.from, node.to]);
      } else if (node.kind === 'link' || node.kind === 'wikilink') {
        posSkipRanges.push([node.from, node.from + node.openLen]);
        posSkipRanges.push([node.to - node.closeLen, node.to]);
      }
    }

    const unfolded = showRawAlways || inlineTokenUnfolded(view, tokenFrom, tokenTo);

    // Inline image preview widget when cursor is outside
    if (node.kind === 'image') {
      if (!unfolded && node.target) {
        entries.push(
          Decoration.replace({
            widget: new ImagePreviewWidget(node.target, node.label ?? '', tokenFrom),
          }).range(tokenFrom, tokenTo)
        );
        continue;
      }
      if (node.openLen > 0) entries.push(visibleMarkerDeco.range(tokenFrom, innerFrom));
      if (innerTo > innerFrom) entries.push(inlineStyleDecos.image.range(innerFrom, innerTo));
      if (node.closeLen > 0) entries.push(visibleMarkerDeco.range(innerTo, tokenTo));
      continue;
    }

    const markerDeco = unfolded ? visibleMarkerDeco : hiddenMarkerDeco;

    if (node.openLen > 0) {
      entries.push(markerDeco.range(tokenFrom, innerFrom));
    }

    if (innerTo > innerFrom) {
      if (node.kind === 'link') {
        const href = node.target ?? '';
        entries.push(
          Decoration.mark({
            class: 'cm-inline-link',
            attributes: {
              'data-href': href,
              title: href ? `${href} (⌘+Click to open)` : '',
            },
          }).range(innerFrom, innerTo)
        );
      } else if (node.kind === 'wikilink') {
        const target = node.target ?? '';
        entries.push(
          Decoration.mark({
            class: 'cm-inline-wikilink',
            attributes: {
              'data-wikilink': target,
              title: target ? `Open "${target}" (⌘+Click)` : '',
            },
          }).range(innerFrom, innerTo)
        );
      } else if (node.kind === 'footnote') {
        entries.push(
          Decoration.mark({
            class: 'cm-inline-footnote',
            attributes: {
              'data-footnote': node.target ?? '',
              title: node.target ? `Footnote ${node.target}` : '',
            },
          }).range(innerFrom, innerTo)
        );
      } else {
        const styleDeco = inlineStyleDecos[node.kind];
        if (styleDeco) {
          entries.push(styleDeco.range(innerFrom, innerTo));
        }
      }
    }

    if (node.closeLen > 0) {
      entries.push(markerDeco.range(innerTo, tokenTo));
    }

    if (node.children && node.children.length > 0) {
      emitInlineNodeDecorations(
        view,
        node.children,
        bodyBase,
        showRawAlways,
        entries,
        posSkipRanges
      );
    }
  }
}

function isRangeOverlapped(from: number, to: number, skipRanges: Array<[number, number]>): boolean {
  for (const [sFrom, sTo] of skipRanges) {
    if (from < sTo && to > sFrom) return true;
  }
  return false;
}

// ================= MAIN DECORATION BUILDER =================

function buildDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const {
    docKind,
    prefs,
    styleIssues,
    authorshipSpans,
    changedLines,
    highlightCharacter,
    marginComments,
  } = state.field(cadenceConfigField);
  const structure = state.field(documentStructureField);
  const showRawAlways = prefs.showMarkdownSyntax;
  const liveFountain = docKind === 'fountain' && Boolean(prefs.liveFountainLayout);
  const spotlightTarget =
    docKind === 'fountain' && highlightCharacter ? highlightCharacter.trim().toUpperCase() : '';
  const hasNonEmptySelection = state.selection.ranges.some((r) => !r.empty);

  const entries: Range<Decoration>[] = [];
  const doc = state.doc;
  const totalLines = doc.lines;

  // Compute focus bounds (zero full-doc serialization!)
  const mainHead = state.selection.main.head;
  const cursorLineNum = doc.lineAt(mainHead).number;
  const [paraStart, paraEnd] =
    prefs.focusMode === 'paragraph' ? getParagraphLineBounds(state, cursorLineNum) : [1, totalLines];

  const [sentStart, sentEnd] =
    prefs.focusMode === 'sentence' ? getActiveSentenceBounds(state, mainHead) : [0, doc.length];

  // Authorship line lookup (distinct AI vs Paste)
  const aiLines = new Set<number>();
  const pasteLines = new Set<number>();
  if (prefs.showAuthorship && authorshipSpans.length > 0) {
    for (const span of authorshipSpans) {
      const targetSet = span.source === 'paste' ? pasteLines : aiLines;
      for (let l = span.startLine; l <= span.endLine; l++) {
        targetSet.add(l);
      }
    }
  }

  // Active unresolved margin comments
  const activeComments =
    marginComments && marginComments.length > 0
      ? marginComments.filter((c) => !c.resolved && c.quote.trim().length >= 3)
      : [];

  // Style check marks
  if (prefs.styleCheck && styleIssues.length > 0) {
    for (const iss of styleIssues) {
      const from = Math.max(0, Math.min(doc.length, iss.startOffset));
      const to = Math.max(from, Math.min(doc.length, iss.endOffset));
      if (to > from) {
        entries.push(
          Decoration.mark({
            class: `syn-issue syn-issue-${iss.category}`,
            attributes: { title: iss.message },
          }).range(from, to)
        );
      }
    }
  }

  // Decorate visible viewport lines
  const seenLines = new Set<number>();
  for (const { from: vFrom, to: vTo } of view.visibleRanges) {
    let pos = vFrom;
    while (pos <= vTo) {
      const line = doc.lineAt(pos);
      if (!seenLines.has(line.number)) {
        seenLines.add(line.number);
        const ln = line.number;
        const text = line.text;
        const trimmed = text.trim();
        const lineClasses: string[] = [];

        // Authorship gutter markers (distinct AI vs Paste)
        if (aiLines.has(ln)) {
          lineClasses.push('has-ai-authorship');
        }
        if (pasteLines.has(ln)) {
          lineClasses.push('has-paste-authorship');
        }

        // Retroactive Revision Stars (*)
        if (changedLines && changedLines.has(ln)) {
          lineClasses.push('has-revision-star');
          entries.push(Decoration.widget({ widget: revisionStarWidget, side: 1 }).range(line.to));
        }

        // Focus mode line dimming
        if (prefs.focusMode === 'paragraph' && (ln < paraStart || ln > paraEnd)) {
          lineClasses.push('cm-line-dimmed');
        } else if (prefs.focusMode === 'sentence') {
          if (line.to < sentStart || line.from > sentEnd) {
            lineClasses.push('cm-line-dimmed');
          } else {
            if (sentStart > line.from) {
              entries.push(
                Decoration.mark({ class: 'focus-dim' }).range(
                  line.from,
                  Math.min(line.to, sentStart)
                )
              );
            }
            if (sentEnd < line.to) {
              entries.push(
                Decoration.mark({ class: 'focus-dim' }).range(Math.max(line.from, sentEnd), line.to)
              );
            }
          }
        }

        const lineActive =
          showRawAlways || (!hasNonEmptySelection && selectionTouches(view, line.from, line.to));
        let bodyStartInLine = 0;
        let bodyEndInLine = text.length;
        let skipInlineAndPos = false;
        const posSkipRanges: Array<[number, number]> = [];

        const fenceKind = ln <= structure.lineCount ? structure.fenceState[ln] : FENCE_NORMAL;
        const tableKind = ln <= structure.lineCount ? structure.tableState[ln] : TABLE_NONE;

        if (docKind === 'markdown' || docKind === 'av') {
          // 1. YAML Frontmatter
          if (fenceKind === FENCE_FRONTMATTER) {
            lineClasses.push('cm-md-frontmatter-line');
            if (prefs.showFrontmatterBar !== false && !showRawAlways && !lineActive) {
              lineClasses.push('cm-md-frontmatter-hidden');
            }
            skipInlineAndPos = true;
          }
          // 2. Fenced Code Blocks (``` / ~~~) — NEVER style headings, bullets, italics, or POS inside!
          else if (fenceKind !== FENCE_NORMAL) {
            if (fenceKind === FENCE_DELIM_OPEN) {
              lineClasses.push('cm-md-code-fence-line', 'cm-md-code-fence-open');
            } else if (fenceKind === FENCE_DELIM_CLOSE) {
              lineClasses.push('cm-md-code-fence-line', 'cm-md-code-fence-close');
            } else {
              lineClasses.push('cm-md-code-block-line');
            }
            skipInlineAndPos = true;
          }
          // 3. GFM Pipe Tables
          else if (tableKind !== TABLE_NONE) {
            const block = structure.tableBlockByLine.get(ln);
            const blockFrom = block ? doc.line(block.startLine).from : line.from;
            const blockTo = block ? doc.line(block.endLine).to : line.to;
            const tableActive =
              showRawAlways || (!hasNonEmptySelection && selectionTouches(view, blockFrom, blockTo));

            lineClasses.push('cm-md-table-row');
            if (tableKind === TABLE_HEADER) lineClasses.push('cm-md-table-header');
            else if (tableKind === TABLE_SEP) {
              lineClasses.push('cm-md-table-sep');
              if (!tableActive) lineClasses.push('cm-md-table-sep-folded');
            } else {
              lineClasses.push('cm-md-table-body');
            }
            if (tableActive) lineClasses.push('cm-md-table-raw');

            if (tableKind === TABLE_SEP) {
              if (!tableActive && line.to > line.from) {
                entries.push(tableSepTextDeco.range(line.from, line.to));
              } else if (line.to > line.from) {
                entries.push(visibleMarkerDeco.range(line.from, line.to));
              }
              skipInlineAndPos = true;
            } else {
              // Decorate unescaped pipes cleanly
              const pipeDeco = tableActive ? tablePipeRawDeco : tablePipeDeco;
              for (let c = 0; c < text.length; c++) {
                if (text[c] === '|' && (c === 0 || text[c - 1] !== '\\')) {
                  entries.push(pipeDeco.range(line.from + c, line.from + c + 1));
                }
              }
            }
          }
          // 4. Horizontal rule: --- or ***
          else if (docKind === 'markdown' && /^(\s*)(-{3,}|\*{3,})\s*$/.test(text)) {
            lineClasses.push('cm-md-hr-line');
            if (!lineActive) {
              entries.push(hrDeco.range(line.from, line.to));
            } else {
              entries.push(visibleMarkerDeco.range(line.from, line.to));
            }
            skipInlineAndPos = true;
          }
          // 4b. Portable aligned block: <p align="center|right|left">...</p>
          else if (
            docKind === 'markdown' &&
            /^(\s*)(<(?:p|div)\s+align=["'](left|center|right)["']\s*>)(.*)(<\/(?:p|div)>)(\s*)$/i.test(
              text
            )
          ) {
            const am = text.match(
              /^(\s*)(<(?:p|div)\s+align=["'](left|center|right)["']\s*>)(.*)(<\/(?:p|div)>)(\s*)$/i
            )!;
            const alignDir = am[3].toLowerCase();
            if (alignDir === 'center') lineClasses.push('cm-md-align-center');
            else if (alignDir === 'right') lineClasses.push('cm-md-align-right');

            const openFrom = line.from + am[1].length;
            const openTo = openFrom + am[2].length;
            const closeFrom = openTo + am[4].length;
            const closeTo = closeFrom + am[5].length;
            const openTouched =
              showRawAlways || (!hasNonEmptySelection && selectionTouches(view, openFrom, openTo));
            const closeTouched =
              showRawAlways || (!hasNonEmptySelection && selectionTouches(view, closeFrom, closeTo));

            entries.push((openTouched ? visibleMarkerDeco : hiddenMarkerDeco).range(openFrom, openTo));
            entries.push(
              (closeTouched ? visibleMarkerDeco : hiddenMarkerDeco).range(closeFrom, closeTo)
            );

            bodyStartInLine = am[1].length + am[2].length;
            bodyEndInLine = bodyStartInLine + am[4].length;

            // Support centered/right-aligned headings too (e.g. <p align="center">## Title</p>)
            const innerHeading = am[4].match(/^(#{1,6})(\s+)/);
            if (innerHeading) {
              const level = innerHeading[1].length;
              const hFrom = openTo;
              const hTo = hFrom + innerHeading[0].length;
              const hTouched =
                showRawAlways || (!hasNonEmptySelection && selectionTouches(view, hFrom, hTo));
              lineClasses.push(`cm-md-h${level}`);
              entries.push(
                (hTouched ? headingPrefixDecos[level] || visibleMarkerDeco : hiddenMarkerDeco).range(
                  hFrom,
                  hTo
                )
              );
              bodyStartInLine += innerHeading[0].length;
            }
          }
          // 5. Headings: H1–H6
          else {
            const headingMatch = text.match(/^(#{1,6})(\s+)/);
            if (headingMatch) {
              const level = headingMatch[1].length;
              const prefixLen = headingMatch[0].length;
              const prefixTouched =
                showRawAlways ||
                (!hasNonEmptySelection && selectionTouches(view, line.from, line.from + prefixLen));
              lineClasses.push(`cm-md-h${level}`);
              if (prefixTouched) {
                entries.push(
                  (headingPrefixDecos[level] || visibleMarkerDeco).range(
                    line.from,
                    line.from + prefixLen
                  )
                );
              } else {
                lineClasses.push('cm-md-heading-folded');
                entries.push(hiddenMarkerDeco.range(line.from, line.from + prefixLen));
              }
              bodyStartInLine = prefixLen;
            }
            // 6. Full-line AV Cue: [VISUAL: ...], [B-ROLL: ...], [SFX: ...], etc.
            else if (docKind === 'av' && AV_FULL_CUE_RE.test(trimmed)) {
              const cueMatch = trimmed.match(AV_FULL_CUE_RE)!;
              const toneCls = getAvCueToneClass(cueMatch[1]);
              lineClasses.push('cm-av-cue-line', toneCls);
              skipInlineAndPos = true;
            }
            // 7. Blockquote (+ GitHub-style callouts > [!NOTE])
            else if (text.match(/^(\s*)(>\s?)/)) {
              const qMatch = text.match(/^(\s*)(>\s?)/)!;
              const markerFrom = line.from + qMatch[1].length;
              const markerTo = markerFrom + qMatch[2].length;
              const quotePrefixTouched =
                showRawAlways ||
                (!hasNonEmptySelection && selectionTouches(view, markerFrom, markerTo));
              lineClasses.push('cm-md-quote');

              const calloutMatch = text
                .slice(qMatch[0].length)
                .match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i);
              if (calloutMatch) {
                lineClasses.push('cm-md-callout', `cm-md-callout-${calloutMatch[1].toLowerCase()}`);
              }

              if (quotePrefixTouched) {
                entries.push(
                  (qMatch[1].length === 0 ? quotePrefixDeco : visibleMarkerDeco).range(
                    markerFrom,
                    markerTo
                  )
                );
              } else {
                entries.push(hiddenMarkerDeco.range(markerFrom, markerTo));
              }

              if (calloutMatch) {
                const tagFrom = line.from + qMatch[0].length;
                const tagTo = tagFrom + calloutMatch[0].length;
                const tagTouched =
                  showRawAlways || (!hasNonEmptySelection && selectionTouches(view, tagFrom, tagTo));
                if (!tagTouched) {
                  entries.push(
                    Decoration.replace({
                      widget: new CalloutBadgeWidget(calloutMatch[1]),
                    }).range(tagFrom, tagTo)
                  );
                } else {
                  entries.push(visibleMarkerDeco.range(tagFrom, tagTo));
                }
                bodyStartInLine = qMatch[0].length + calloutMatch[0].length;
              } else {
                bodyStartInLine = qMatch[0].length;
              }
            }
            // 8. Interactive Task List: - [ ] item / - [x] item / bare [ ] item / [x] item
            else if (
              text.match(/^(\s*)([-*+])(\s+)(\[([ xX])\])(\s+|$)/) ||
              text.match(/^(\s*)(\[([ xX])\])(\s+)/)
            ) {
              const gfmTask = text.match(/^(\s*)([-*+])(\s+)(\[([ xX])\])(\s+|$)/);
              const bareTask = !gfmTask ? text.match(/^(\s*)(\[([ xX])\])(\s+)/) : null;
              const indentWs = gfmTask ? gfmTask[1] : bareTask![1];
              const indentLen = indentWs.length;
              let taskIndentW = 0;
              for (const ch of indentWs) taskIndentW += ch === '\t' ? 2 : 1;
              const taskDepth = Math.min(3, Math.floor(taskIndentW / 2));
              const isChecked = (gfmTask ? gfmTask[5] : bareTask![3]).toLowerCase() === 'x';
              const markerFrom = line.from + indentLen;
              const boxEnd = gfmTask
                ? markerFrom + gfmTask[2].length + gfmTask[3].length + gfmTask[4].length
                : markerFrom + bareTask![2].length;
              const checkCharPos = gfmTask
                ? markerFrom + gfmTask[2].length + gfmTask[3].length + 1
                : markerFrom + 1;

              lineClasses.push('cm-md-list-item', 'cm-md-task-item');
              if (taskDepth > 0) lineClasses.push(`cm-md-list-depth-${taskDepth}`);
              if (isChecked) lineClasses.push('cm-md-task-done');

              const cursorInPrefix = selectionTouches(view, markerFrom, boxEnd);
              if (showRawAlways || (!hasNonEmptySelection && cursorInPrefix)) {
                entries.push(visibleMarkerDeco.range(markerFrom, boxEnd));
              } else {
                entries.push(
                  Decoration.replace({
                    widget: new TaskCheckboxWidget(isChecked, checkCharPos),
                  }).range(markerFrom, boxEnd)
                );
              }
              bodyStartInLine = gfmTask ? gfmTask[0].length : bareTask![0].length;
            }
            // 9. Unordered list: - item / * item / + item
            else if (text.match(/^(\s*)([-*+])(\s+)/)) {
              const listMatch = text.match(/^(\s*)([-*+])(\s+)/)!;
              let ulIndentW = 0;
              for (const ch of listMatch[1]) ulIndentW += ch === '\t' ? 2 : 1;
              const ulDepth = Math.min(3, Math.floor(ulIndentW / 2));
              const bulletFrom = line.from + listMatch[1].length;
              const bulletTo = bulletFrom + 1;
              const bulletPrefixTouched =
                showRawAlways ||
                (!hasNonEmptySelection && selectionTouches(view, bulletFrom, bulletTo));
              lineClasses.push('cm-md-list-item');
              if (ulDepth > 0) lineClasses.push(`cm-md-list-depth-${ulDepth}`);
              if (bulletPrefixTouched) {
                entries.push(listBulletDeco.range(bulletFrom, bulletTo));
              } else {
                entries.push(bulletDecos[Math.min(2, ulDepth)].range(bulletFrom, bulletTo));
              }
              bodyStartInLine = listMatch[0].length;
            }
            // 10. Ordered list: 1. item
            else if (text.match(/^(\s*)(\d+\.)(\s+)/)) {
              const olMatch = text.match(/^(\s*)(\d+\.)(\s+)/)!;
              let olIndentW = 0;
              for (const ch of olMatch[1]) olIndentW += ch === '\t' ? 2 : 1;
              const olDepth = Math.min(3, Math.floor(olIndentW / 2));
              const numFrom = line.from + olMatch[1].length;
              const numTo = numFrom + olMatch[2].length;
              const bodyRest = text.slice(olMatch[0].length);
              const startsBold = /^(?:\*\*|__)[^*_\n]+(?:\*\*|__)/.test(bodyRest);
              lineClasses.push('cm-md-list-item', 'cm-md-list-ordered');
              if (olMatch[2].length >= 3) lineClasses.push('cm-md-list-ordered-wide');
              if (olDepth > 0) lineClasses.push(`cm-md-list-depth-${olDepth}`);
              entries.push(
                (startsBold ? listNumStrongDeco : listNumDeco).range(numFrom, numTo)
              );
              bodyStartInLine = olMatch[0].length;
            }
          }
        } else if (docKind === 'fountain') {
          const ftKind = ln <= structure.lineCount ? structure.fountainKinds[ln] : FT_BLANK;
          const isDual = structure.fountainDualLines.has(ln);
          const speaker = structure.fountainSpeakers.get(ln) ?? '';

          switch (ftKind) {
            case FT_TITLE_META:
              lineClasses.push('cm-ft-meta');
              skipInlineAndPos = true;
              break;
            case FT_SCENE:
              lineClasses.push('cm-ft-scene');
              if (liveFountain) lineClasses.push('cm-ft-live-scene');
              skipInlineAndPos = true;
              break;
            case FT_CHARACTER:
              lineClasses.push('cm-ft-char');
              if (liveFountain) lineClasses.push('cm-ft-live-character');
              if (isDual) {
                lineClasses.push('cm-ft-dual');
                if (liveFountain) lineClasses.push('cm-ft-live-dual');
              }
              skipInlineAndPos = true;
              break;
            case FT_DIALOGUE:
              lineClasses.push('cm-ft-dialogue');
              if (liveFountain) lineClasses.push('cm-ft-live-dialogue');
              if (isDual) {
                lineClasses.push('cm-ft-dual');
                if (liveFountain) lineClasses.push('cm-ft-live-dual');
              }
              break;
            case FT_PAREN:
              lineClasses.push('cm-ft-paren');
              if (liveFountain) lineClasses.push('cm-ft-live-paren');
              if (isDual) {
                lineClasses.push('cm-ft-dual');
                if (liveFountain) lineClasses.push('cm-ft-live-dual');
              }
              break;
            case FT_TRANSITION:
              lineClasses.push('cm-ft-trans');
              if (liveFountain) lineClasses.push('cm-ft-live-transition');
              skipInlineAndPos = true;
              break;
            case FT_CENTERED:
              lineClasses.push('cm-ft-centered');
              if (liveFountain) lineClasses.push('cm-ft-live-centered');
              break;
            case FT_SECTION:
              lineClasses.push('cm-ft-section');
              if (liveFountain) lineClasses.push('cm-ft-live-section');
              skipInlineAndPos = true;
              break;
            case FT_SYNOPSIS:
              lineClasses.push('cm-ft-synopsis');
              if (liveFountain) lineClasses.push('cm-ft-live-synopsis');
              break;
            case FT_BONEYARD:
              lineClasses.push('cm-ft-boneyard');
              if (liveFountain) lineClasses.push('cm-ft-live-boneyard');
              skipInlineAndPos = true;
              break;
            case FT_PAGEBREAK:
              lineClasses.push('cm-ft-pagebreak');
              if (liveFountain) lineClasses.push('cm-ft-live-pagebreak');
              skipInlineAndPos = true;
              break;
            case FT_LYRIC:
              lineClasses.push('cm-ft-lyric');
              if (liveFountain) lineClasses.push('cm-ft-live-lyric');
              break;
            default:
              break;
          }

          // Character Spotlight: highlight matching speaker, dim non-matching dialogue
          if (spotlightTarget && (ftKind === FT_CHARACTER || ftKind === FT_DIALOGUE || ftKind === FT_PAREN)) {
            if (speaker === spotlightTarget) {
              lineClasses.push('cm-ft-spotlight-match');
            } else {
              lineClasses.push('cm-ft-spotlight-dim');
            }
          }
        }

        if (lineClasses.length > 0) {
          entries.push(Decoration.line({ class: lineClasses.join(' ') }).range(line.from));
        }

        // Margin Comments subtle passage highlights on visible lines
        if (activeComments.length > 0 && trimmed.length > 0) {
          for (const comment of activeComments) {
            const quote = comment.quote.trim();
            const matchIdx = text.indexOf(quote);
            if (matchIdx !== -1) {
              const cFrom = line.from + matchIdx;
              const cTo = cFrom + quote.length;
              entries.push(
                Decoration.mark({
                  class: 'cm-margin-comment-hl',
                  attributes: {
                    'data-comment-id': comment.id,
                    title: comment.body,
                  },
                }).range(cFrom, cTo)
              );
            }
          }
        }

        // Inline decorations (Markdown/Fountain inline styles, AV inline cue chips, Fountain notes, POS)
        if (!skipInlineAndPos && bodyStartInLine < bodyEndInLine) {
          const bodySlice = text.slice(bodyStartInLine, bodyEndInLine);
          const bodyBase = line.from + bodyStartInLine;

          const inlineNodes = parseInlineMarkdown(bodySlice, {
            mode: docKind === 'fountain' ? 'fountain' : 'markdown',
            wikilinks: docKind !== 'fountain',
            footnotes: docKind !== 'fountain',
          });
          emitInlineNodeDecorations(
            view,
            inlineNodes,
            bodyBase,
            showRawAlways,
            entries,
            posSkipRanges
          );

          // Inline AV cue chips inside spoken lines (e.g. "Watch this [SFX: pop] closely.")
          if (docKind === 'av') {
            AV_INLINE_CUE_RE.lastIndex = 0;
            for (const cueMatch of bodySlice.matchAll(AV_INLINE_CUE_RE)) {
              const idx = cueMatch.index ?? 0;
              const tagUpper = cueMatch[1].toUpperCase();
              const toneCls = getAvCueToneClass(tagUpper);
              const cFrom = bodyBase + idx;
              const cTo = cFrom + cueMatch[0].length;
              posSkipRanges.push([idx, idx + cueMatch[0].length]);
              entries.push(
                Decoration.mark({
                  class: `cm-av-cue-chip ${toneCls}`,
                  attributes: { 'data-cue-type': tagUpper },
                }).range(cFrom, cTo)
              );
            }
          }

          // Fountain inline [[notes]] with optional color tags (e.g. [[red: tighten beat]]) & inline /* boneyard */
          if (docKind === 'fountain') {
            for (const noteMatch of bodySlice.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
              const idx = noteMatch.index ?? 0;
              const nFrom = bodyBase + idx;
              const nTo = nFrom + noteMatch[0].length;
              posSkipRanges.push([idx, idx + noteMatch[0].length]);
              const colorMatch = noteMatch[1].match(
                /^\s*(red|blue|green|yellow|orange|purple|pink|gray|grey|cyan|magenta)\s*:/i
              );
              if (colorMatch) {
                const rawColor = colorMatch[1].toLowerCase();
                const normColor = rawColor === 'grey' ? 'gray' : rawColor;
                entries.push(
                  Decoration.mark({
                    class: `cm-ft-note cm-ft-note-${normColor}`,
                    attributes: { 'data-note-color': normColor },
                  }).range(nFrom, nTo)
                );
              } else {
                entries.push(Decoration.mark({ class: 'cm-ft-note' }).range(nFrom, nTo));
              }
            }

            // Inline boneyard /* ... */ within an action/dialogue line
            for (const boneMatch of bodySlice.matchAll(/\/\*[^*\n]*\*\//g)) {
              const idx = boneMatch.index ?? 0;
              const bFrom = bodyBase + idx;
              const bTo = bFrom + boneMatch[0].length;
              posSkipRanges.push([idx, idx + boneMatch[0].length]);
              entries.push(Decoration.mark({ class: 'cm-ft-boneyard-inline' }).range(bFrom, bTo));
            }
          }

          // Upgraded Local Parts-of-Speech Syntax Highlighting (honors prefs.posToggles)
          if (prefs.syntaxHighlight) {
            const posSpans = tagTextPOS(bodySlice, prefs.posToggles);
            for (const span of posSpans) {
              if (isRangeOverlapped(span.from, span.to, posSkipRanges)) continue;
              entries.push(
                Decoration.mark({ class: `syn-${span.tag}` }).range(
                  bodyBase + span.from,
                  bodyBase + span.to
                )
              );
            }
          }
        } else if (docKind === 'fountain' && trimmed) {
          // Even on Fountain scene headings / character lines, still highlight inline [[notes]]
          for (const noteMatch of text.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
            const nFrom = line.from + (noteMatch.index ?? 0);
            const nTo = nFrom + noteMatch[0].length;
            const colorMatch = noteMatch[1].match(
              /^\s*(red|blue|green|yellow|orange|purple|pink|gray|grey|cyan|magenta)\s*:/i
            );
            if (colorMatch) {
              const rawColor = colorMatch[1].toLowerCase();
              const normColor = rawColor === 'grey' ? 'gray' : rawColor;
              entries.push(
                Decoration.mark({
                  class: `cm-ft-note cm-ft-note-${normColor}`,
                  attributes: { 'data-note-color': normColor },
                }).range(nFrom, nTo)
              );
            } else {
              entries.push(Decoration.mark({ class: 'cm-ft-note' }).range(nFrom, nTo));
            }
          }
        }
      }
      if (line.to >= doc.length) break;
      pos = line.to + 1;
    }
  }

  return Decoration.set(entries, true);
}

export const livePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }
    update(update: ViewUpdate) {
      const configChanged = update.transactions.some((tr) =>
        tr.effects.some((e) => e.is(setCadenceConfig))
      );
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.focusChanged ||
        configChanged
      ) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
  }
);

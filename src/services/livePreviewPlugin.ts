import { StateEffect, StateField, type EditorState, type Range } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import type { AppPreferences, AuthorshipSpan, DocKind, StyleIssue } from '../types';
import { classifyWord } from './styleEngine';
import { parseInlineMarkdown, type InlineNode } from './inlineMarkdown';

export interface CadenceEditorConfig {
  docKind: DocKind;
  prefs: AppPreferences;
  styleIssues: StyleIssue[];
  authorshipSpans: AuthorshipSpan[];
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
        showAuthorship: true,
        showMarkdownSyntax: true,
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
      // Split mark decorations cleanly per line so multi-line animations never span line breaks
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

const SCENE_HEADING_RE = /^(INT\.|EXT\.|EST\.|INT\.\/EXT\.|I\/E\.)/i;
const TRANSITION_RE = /^([A-Z0-9\s]+TO:|FADE IN:|FADE OUT\.|CUT TO BLACK\.)$/;
const AV_CUE_RE = /^\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD)\s*:?.*\]$/i;

class BulletWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-bullet-dot';
    span.textContent = '•';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
  eq(): boolean {
    return true;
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

const bulletDeco = Decoration.replace({ widget: new BulletWidget() });
const hrDeco = Decoration.replace({ widget: new HorizontalRuleWidget() });
const hiddenMarkerDeco = Decoration.replace({});
const visibleMarkerDeco = Decoration.mark({ class: 'cm-md-marker' });
const quotePrefixDeco = Decoration.mark({ class: 'cm-md-marker cm-md-quote-prefix' });
const listBulletDeco = Decoration.mark({ class: 'cm-md-list-bullet' });
const headingPrefixDecos: Record<number, Decoration> = {
  1: Decoration.mark({ class: 'cm-md-marker cm-md-heading-prefix cm-md-heading-prefix-1' }),
  2: Decoration.mark({ class: 'cm-md-marker cm-md-heading-prefix cm-md-heading-prefix-2' }),
  3: Decoration.mark({ class: 'cm-md-marker cm-md-heading-prefix cm-md-heading-prefix-3' }),
  4: Decoration.mark({ class: 'cm-md-marker cm-md-heading-prefix cm-md-heading-prefix-4' }),
};

const inlineStyleDecos: Record<string, Decoration> = {
  bold: Decoration.mark({ class: 'cm-inline-bold' }),
  italic: Decoration.mark({ class: 'cm-inline-italic' }),
  'bold-italic': Decoration.mark({ class: 'cm-inline-bold cm-inline-italic' }),
  underline: Decoration.mark({ class: 'cm-inline-underline' }),
  strike: Decoration.mark({ class: 'cm-inline-strike' }),
  code: Decoration.mark({ class: 'cm-inline-code' }),
  link: Decoration.mark({ class: 'cm-inline-link' }),
};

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
 * Keeping markers hidden on outer-edge clicks and non-empty drags guarantees typing next to
 * formatted words or dragging a highlight never jolts prose horizontally.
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

function emitInlineNodeDecorations(
  view: EditorView,
  nodes: InlineNode[],
  bodyBase: number,
  showRawAlways: boolean,
  entries: Range<Decoration>[]
): void {
  for (const node of nodes) {
    const tokenFrom = bodyBase + node.from;
    const tokenTo = bodyBase + node.to;
    const innerFrom = tokenFrom + node.openLen;
    const innerTo = tokenTo - node.closeLen;

    const markerDeco =
      showRawAlways || inlineTokenUnfolded(view, tokenFrom, tokenTo)
        ? visibleMarkerDeco
        : hiddenMarkerDeco;

    if (node.openLen > 0) {
      entries.push(markerDeco.range(tokenFrom, innerFrom));
    }
    if (innerTo > innerFrom) {
      const styleDeco = inlineStyleDecos[node.kind];
      if (styleDeco) {
        entries.push(styleDeco.range(innerFrom, innerTo));
      }
    }
    if (node.closeLen > 0) {
      entries.push(markerDeco.range(innerTo, tokenTo));
    }

    if (node.children && node.children.length > 0) {
      emitInlineNodeDecorations(view, node.children, bodyBase, showRawAlways, entries);
    }
  }
}

function getSentenceBounds(docText: string, cursor: number): [number, number] {
  let start = cursor;
  while (start > 0) {
    const ch = docText[start - 1];
    if (ch === '\n' || ch === '.' || ch === '!' || ch === '?') break;
    start--;
  }
  while (start < cursor && /\s/.test(docText[start])) start++;

  let end = cursor;
  while (end < docText.length) {
    const ch = docText[end];
    if (ch === '\n') break;
    if (ch === '.' || ch === '!' || ch === '?') {
      end++;
      break;
    }
    end++;
  }
  return [start, end];
}

function getParagraphLineBounds(state: EditorState, cursorLineNum: number): [number, number] {
  const totalLines = state.doc.lines;
  const cursorEmpty = state.doc.line(cursorLineNum).text.trim() === '';
  if (cursorEmpty) {
    const prevNonEmpty =
      cursorLineNum > 1 && state.doc.line(cursorLineNum - 1).text.trim() !== '';
    const nextEmptyOrEof =
      cursorLineNum === totalLines || state.doc.line(cursorLineNum + 1).text.trim() === '';
    // Single Enter at the end of a paragraph keeps that paragraph lit (just like iA Writer);
    // Double Enter or clicking a blank separator dims surrounding paragraphs.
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

function buildDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const { docKind, prefs, styleIssues, authorshipSpans } = state.field(cadenceConfigField);
  const showRawAlways = prefs.showMarkdownSyntax;
  const hasNonEmptySelection = state.selection.ranges.some((r) => !r.empty);

  const entries: Range<Decoration>[] = [];
  const doc = state.doc;
  const totalLines = doc.lines;

  // Compute focus bounds
  const mainHead = state.selection.main.head;
  const cursorLineNum = doc.lineAt(mainHead).number;
  const [paraStart, paraEnd] =
    prefs.focusMode === 'paragraph' ? getParagraphLineBounds(state, cursorLineNum) : [1, totalLines];

  const [sentStart, sentEnd] =
    prefs.focusMode === 'sentence' ? getSentenceBounds(doc.toString(), mainHead) : [0, doc.length];

  // Authorship line lookup
  const aiLines = new Set<number>();
  if (prefs.showAuthorship) {
    for (const span of authorshipSpans) {
      for (let l = span.startLine; l <= span.endLine; l++) aiLines.add(l);
    }
  }

  // Style check marks (apply across full document so scrolling is instant)
  if (prefs.styleCheck && styleIssues.length > 0) {
    for (const iss of styleIssues) {
      const from = Math.max(0, Math.min(doc.length, iss.startOffset));
      const to = Math.max(from, Math.min(doc.length, iss.endOffset));
      if (to > from) {
        entries.push(Decoration.mark({ class: 'syn-issue' }).range(from, to));
      }
    }
  }

  // Decorate visible viewport lines (plus generous margin via view.visibleRanges)
  const seenLines = new Set<number>();
  for (const { from: vFrom, to: vTo } of view.visibleRanges) {
    let pos = vFrom;
    while (pos <= vTo) {
      const line = doc.lineAt(pos);
      if (!seenLines.has(line.number)) {
        seenLines.add(line.number);
        const text = line.text;
        const trimmed = text.trim();
        const lineClasses: string[] = [];

        // Authorship gutter
        if (aiLines.has(line.number)) {
          lineClasses.push('has-ai-authorship');
        }

        // Focus mode line dimming
        if (prefs.focusMode === 'paragraph' && (line.number < paraStart || line.number > paraEnd)) {
          lineClasses.push('cm-line-dimmed');
        } else if (prefs.focusMode === 'sentence') {
          if (line.to < sentStart || line.from > sentEnd) {
            lineClasses.push('cm-line-dimmed');
          } else {
            if (sentStart > line.from) {
              entries.push(
                Decoration.mark({ class: 'focus-dim' }).range(line.from, Math.min(line.to, sentStart))
              );
            }
            if (sentEnd < line.to) {
              entries.push(
                Decoration.mark({ class: 'focus-dim' }).range(Math.max(line.from, sentEnd), line.to)
              );
            }
          }
        }

        // During drag selection, keep block prefixes (quotes/lists) stable so text never jumps under the pointer
        const lineActive =
          showRawAlways || (!hasNonEmptySelection && selectionTouches(view, line.from, line.to));
        let bodyStartInLine = 0;

        if (docKind === 'markdown' || docKind === 'av') {
          // Horizontal rule: --- or ***
          if (docKind === 'markdown' && /^(\s*)(-{3,}|\*{3,})\s*$/.test(text)) {
            lineClasses.push('cm-md-hr-line');
            if (!lineActive) {
              entries.push(hrDeco.range(line.from, line.to));
              bodyStartInLine = text.length;
            } else {
              entries.push(visibleMarkerDeco.range(line.from, line.to));
              bodyStartInLine = text.length;
            }
          }
          // Headings: #, ##, ###, ####
          else {
            const headingMatch = text.match(/^(#{1,4})(\s+)/);
            if (headingMatch) {
              const level = headingMatch[1].length;
              const prefixLen = headingMatch[0].length;
              lineClasses.push(`cm-md-h${level}`);
              if (lineActive) {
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
            // AV Cue line: [VISUAL: ...]
            else if (docKind === 'av' && AV_CUE_RE.test(trimmed)) {
              lineClasses.push('cm-av-cue-line');
            }
            // Blockquote: > ...
            else if (text.match(/^(\s*)(>\s?)/)) {
              const qMatch = text.match(/^(\s*)(>\s?)/)!;
              const markerFrom = line.from + qMatch[1].length;
              const markerTo = markerFrom + qMatch[2].length;
              lineClasses.push('cm-md-quote');
              if (lineActive) {
                entries.push(
                  (qMatch[1].length === 0 ? quotePrefixDeco : visibleMarkerDeco).range(
                    markerFrom,
                    markerTo
                  )
                );
              } else {
                entries.push(hiddenMarkerDeco.range(markerFrom, markerTo));
              }
              bodyStartInLine = qMatch[0].length;
            }
            // Unordered list: - item / * item / + item
            else if (text.match(/^(\s*)([-*+])(\s+)/)) {
              const listMatch = text.match(/^(\s*)([-*+])(\s+)/)!;
              const bulletFrom = line.from + listMatch[1].length;
              const bulletTo = bulletFrom + 1;
              lineClasses.push('cm-md-list-item');
              if (lineActive) {
                entries.push(listBulletDeco.range(bulletFrom, bulletTo));
              } else {
                entries.push(bulletDeco.range(bulletFrom, bulletTo));
              }
              bodyStartInLine = listMatch[0].length;
            }
            // Ordered list: 1. item
            else if (text.match(/^(\s*)(\d+\.)(\s+)/)) {
              const olMatch = text.match(/^(\s*)(\d+\.)(\s+)/)!;
              const numFrom = line.from + olMatch[1].length;
              const numTo = numFrom + olMatch[2].length;
              lineClasses.push('cm-md-list-item');
              entries.push(Decoration.mark({ class: 'cm-md-list-num' }).range(numFrom, numTo));
              bodyStartInLine = olMatch[0].length;
            }
          }
        } else if (docKind === 'fountain' && trimmed) {
          if (/^(Title|Credit|Author|Authors|Draft date|Date|Contact):/i.test(trimmed)) {
            lineClasses.push('cm-ft-meta');
          } else if (SCENE_HEADING_RE.test(trimmed) || (trimmed.startsWith('.') && trimmed.length > 1)) {
            lineClasses.push('cm-ft-scene');
          } else if (TRANSITION_RE.test(trimmed) || (trimmed.startsWith('>') && !trimmed.endsWith('<'))) {
            lineClasses.push('cm-ft-trans');
          } else if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
            lineClasses.push('cm-ft-paren');
          } else {
            const prevBlank = line.number === 1 || doc.line(line.number - 1).text.trim() === '';
            const nextNonBlank =
              line.number < totalLines && doc.line(line.number + 1).text.trim() !== '';
            if (
              prevBlank &&
              nextNonBlank &&
              trimmed.length <= 40 &&
              /[A-Z]/.test(trimmed) &&
              trimmed === trimmed.toUpperCase()
            ) {
              lineClasses.push('cm-ft-char');
            }
          }
        }

        if (lineClasses.length > 0) {
          entries.push(Decoration.line({ class: lineClasses.join(' ') }).range(line.from));
        }

        // Nested inline Markdown decorations on the remainder of the line
        if (bodyStartInLine < text.length) {
          const bodySlice = text.slice(bodyStartInLine);
          const bodyBase = line.from + bodyStartInLine;
          const inlineNodes = parseInlineMarkdown(bodySlice);
          emitInlineNodeDecorations(view, inlineNodes, bodyBase, showRawAlways, entries);

          // Fountain inline [[notes]]
          if (docKind === 'fountain') {
            for (const noteMatch of bodySlice.matchAll(/\[\[[^\]\n]+\]\]/g)) {
              const nFrom = bodyBase + (noteMatch.index ?? 0);
              const nTo = nFrom + noteMatch[0].length;
              entries.push(Decoration.mark({ class: 'cm-ft-note' }).range(nFrom, nTo));
            }
          }

          // Parts-of-Speech Syntax Highlighting
          if (prefs.syntaxHighlight) {
            for (const wordMatch of bodySlice.matchAll(/\b[A-Za-z']+\b/g)) {
              const word = wordMatch[0];
              const cls = classifyWord(word);
              if (cls !== 'plain') {
                const wFrom = bodyBase + (wordMatch.index ?? 0);
                entries.push(Decoration.mark({ class: `syn-${cls}` }).range(wFrom, wFrom + word.length));
              }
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

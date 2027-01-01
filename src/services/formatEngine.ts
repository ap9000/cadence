import type { DocKind } from '../types';
import {
  detectActiveFormats,
  toggleInlineStyleOnLine,
  type InlineStyleKey,
} from './inlineMarkdown';

export type FormatActionId =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'highlight'
  | 'code'
  | 'link'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'quote'
  | 'callout'
  | 'bullet-list'
  | 'numbered-list'
  | 'checklist'
  | 'code-block'
  | 'table'
  | 'divider'
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | 'clear-format'
  // Screenplay (.fountain)
  | 'ft-scene'
  | 'ft-character'
  | 'ft-parenthetical'
  | 'ft-transition'
  | 'ft-note'
  // Spoken AV Script (.av.md)
  | 'av-beat'
  | 'av-visual'
  | 'av-broll'
  | 'av-sfx'
  | 'av-gfx';

export interface FormatEditResult {
  value: string;
  selStart: number;
  selEnd: number;
}

export interface MinimalTextDiff {
  start: number;
  end: number;
  insert: string;
}

/**
 * Computes the smallest contiguous slice replacement turning `before` into `after`,
 * allowing native textarea undo (`⌘Z`) via `insertText` when supported.
 */
export function computeMinimalDiff(before: string, after: string): MinimalTextDiff {
  let start = 0;
  const minLen = Math.min(before.length, after.length);
  while (start < minLen && before[start] === after[start]) {
    start++;
  }
  let endBefore = before.length;
  let endAfter = after.length;
  while (
    endBefore > start &&
    endAfter > start &&
    before[endBefore - 1] === after[endAfter - 1]
  ) {
    endBefore--;
    endAfter--;
  }
  return {
    start,
    end: endBefore,
    insert: after.slice(start, endAfter),
  };
}

function getLineRange(value: string, start: number, end: number): [number, number] {
  const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  // If selection ends exactly at the start of a new line (and isn't collapsed), don't include that trailing line
  const effectiveEnd = end > start && value[end - 1] === '\n' ? end - 1 : end;
  const nextNl = value.indexOf('\n', effectiveEnd);
  const lineEnd = nextNl === -1 ? value.length : nextNl;
  return [lineStart, lineEnd];
}

function getWordBoundsAtCursor(value: string, pos: number): [number, number] | null {
  if (pos < 0 || pos > value.length) return null;
  const isWordChar = (ch: string | undefined) => !!ch && /[A-Za-z0-9'_'-]/.test(ch);
  if (!isWordChar(value[pos]) && !isWordChar(value[pos - 1])) return null;
  let s = pos;
  let e = pos;
  while (s > 0 && isWordChar(value[s - 1])) s--;
  while (e < value.length && isWordChar(value[e])) e++;
  return e > s ? [s, e] : null;
}

/**
 * Range-safe, nesting-safe inline formatting for Bold, Italic, Underline, and Strikethrough.
 * Never produces stray or cross-nested markers, handles partial overlaps and inside-span splits,
 * and preserves block prefixes (# , > , - , 1. ) on every line.
 */
function toggleRichInlineStyle(
  value: string,
  selStart: number,
  selEnd: number,
  style: InlineStyleKey
): FormatEditResult {
  const [blockStart, blockEnd] = getLineRange(value, selStart, selEnd);
  const block = value.slice(blockStart, blockEnd);

  // Single-line fast path
  if (!block.includes('\n')) {
    const res = toggleInlineStyleOnLine(
      block,
      selStart - blockStart,
      selEnd - blockStart,
      style
    );
    return {
      value: value.slice(0, blockStart) + res.lineText + value.slice(blockEnd),
      selStart: blockStart + res.selStart,
      selEnd: blockStart + res.selEnd,
    };
  }

  // Multi-line selection: determine uniform target state across all selected non-empty lines
  const lines = block.split('\n');
  let offset = blockStart;
  const segments: { line: string; fromInLine: number; toInLine: number; nonEmpty: boolean }[] = [];

  for (const line of lines) {
    const lineFrom = offset;
    const lineTo = offset + line.length;
    const fromInLine = Math.max(0, Math.min(line.length, selStart - lineFrom));
    const toInLine = Math.max(fromInLine, Math.min(line.length, selEnd - lineFrom));
    const slice = line.slice(fromInLine, toInLine);
    segments.push({
      line,
      fromInLine,
      toInLine,
      nonEmpty: slice.trim().length > 0,
    });
    offset = lineTo + 1;
  }

  const activeSegments = segments.filter((s) => s.nonEmpty);
  const allAlreadyActive =
    activeSegments.length > 0 &&
    activeSegments.every((seg) => {
      const f = detectActiveFormats(seg.line, seg.fromInLine, seg.toInLine);
      return f[style];
    });
  const forceValue = !allAlreadyActive;

  const outLines: string[] = [];
  let newSelStart = -1;
  let newSelEnd = -1;
  let runningOffset = blockStart;

  for (const seg of segments) {
    if (!seg.nonEmpty) {
      outLines.push(seg.line);
      runningOffset += seg.line.length + 1;
      continue;
    }
    const res = toggleInlineStyleOnLine(
      seg.line,
      seg.fromInLine,
      seg.toInLine,
      style,
      forceValue
    );
    if (newSelStart === -1) newSelStart = runningOffset + res.selStart;
    newSelEnd = runningOffset + res.selEnd;
    outLines.push(res.lineText);
    runningOffset += res.lineText.length + 1;
  }

  const nextBlock = outLines.join('\n');
  return {
    value: value.slice(0, blockStart) + nextBlock + value.slice(blockEnd),
    selStart: newSelStart === -1 ? selStart : newSelStart,
    selEnd: newSelEnd === -1 ? selEnd : newSelEnd,
  };
}

function toggleInlineWrap(
  value: string,
  selStart: number,
  selEnd: number,
  marker: string,
  disallowDoubleMarker = false
): FormatEditResult {
  const mLen = marker.length;
  let s = selStart;
  let e = selEnd;

  // If collapsed inside a word, toggle formatting on that word
  if (s === e) {
    const wordBounds = getWordBoundsAtCursor(value, s);
    if (wordBounds) {
      [s, e] = wordBounds;
    } else {
      const next = value.slice(0, s) + marker + marker + value.slice(e);
      return { value: next, selStart: s + mLen, selEnd: s + mLen };
    }
  } else {
    while (s < e && /\s/.test(value[s])) s++;
    while (e > s && /\s/.test(value[e - 1])) e--;
    if (s === e) {
      const next = value.slice(0, selStart) + marker + marker + value.slice(selStart);
      return { value: next, selStart: selStart + mLen, selEnd: selStart + mLen };
    }
    // If selection starts at a line start and includes a Markdown block prefix (e.g. "1. ", "- ", "- [ ] "),
    // keep the prefix outside the inline wrap so list structure never breaks!
    const atLineStart = s === 0 || value[s - 1] === '\n';
    if (atLineStart && !value.slice(s, e).includes('\n')) {
      const prefixMatch = value
        .slice(s, e)
        .match(/^(\s*(?:\d+\.\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|>\s+|#{1,6}\s+))(.+)$/);
      if (prefixMatch && prefixMatch[2].trim().length > 0) {
        s += prefixMatch[1].length;
      }
    }
  }

  const selected = value.slice(s, e);

  if (selected.includes('\n')) {
    const parts = selected.split('\n');
    const splitLinePrefix = (line: string) => {
      const m = line.match(
        /^(\s*(?:\d+\.\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|>\s+|#{1,6}\s+)?)(.*)$/
      );
      const lead = m ? m[1] : '';
      const rest = m ? m[2] : line;
      const trailWs = rest.match(/\s*$/)?.[0] ?? '';
      const core = rest.slice(0, rest.length - trailWs.length);
      return { lead, core, trailWs };
    };
    const nonEmpty = parts.map(splitLinePrefix).filter((p) => p.core.length > 0);
    const allWrapped =
      nonEmpty.length > 0 &&
      nonEmpty.every(({ core }) => {
        return (
          core.length >= mLen * 2 &&
          core.startsWith(marker) &&
          core.endsWith(marker) &&
          !(disallowDoubleMarker && core.startsWith(marker + marker) && core.endsWith(marker + marker))
        );
      });

    const transformed = parts.map((line) => {
      const { lead, core, trailWs } = splitLinePrefix(line);
      if (!core) return line;
      if (allWrapped) {
        return lead + core.slice(mLen, core.length - mLen) + trailWs;
      }
      return lead + marker + core + marker + trailWs;
    });

    const nextChunk = transformed.join('\n');
    const next = value.slice(0, s) + nextChunk + value.slice(e);
    return { value: next, selStart: s, selEnd: s + nextChunk.length };
  }

  const before = value.slice(Math.max(0, s - mLen), s);
  const after = value.slice(e, e + mLen);
  const isDoubleCollision =
    disallowDoubleMarker &&
    ((s - mLen - 1 >= 0 && value[s - mLen - 1] === marker) ||
      (e + mLen < value.length && value[e + mLen] === marker));

  if (before === marker && after === marker && !isDoubleCollision) {
    const next = value.slice(0, s - mLen) + selected + value.slice(e + mLen);
    return { value: next, selStart: s - mLen, selEnd: e - mLen };
  }

  if (
    selected.length >= mLen * 2 &&
    selected.startsWith(marker) &&
    selected.endsWith(marker) &&
    !(disallowDoubleMarker && selected.startsWith(marker + marker) && selected.endsWith(marker + marker))
  ) {
    const inner = selected.slice(mLen, selected.length - mLen);
    const next = value.slice(0, s) + inner + value.slice(e);
    return { value: next, selStart: s, selEnd: s + inner.length };
  }

  const next = value.slice(0, s) + marker + selected + marker + value.slice(e);
  return { value: next, selStart: s + mLen, selEnd: e + mLen };
}

/**
 * Smart heading toggle:
 * - Applying H2 to an H1 (`# Title`) replaces `# ` with `## `.
 * - Re-applying H2 to an H2 (`## Title`) removes `## ` back to plain body text.
 * - Applying H2 to plain body text prepends `## `.
 */
export function toggleHeading(
  value: string,
  selStart: number,
  selEnd: number,
  level: 1 | 2 | 3 | 4 | 5 | 6
): FormatEditResult {
  const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);
  const targetPrefix = `${'#'.repeat(level)} `;
  const lines = block.split('\n');
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  const checkLines = nonEmpty.length > 0 ? nonEmpty : lines;

  const allAlreadyLevel = checkLines.every((l) => l.startsWith(targetPrefix));
  const transformed = lines.map((line) => {
    if (lines.length > 1 && line.trim().length === 0) return line;
    const stripped = line.replace(/^#{1,6}\s+/, '');
    if (allAlreadyLevel) return stripped;
    return targetPrefix + stripped;
  });

  const nextBlock = transformed.join('\n');
  const next = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
  const delta = nextBlock.length - block.length;
  return {
    value: next,
    selStart: selStart === selEnd ? Math.max(lineStart, selStart + delta) : lineStart,
    selEnd: selStart === selEnd ? Math.max(lineStart, selEnd + delta) : lineStart + nextBlock.length,
  };
}

function toggleLinePrefix(
  value: string,
  selStart: number,
  selEnd: number,
  prefix: string,
  matchRe: RegExp
): FormatEditResult {
  const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const nonEmptyLines = lines.filter((l) => l.trim().length > 0);
  const shouldRemove =
    nonEmptyLines.length > 0 && nonEmptyLines.every((l) => matchRe.test(l));

  const transformed = lines.map((line) => {
    if (shouldRemove) return line.replace(matchRe, '');
    if (line.trim().length === 0 && lines.length > 1) return line;
    return prefix + line.replace(matchRe, '');
  });

  const nextBlock = transformed.join('\n');
  const next = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
  const delta = nextBlock.length - block.length;
  return {
    value: next,
    selStart: selStart === selEnd ? Math.max(lineStart, selStart + delta) : lineStart,
    selEnd: selStart === selEnd ? Math.max(lineStart, selEnd + delta) : lineStart + nextBlock.length,
  };
}

function listIndentWidth(ws: string): number {
  let w = 0;
  for (const ch of ws) w += ch === '\t' ? 2 : 1;
  return w;
}

interface ParsedOrderedLine {
  indent: string;
  indentW: number;
  leadMarker: string;
  num: number;
  numStr: string;
  rest: string;
}

/**
 * Matches standard Markdown ordered items (`1. Item`), bolded numbered items
 * (`**1. Item**`, `**1.Item**`, `**1.** Item`), and tight numbered items (`2.CSGO`
 * where a letter follows the dot) while never matching decimals like `3.14`.
 */
function parseOrderedLine(line: string): ParsedOrderedLine | null {
  const plain = line.match(/^(\s*)(\d+)(\.(?:\s+.*|[A-Za-z].*))$/);
  if (plain) {
    return {
      indent: plain[1],
      indentW: listIndentWidth(plain[1]),
      leadMarker: '',
      num: Number(plain[2]),
      numStr: plain[2],
      rest: plain[3],
    };
  }
  const bolded = line.match(/^(\s*)(\*\*|__)(\d+)(\.(?:(?:\*\*|__)(?:\s+.*|[A-Za-z].*)|\s+.*|[A-Za-z].*))$/);
  if (bolded) {
    return {
      indent: bolded[1],
      indentW: listIndentWidth(bolded[1]),
      leadMarker: bolded[2],
      num: Number(bolded[3]),
      numStr: bolded[3],
      rest: bolded[4],
    };
  }
  return null;
}

const SECTION_BREAK_LINE_RE = /^\s*(?:#{1,6}\s+|(?:---+|\*\*\*+|___+)\s*$|```|~~~)/;

function isSectionListMemberLine(line: string): boolean {
  if (SECTION_BREAK_LINE_RE.test(line)) return false;
  return (
    parseOrderedLine(line) !== null ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s{2,}\S/.test(line)
  );
}

/**
 * Finds the section-level list block bounds around 0-indexed `pivot`.
 * Allows sub-bullets, indented continuations, and single blank lines between
 * loose list items; stops cleanly at headings, horizontal rules, code fences,
 * plain unindented prose, or 2+ consecutive blank lines.
 */
function findSectionListBounds(lines: string[], pivot: number): [number, number] | null {
  if (lines.length === 0) return null;
  let anchor = pivot;
  // If pivot itself is blank or plain text right after a list (e.g. toggling numbered list),
  // allow caller to pass pivot directly; if pivot isn't a list member, scan neighbors within 1 blank line.
  if (!isSectionListMemberLine(lines[anchor])) {
    if (anchor > 0 && isSectionListMemberLine(lines[anchor - 1])) {
      anchor = anchor - 1;
    } else if (
      anchor > 1 &&
      lines[anchor - 1].trim() === '' &&
      isSectionListMemberLine(lines[anchor - 2])
    ) {
      anchor = anchor - 2;
    } else if (anchor + 1 < lines.length && isSectionListMemberLine(lines[anchor + 1])) {
      anchor = anchor + 1;
    } else {
      return null;
    }
  }

  let start = anchor;
  let blankRun = 0;
  for (let i = anchor - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.trim() === '') {
      blankRun++;
      if (blankRun >= 2) break;
      continue;
    }
    if (isSectionListMemberLine(line)) {
      start = i;
      blankRun = 0;
    } else {
      break;
    }
  }

  let end = anchor;
  blankRun = 0;
  for (let i = anchor + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') {
      blankRun++;
      if (blankRun >= 2) break;
      continue;
    }
    if (isSectionListMemberLine(line)) {
      end = i;
      blankRun = 0;
    } else {
      break;
    }
  }

  return [start, end];
}

/**
 * Looks upward within the current section (stopping at headings, dividers, prose, or 2+ blank lines)
 * for the most recent ordered list number at `targetIndentW`, returning `prev + 1` (or `1` if none).
 */
export function findNextOrderedNumberInSection(
  lines: string[],
  beforeLineIdx: number,
  targetIndentW: number
): number {
  let blankRun = 0;
  for (let i = beforeLineIdx - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.trim() === '') {
      blankRun++;
      if (blankRun >= 2) break;
      continue;
    }
    blankRun = 0;
    if (SECTION_BREAK_LINE_RE.test(line)) break;

    const ol = parseOrderedLine(line);
    if (ol) {
      if (ol.indentW === targetIndentW) {
        return ol.num + 1;
      }
      if (ol.indentW < targetIndentW) {
        // Reached parent item above our indent level -> new nested sublist starts at 1
        return 1;
      }
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line) || /^\s{2,}\S/.test(line)) {
      // Detail bullets or indented continuations inside the section do NOT reset parent numbering
      continue;
    }

    // Unindented plain prose breaks the list block
    break;
  }
  return 1;
}

function toggleNumberedList(value: string, selStart: number, selEnd: number): FormatEditResult {
  const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);
  const blockLines = block.split('\n');
  const numRe = /^(\s*)\d+\.\s+/;
  const nonEmpty = blockLines.filter((l) => l.trim().length > 0);
  const shouldRemove = nonEmpty.length > 0 && nonEmpty.every((l) => numRe.test(l));

  const allLinesBefore = value.slice(0, lineStart).split('\n');
  const firstLineIdx = lineStart === 0 ? 0 : allLinesBefore.length - 1;
  const fullLines = value.split('\n');

  const firstIndent = blockLines[0]?.match(/^(\s*)/)?.[1] ?? '';
  let counter = shouldRemove
    ? 1
    : findNextOrderedNumberInSection(fullLines, firstLineIdx, listIndentWidth(firstIndent));

  const transformed = blockLines.map((line) => {
    if (shouldRemove) return line.replace(numRe, '$1');
    if (line.trim().length === 0 && blockLines.length > 1) return line;
    const indent = line.match(/^(\s*)/)?.[1] ?? '';
    const stripped = line
      .slice(indent.length)
      .replace(/^\d+\.\s+/, '')
      .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
      .replace(/^[-*+]\s+/, '');
    return `${indent}${counter++}. ${stripped}`;
  });

  const nextBlock = transformed.join('\n');
  const rawNext = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
  const delta = nextBlock.length - block.length;
  const rawSelStart = selStart === selEnd ? Math.max(lineStart, selStart + delta) : lineStart;
  const rawSelEnd =
    selStart === selEnd ? Math.max(lineStart, selEnd + delta) : lineStart + nextBlock.length;

  return renumberOrderedListsWithSelection(rawNext, firstLineIdx + 1, rawSelStart, rawSelEnd);
}

function insertTemplateBlock(
  value: string,
  selStart: number,
  selEnd: number,
  prefix: string,
  placeholder: string,
  suffix: string,
  ensureOwnLine = false
): FormatEditResult {
  const selected = value.slice(selStart, selEnd);
  const inner = selected || placeholder;
  let lead = '';
  if (ensureOwnLine && selStart > 0 && value[selStart - 1] !== '\n') {
    lead = '\n\n';
  }
  const inserted = `${lead}${prefix}${inner}${suffix}`;
  const next = value.slice(0, selStart) + inserted + value.slice(selEnd);
  const innerStart = selStart + lead.length + prefix.length;
  return {
    value: next,
    selStart: innerStart,
    selEnd: innerStart + inner.length,
  };
}

/**
 * Automatically renumbers the section-scoped ordered list block surrounding 1-indexed `lineNum`,
 * preserving independent numbering per indentation level and seamlessly spanning detail bullets
 * and single blank lines between loose numbered items (stopping at headings, dividers, code fences,
 * plain prose, or 2+ blank lines).
 */
export function renumberOrderedListsAround(text: string, lineNum: number): string {
  return renumberOrderedListsWithSelection(text, lineNum, 0, 0).value;
}

/**
 * Same as `renumberOrderedListsAround`, while shifting `[selStart, selEnd]` accurately
 * whenever digit widths change (e.g. `9.` -> `10.` or `1.` -> `2.`).
 */
export function renumberOrderedListsWithSelection(
  text: string,
  lineNum: number,
  selStart: number,
  selEnd: number
): FormatEditResult {
  const lines = text.split('\n');
  if (lines.length === 0) return { value: text, selStart, selEnd };
  const pivot = Math.max(0, Math.min(lines.length - 1, lineNum - 1));
  const bounds = findSectionListBounds(lines, pivot);
  if (!bounds) return { value: text, selStart, selEnd };

  const [start, end] = bounds;
  const counters = new Map<number, number>();
  let changed = false;
  let nextSelStart = selStart;
  let nextSelEnd = selEnd;

  // Precompute original line start offsets so we can shift selStart/selEnd accurately
  const lineOffsets: number[] = new Array(lines.length);
  let running = 0;
  for (let i = 0; i < lines.length; i++) {
    lineOffsets[i] = running;
    running += lines[i].length + 1;
  }

  let cumulativeShift = 0;
  for (let i = start; i <= end; i++) {
    const ol = parseOrderedLine(lines[i]);
    if (ol) {
      for (const k of counters.keys()) {
        if (k > ol.indentW) counters.delete(k);
      }
      const hasCounter = counters.has(ol.indentW);
      const nextNum =
        !hasCounter && ol.indentW === 0 && i < pivot && ol.num > 1
          ? ol.num
          : (counters.get(ol.indentW) ?? 0) + 1;
      counters.set(ol.indentW, nextNum);
      const nextNumStr = String(nextNum);
      if (nextNumStr !== ol.numStr) {
        const updated = `${ol.indent}${ol.leadMarker}${nextNumStr}${ol.rest}`;
        const numEndOrig =
          lineOffsets[i] + ol.indent.length + ol.leadMarker.length + ol.numStr.length;
        const delta = nextNumStr.length - ol.numStr.length;
        lines[i] = updated;
        changed = true;
        if (delta !== 0) {
          if (selStart >= numEndOrig) nextSelStart += delta;
          if (selEnd >= numEndOrig) nextSelEnd += delta;
          cumulativeShift += delta;
        }
      }
      continue;
    }

    // Sub-bullets reset deeper nested ordered sublists only (> bullet indent),
    // NOT same-level or parent ordered items (e.g. `1. Show` -> `- Maker:` -> `2. Show`).
    const ulMatch = lines[i].match(/^(\s*)[-*+]\s+/);
    if (ulMatch) {
      const ind = listIndentWidth(ulMatch[1]);
      for (const k of counters.keys()) {
        if (k > ind) counters.delete(k);
      }
    }
  }

  void cumulativeShift;
  if (!changed) return { value: text, selStart, selEnd };
  const nextValue = lines.join('\n');
  return {
    value: nextValue,
    selStart: Math.max(0, Math.min(nextValue.length, nextSelStart)),
    selEnd: Math.max(0, Math.min(nextValue.length, nextSelEnd)),
  };
}

/**
 * Moves the line(s) covered by `[selStart, selEnd]` up by one line (`Opt+Up`),
 * keeping the exact relative selection/caret offset intact and auto-renumbering ordered lists.
 */
export function moveLinesUp(
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult | null {
  const [blockStart, blockEnd] = getLineRange(value, selStart, selEnd);
  if (blockStart === 0) return null;

  const prevLineEnd = blockStart - 1; // index of '\n' before block
  const prevLineStart = value.lastIndexOf('\n', Math.max(0, prevLineEnd - 1)) + 1;
  const prevLine = value.slice(prevLineStart, prevLineEnd);
  const block = value.slice(blockStart, blockEnd);

  const next =
    value.slice(0, prevLineStart) +
    block +
    '\n' +
    prevLine +
    value.slice(blockEnd);

  const shift = prevLine.length + 1;
  const nextSelStart = selStart - shift;
  const nextSelEnd = selEnd - shift;
  if (parseOrderedLine(block.split('\n')[0] ?? '') || parseOrderedLine(prevLine)) {
    const lineNum = next.slice(0, nextSelStart).split('\n').length;
    return renumberOrderedListsWithSelection(next, lineNum, nextSelStart, nextSelEnd);
  }
  return {
    value: next,
    selStart: nextSelStart,
    selEnd: nextSelEnd,
  };
}

/**
 * Moves the line(s) covered by `[selStart, selEnd]` down by one line (`Opt+Down`),
 * keeping the exact relative selection/caret offset intact and auto-renumbering ordered lists.
 */
export function moveLinesDown(
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult | null {
  const [blockStart, blockEnd] = getLineRange(value, selStart, selEnd);
  if (blockEnd >= value.length) return null;

  const nextLineStart = blockEnd + 1;
  const nextNl = value.indexOf('\n', nextLineStart);
  const nextLineEnd = nextNl === -1 ? value.length : nextNl;
  const nextLine = value.slice(nextLineStart, nextLineEnd);
  const block = value.slice(blockStart, blockEnd);

  const next =
    value.slice(0, blockStart) +
    nextLine +
    '\n' +
    block +
    value.slice(nextLineEnd);

  const shift = nextLine.length + 1;
  const nextSelStart = selStart + shift;
  const nextSelEnd = selEnd + shift;
  if (parseOrderedLine(block.split('\n')[0] ?? '') || parseOrderedLine(nextLine)) {
    const lineNum = next.slice(0, nextSelStart).split('\n').length;
    return renumberOrderedListsWithSelection(next, lineNum, nextSelStart, nextSelEnd);
  }
  return {
    value: next,
    selStart: nextSelStart,
    selEnd: nextSelEnd,
  };
}

/**
 * Smart URL paste over selection: when clipboard text matches `^https?://\S+$`
 * and there is a non-empty selection, wraps the selected text as `[selected](url)`.
 */
export function handleSmartPaste(
  pastedText: string,
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult | null {
  if (selStart === selEnd) return null;
  const url = pastedText.trim();
  if (!/^https?:\/\/\S+$/i.test(url)) return null;

  const selected = value.slice(selStart, selEnd);
  if (!selected.trim()) return null;

  // Preserve leading/trailing whitespace outside the link brackets
  const leadWs = selected.match(/^\s*/)?.[0] ?? '';
  const trailWs = selected.match(/\s*$/)?.[0] ?? '';
  const core = selected.slice(leadWs.length, selected.length - trailWs.length);
  if (!core || core.includes('\n')) return null;

  const linkMd = `[${core}](${url})`;
  const inserted = `${leadWs}${linkMd}${trailWs}`;
  const next = value.slice(0, selStart) + inserted + value.slice(selEnd);
  const caretEnd = selStart + leadWs.length + linkMd.length;

  return {
    value: next,
    selStart: caretEnd,
    selEnd: caretEnd,
  };
}

export function applyFormatAction(
  action: FormatActionId,
  value: string,
  selStart: number,
  selEnd: number,
  _docKind: DocKind
): FormatEditResult {
  switch (action) {
    case 'bold':
      return toggleRichInlineStyle(value, selStart, selEnd, 'bold');
    case 'italic':
      return toggleRichInlineStyle(value, selStart, selEnd, 'italic');
    case 'underline':
      return toggleRichInlineStyle(value, selStart, selEnd, 'underline');
    case 'strike':
      return toggleRichInlineStyle(value, selStart, selEnd, 'strike');
    case 'highlight':
      return toggleInlineWrap(value, selStart, selEnd, '==');
    case 'code':
      return toggleInlineWrap(value, selStart, selEnd, '`');
    case 'link': {
      const selected = value.slice(selStart, selEnd);
      if (selected) {
        const isUrl = /^https?:\/\//i.test(selected.trim());
        if (isUrl) {
          const inserted = `[link text](${selected.trim()})`;
          return {
            value: value.slice(0, selStart) + inserted + value.slice(selEnd),
            selStart: selStart + 1,
            selEnd: selStart + 10,
          };
        }
        const inserted = `[${selected}](https://)`;
        const urlStart = selStart + selected.length + 3;
        return {
          value: value.slice(0, selStart) + inserted + value.slice(selEnd),
          selStart: urlStart,
          selEnd: urlStart + 8,
        };
      }
      const inserted = `[link text](https://)`;
      return {
        value: value.slice(0, selStart) + inserted + value.slice(selEnd),
        selStart: selStart + 1,
        selEnd: selStart + 10,
      };
    }
    case 'h1':
      return toggleHeading(value, selStart, selEnd, 1);
    case 'h2':
      return toggleHeading(value, selStart, selEnd, 2);
    case 'h3':
      return toggleHeading(value, selStart, selEnd, 3);
    case 'quote':
      return toggleLinePrefix(value, selStart, selEnd, '> ', /^>\s?/);
    case 'callout': {
      const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
      const block = value.slice(lineStart, lineEnd);
      const lines = block.split('\n');
      const isCallout = /^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(lines[0] || '');
      let nextBlock: string;
      if (isCallout) {
        nextBlock = lines
          .map((l, idx) =>
            idx === 0
              ? l.replace(/^\s*>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i, '')
              : l.replace(/^\s*>\s?/, '')
          )
          .filter((l, idx, arr) => !(idx === 0 && l.trim() === '' && arr.length > 1))
          .join('\n');
      } else if (block.trim() === '') {
        nextBlock = '> [!NOTE]\n> ';
      } else {
        const bodyLines = lines.map((l) => `> ${l.replace(/^\s*>\s?/, '')}`).join('\n');
        nextBlock = `> [!NOTE]\n${bodyLines}`;
      }
      const next = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
      const pos = lineStart + nextBlock.length;
      return { value: next, selStart: pos, selEnd: pos };
    }
    case 'bullet-list':
      return toggleLinePrefix(
        value,
        selStart,
        selEnd,
        '- ',
        /^(?:[-*+]\s+\[[ xX]\]\s+|\d+\.\s+|[-*+]\s+)/
      );
    case 'numbered-list':
      return toggleNumberedList(value, selStart, selEnd);
    case 'checklist': {
      const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
      const block = value.slice(lineStart, lineEnd);
      const lines = block.split('\n');
      const taskRe = /^(\s*)(?:[-*+]\s+\[[ xX]\]\s+|\[[ xX]\]\s+)/;
      const otherListRe = /^(\s*)(?:[-*+]\s+|\d+\.\s+)/;
      const nonEmpty = lines.filter((l) => l.trim().length > 0);
      const shouldRemove = nonEmpty.length > 0 && nonEmpty.every((l) => taskRe.test(l));
      const transformed = lines.map((line) => {
        if (shouldRemove) return line.replace(taskRe, '$1');
        if (line.trim().length === 0 && lines.length > 1) return line;
        if (taskRe.test(line)) return line;
        if (otherListRe.test(line)) return line.replace(otherListRe, '$1- [ ] ');
        const indentMatch = line.match(/^(\s*)/);
        const indent = indentMatch ? indentMatch[1] : '';
        return `${indent}- [ ] ${line.slice(indent.length)}`;
      });
      const nextBlock = transformed.join('\n');
      const next = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
      const delta = nextBlock.length - block.length;
      return {
        value: next,
        selStart: selStart === selEnd ? Math.max(lineStart, selStart + delta) : lineStart,
        selEnd:
          selStart === selEnd ? Math.max(lineStart, selEnd + delta) : lineStart + nextBlock.length,
      };
    }
    case 'code-block': {
      const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
      const block = value.slice(lineStart, lineEnd);
      const trimmed = block.trim();
      let nextBlock: string;
      let cursorOffset: number;
      if (trimmed.startsWith('```') && trimmed.endsWith('```') && trimmed.includes('\n')) {
        const innerLines = trimmed.split('\n').slice(1, -1);
        nextBlock = innerLines.join('\n');
        cursorOffset = nextBlock.length;
      } else {
        const inner = block.trim().length > 0 ? block : '';
        nextBlock = `\`\`\`\n${inner}\n\`\`\``;
        cursorOffset = 4 + inner.length;
      }
      const next = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
      return {
        value: next,
        selStart: lineStart + cursorOffset,
        selEnd: lineStart + cursorOffset,
      };
    }
    case 'table': {
      const lead =
        selStart > 0 && value[selStart - 1] !== '\n'
          ? '\n\n'
          : selStart > 1 && value[selStart - 2] !== '\n'
            ? '\n'
            : '';
      const snippet = `| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n| Cell | Cell | Cell |\n`;
      const inserted = `${lead}${snippet}`;
      const next = value.slice(0, selStart) + inserted + value.slice(selEnd);
      const startCol = selStart + lead.length + 2;
      return { value: next, selStart: startCol, selEnd: startCol + 8 };
    }
    case 'align-left':
    case 'align-center':
    case 'align-right': {
      const targetAlign =
        action === 'align-center' ? 'center' : action === 'align-right' ? 'right' : 'left';
      const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
      const block = value.slice(lineStart, lineEnd);
      const alignWrapRe =
        /^(\s*)<(?:p|div)\s+align=["'](left|center|right)["']\s*>([\s\S]*)<\/(?:p|div)>(\s*)$/i;
      const lines = block.split('\n');
      const transformed = lines.map((line) => {
        if (line.trim().length === 0) return line;
        const m = line.match(alignWrapRe);
        const core = m ? m[3] : line.trim();
        const existingAlign = m ? m[2].toLowerCase() : 'left';
        if (targetAlign === 'left' || existingAlign === targetAlign) {
          return core;
        }
        return `<p align="${targetAlign}">${core}</p>`;
      });
      const nextBlock = transformed.join('\n');
      const next = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
      return {
        value: next,
        selStart: lineStart,
        selEnd: lineStart + nextBlock.length,
      };
    }
    case 'clear-format': {
      const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
      const useBlock = selStart === selEnd;
      const from = useBlock ? lineStart : selStart;
      const to = useBlock ? lineEnd : selEnd;
      const raw = value.slice(from, to);
      const cleaned = raw
        .replace(/^(\s*)<(?:p|div)\s+align=["'](?:left|center|right)["']\s*>([\s\S]*)<\/(?:p|div)>(\s*)$/gim, '$1$2$3')
        .replace(/<u>([\s\S]*?)<\/u>/gi, '$1')
        .replace(/\*\*\*([\s\S]*?)\*\*\*/g, '$1')
        .replace(/\*\*([\s\S]*?)\*\*/g, '$1')
        .replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1$2')
        .replace(/~~([\s\S]*?)~~/g, '$1')
        .replace(/==([\s\S]*?)==/g, '$1')
        .replace(/`([^`\n]+?)`/g, '$1');
      const next = value.slice(0, from) + cleaned + value.slice(to);
      return {
        value: next,
        selStart: from,
        selEnd: from + cleaned.length,
      };
    }
    case 'divider': {
      const lead =
        selStart > 0 && value[selStart - 1] !== '\n'
          ? '\n\n'
          : selStart > 1 && value[selStart - 2] !== '\n'
            ? '\n'
            : '';
      const trail = selEnd < value.length && value[selEnd] !== '\n' ? '\n\n' : '\n';
      const inserted = `${lead}---${trail}`;
      const next = value.slice(0, selStart) + inserted + value.slice(selEnd);
      const pos = selStart + inserted.length;
      return { value: next, selStart: pos, selEnd: pos };
    }

    // Screenplay (.fountain) helpers
    case 'ft-scene': {
      const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
      const line = value.slice(lineStart, lineEnd).trim();
      if (line && !/^(INT\.|EXT\.|INT\.\/EXT\.)/i.test(line)) {
        const nextLine = `INT. ${line.toUpperCase()}`;
        const next = value.slice(0, lineStart) + nextLine + value.slice(lineEnd);
        const pos = lineStart + nextLine.length;
        return { value: next, selStart: pos, selEnd: pos };
      }
      return insertTemplateBlock(value, selStart, selEnd, 'INT. ', 'LOCATION - NIGHT', '', true);
    }
    case 'ft-character': {
      const selected = value.slice(selStart, selEnd);
      if (selected) {
        const upper = selected.toUpperCase();
        const next = value.slice(0, selStart) + upper + value.slice(selEnd);
        return { value: next, selStart, selEnd: selStart + upper.length };
      }
      return insertTemplateBlock(value, selStart, selEnd, '', 'CHARACTER', '\n', true);
    }
    case 'ft-parenthetical':
      return insertTemplateBlock(value, selStart, selEnd, '(', 'beat', ')', false);
    case 'ft-transition':
      return insertTemplateBlock(value, selStart, selEnd, '', 'CUT TO:', '', true);
    case 'ft-note': {
      const selected = value.slice(selStart, selEnd);
      if (selected.startsWith('[[') && selected.endsWith(']]') && selected.length >= 4) {
        const inner = selected.slice(2, -2);
        return {
          value: value.slice(0, selStart) + inner + value.slice(selEnd),
          selStart,
          selEnd: selStart + inner.length,
        };
      }
      return insertTemplateBlock(value, selStart, selEnd, '[[', 'Note', ']]', false);
    }

    // Spoken AV Script (.av.md) helpers
    case 'av-beat':
      return insertTemplateBlock(value, selStart, selEnd, '## ', '01 — Beat Title', '\n\n', true);
    case 'av-visual':
      return insertTemplateBlock(value, selStart, selEnd, '[VISUAL: ', 'Describe the shot', ']', true);
    case 'av-broll':
      return insertTemplateBlock(value, selStart, selEnd, '[B-ROLL: ', 'Describe cutaway footage', ']', true);
    case 'av-sfx':
      return insertTemplateBlock(value, selStart, selEnd, '[SFX: ', 'Sound cue', ']', true);
    case 'av-gfx':
      return insertTemplateBlock(value, selStart, selEnd, '[GFX: ', 'On-screen text or graphic', ']', true);
  }
}

/**
 * Finds the list style of the nearest enclosing list item at `targetIndentW` above `beforeLineIdx`.
 */
function findParentListPrefixAtIndent(
  lines: string[],
  beforeLineIdx: number,
  targetIndent: string
): string | null {
  const targetW = listIndentWidth(targetIndent);
  let blankRun = 0;
  for (let i = beforeLineIdx - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.trim() === '') {
      blankRun++;
      if (blankRun >= 2) break;
      continue;
    }
    blankRun = 0;
    if (SECTION_BREAK_LINE_RE.test(line)) break;

    const ol = parseOrderedLine(line);
    if (ol) {
      if (ol.indentW === targetW) {
        return `${targetIndent}${ol.num + 1}. `;
      }
      if (ol.indentW < targetW) return null;
      continue;
    }
    const task = line.match(/^(\s*)([-*+])\s+\[[ xX]\]\s+/);
    if (task) {
      const w = listIndentWidth(task[1]);
      if (w === targetW) return `${targetIndent}${task[2]} [ ] `;
      if (w < targetW) return null;
      continue;
    }
    const ul = line.match(/^(\s*)([-*+])\s+/);
    if (ul) {
      const w = listIndentWidth(ul[1]);
      if (w === targetW) return `${targetIndent}${ul[2]} `;
      if (w < targetW) return null;
      continue;
    }
    if (/^\s{2,}\S/.test(line)) continue;
    break;
  }
  return null;
}

/**
 * Smart List & Blockquote continuation on Enter (Obsidian/Bear-style):
 * - Non-empty list item: continues with same bullet, checkbox, or next sequential number + section renumber.
 * - Empty INDENTED list item: outdents one level (and adopts parent list style, e.g. `2. ` under `1. `).
 * - Empty TOP-LEVEL list item: exits the list cleanly (and renumbers following ordered items).
 * Returns null if default Enter behavior should run.
 */
export function handleSmartEnter(
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult | null {
  if (selStart !== selEnd) return null;
  const lineStart = value.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const lineEndIdx = value.indexOf('\n', selStart);
  const fullLineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
  const lineUpToCaret = value.slice(lineStart, selStart);
  const restAfterCaret = value.slice(selStart, fullLineEnd);
  const curLineIdx = lineStart === 0 ? 0 : value.slice(0, lineStart).split('\n').length - 1;

  const outdentEmptyListLine = (indent: string, fallbackPrefix: string): FormatEditResult => {
    const outdentedIndent = indent.startsWith('\t')
      ? indent.slice(1)
      : indent.length >= 2
        ? indent.slice(2)
        : '';
    const allLines = value.split('\n');
    const parentPrefix =
      findParentListPrefixAtIndent(allLines, curLineIdx, outdentedIndent) ??
      `${outdentedIndent}${fallbackPrefix}`;
    const rawNext = value.slice(0, lineStart) + parentPrefix + value.slice(selStart);
    const pos = lineStart + parentPrefix.length;
    return renumberOrderedListsWithSelection(rawNext, curLineIdx + 1, pos, pos);
  };

  // Ordered list: "  1. item"
  const orderedMatch = lineUpToCaret.match(/^(\s*)(\d+)\.\s+(.*)$/);
  if (orderedMatch) {
    const [, indent, numStr, body] = orderedMatch;
    if (body.trim() === '' && restAfterCaret.trim() === '') {
      if (indent.length > 0) {
        return outdentEmptyListLine(indent, '1. ');
      }
      // Exit top-level ordered list cleanly and renumber following items
      const rawNext = value.slice(0, lineStart) + value.slice(selStart);
      return renumberOrderedListsWithSelection(rawNext, curLineIdx + 1, lineStart, lineStart);
    }
    const nextPrefix = `\n${indent}${Number(numStr) + 1}. `;
    const rawNext = value.slice(0, selStart) + nextPrefix + value.slice(selEnd);
    const pos = selStart + nextPrefix.length;
    const lineNum = rawNext.slice(0, pos).split('\n').length;
    return renumberOrderedListsWithSelection(rawNext, lineNum, pos, pos);
  }

  // Task list: "  - [ ] item", "  - [x] item", or bare "  [ ] item" / "[x] item"
  const taskMatch = lineUpToCaret.match(/^(\s*)(?:([-*+])\s+)?\[[ xX]\]\s+(.*)$/);
  if (taskMatch) {
    const indent = taskMatch[1];
    const bullet = taskMatch[2] || '-';
    const body = taskMatch[3];
    if (body.trim() === '' && restAfterCaret.trim() === '') {
      if (indent.length > 0) {
        return outdentEmptyListLine(indent, `${bullet} [ ] `);
      }
      const next = value.slice(0, lineStart) + value.slice(selStart);
      return { value: next, selStart: lineStart, selEnd: lineStart };
    }
    const nextPrefix = `\n${indent}${bullet} [ ] `;
    const next = value.slice(0, selStart) + nextPrefix + value.slice(selEnd);
    const pos = selStart + nextPrefix.length;
    return { value: next, selStart: pos, selEnd: pos };
  }

  // Unordered list: "  - item" or "* item"
  const bulletMatch = lineUpToCaret.match(/^(\s*)([-*+])\s+(.*)$/);
  if (bulletMatch) {
    const [, indent, bullet, body] = bulletMatch;
    if (body.trim() === '' && restAfterCaret.trim() === '') {
      if (indent.length > 0) {
        return outdentEmptyListLine(indent, `${bullet} `);
      }
      const next = value.slice(0, lineStart) + value.slice(selStart);
      return { value: next, selStart: lineStart, selEnd: lineStart };
    }
    const nextPrefix = `\n${indent}${bullet} `;
    const next = value.slice(0, selStart) + nextPrefix + value.slice(selEnd);
    const pos = selStart + nextPrefix.length;
    return { value: next, selStart: pos, selEnd: pos };
  }

  // Heading line: "# Title"
  const headingPrefixMatch = lineUpToCaret.match(/^(#{1,6}\s+)$/);
  if (headingPrefixMatch) {
    const lineEndIdx = value.indexOf('\n', selStart);
    const fullLineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
    const restOfLine = value.slice(selStart, fullLineEnd);
    if (restOfLine.trim() === '') {
      // Empty heading ("# |"): exit heading cleanly
      const next = value.slice(0, lineStart) + value.slice(fullLineEnd);
      return { value: next, selStart: lineStart, selEnd: lineStart };
    }
    // Cursor sits right after "# " at the start of heading text:
    // insert a blank line ABOVE the heading so the title stays a heading and moves down with the cursor.
    const next = value.slice(0, lineStart) + '\n' + value.slice(lineStart);
    const pos = selStart + 1;
    return { value: next, selStart: pos, selEnd: pos };
  }

  // Empty blockquote line exits blockquote cleanly
  const quoteMatch = lineUpToCaret.match(/^>\s*$/);
  if (quoteMatch) {
    const next = value.slice(0, lineStart) + value.slice(selStart);
    return { value: next, selStart: lineStart, selEnd: lineStart };
  }

  return null;
}

const WRAP_PAIRS: Record<string, string> = {
  '*': '*',
  '_': '_',
  '`': '`',
  '~': '~',
  '"': '"',
  '(': ')',
  '[': ']',
};

const AUTO_CLOSE_PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '"': '"',
  '`': '`',
};

const CLOSING_SKIP_CHARS = new Set([')', ']', '"', '`']);

/**
 * Wraps an active text selection when the user types `*`, `_`, `` ` ``, `~`, `"`, `(`, or `[`.
 */
export function handleSmartWrapKey(
  key: string,
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult | null {
  if (selStart === selEnd) return null;
  const close = WRAP_PAIRS[key];
  if (!close) return null;
  const selected = value.slice(selStart, selEnd);
  const next = value.slice(0, selStart) + key + selected + close + value.slice(selEnd);
  return {
    value: next,
    selStart: selStart + 1,
    selEnd: selEnd + 1,
  };
}

/**
 * Auto-closes `(`, `[`, `"`, and `` ` `` when typing with a collapsed caret,
 * and skips over an already-present closing delimiter on overtype.
 */
export function handleAutoClosePair(
  key: string,
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult | null {
  if (selStart !== selEnd) return null;

  const prevChar = selStart > 0 ? value[selStart - 1] : '';
  const nextChar = selStart < value.length ? value[selStart] : '';

  // Overtype skip: typing closing char when cursor sits immediately before it
  if (CLOSING_SKIP_CHARS.has(key) && nextChar === key && prevChar !== '\\') {
    // For symmetric pairs (" or `), only skip if we're not starting a triple backtick fence
    if (!(key === '`' && value.slice(Math.max(0, selStart - 2), selStart) === '``')) {
      return {
        value,
        selStart: selStart + 1,
        selEnd: selStart + 1,
      };
    }
  }

  const close = AUTO_CLOSE_PAIRS[key];
  if (!close) return null;

  // Never auto-close an escaped delimiter
  if (prevChar === '\\') return null;

  // Don't auto-close directly before a word character (e.g. typing `(` before `foo`)
  if (nextChar && /[A-Za-z0-9]/.test(nextChar)) return null;

  // For symmetric delimiters (`"` and `` ` ``), don't auto-close immediately after a word char or ```` ``` ````
  if (key === '"' || key === '`') {
    if (prevChar && /[A-Za-z0-9]/.test(prevChar)) return null;
    if (key === '`' && value.slice(Math.max(0, selStart - 2), selStart) === '``') return null;
  }

  const next = value.slice(0, selStart) + key + close + value.slice(selEnd);
  return {
    value: next,
    selStart: selStart + 1,
    selEnd: selStart + 1,
  };
}

/**
 * Checks if character position `pos` inside `value` lies in a protected zone where
 * smart typography (`--` -> `—`, `...` -> `…`) must NOT trigger:
 * - Fenced code blocks (` ``` ` / `~~~`)
 * - Inline code spans (`` `...` ``)
 * - Fountain `[[notes]]`, `/* boneyard *\/`, or `INT./EXT.` scene headings
 * - AV / Fountain `[...]` cue brackets
 */
function isInTypographyProtectedZone(
  value: string,
  pos: number,
  docKind: DocKind = 'markdown'
): boolean {
  const before = value.slice(0, pos);
  const linesBefore = before.split('\n');

  // 1. Inside fenced code block
  let inFence = false;
  for (let i = 0; i < linesBefore.length - 1; i++) {
    if (/^\s*(?:`{3,}|~{3,})/.test(linesBefore[i])) {
      inFence = !inFence;
    }
  }
  if (inFence) return true;

  const currentLineBefore = linesBefore[linesBefore.length - 1] ?? '';

  // 2. Inside inline code span on the current line (odd number of unescaped backticks)
  let tickCount = 0;
  for (let i = 0; i < currentLineBefore.length; i++) {
    if (currentLineBefore[i] === '`' && (i === 0 || currentLineBefore[i - 1] !== '\\')) {
      tickCount++;
    }
  }
  if ((tickCount & 1) === 1) return true;

  // 3. Inside [...] cue bracket on the current line (AV cues, Fountain notes, Markdown links)
  const lastOpenBracket = currentLineBefore.lastIndexOf('[');
  const lastCloseBracket = currentLineBefore.lastIndexOf(']');
  if (lastOpenBracket !== -1 && lastOpenBracket > lastCloseBracket) {
    if (docKind === 'av' || docKind === 'fountain') return true;
    // Also skip inside Markdown `[...]` if it looks like an AV/Fountain bracket or note
    if (currentLineBefore.slice(lastOpenBracket).startsWith('[[')) return true;
  }

  // 4. Fountain-specific zones: boneyard /* ... */ and scene headings
  if (docKind === 'fountain') {
    const lastBoneyardOpen = before.lastIndexOf('/*');
    const lastBoneyardClose = before.lastIndexOf('*/');
    if (lastBoneyardOpen !== -1 && lastBoneyardOpen > lastBoneyardClose) return true;
    if (/^\s*(?:INT\.|EXT\.|EST\.|INT\.\/EXT\.|INT\/EXT\.|I\/E\.)/i.test(currentLineBefore)) {
      return true;
    }
  }

  return false;
}

/**
 * Opt-in live smart typography on keystroke (`--` -> `—`, `...` -> `…`).
 * Automatically skipped inside fenced/inline code blocks, horizontal rules (`---`),
 * and Fountain/AV cue brackets.
 */
export function handleSmartTypography(
  key: string,
  value: string,
  selStart: number,
  selEnd: number,
  docKind: DocKind = 'markdown'
): FormatEditResult | null {
  if (selStart !== selEnd) return null;
  if (key !== '-' && key !== '.') return null;
  if (isInTypographyProtectedZone(value, selStart, docKind)) return null;

  const lineStart = value.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const lineBefore = value.slice(lineStart, selStart);

  // `--` -> `—` (skip start-of-line `-` so typing `---` for horizontal rule / frontmatter still works)
  if (key === '-') {
    if (
      selStart >= 1 &&
      value[selStart - 1] === '-' &&
      (selStart < 2 || value[selStart - 2] !== '-') &&
      !/^\s*-$/.test(lineBefore)
    ) {
      const next = value.slice(0, selStart - 1) + '—' + value.slice(selEnd);
      return { value: next, selStart, selEnd: selStart };
    }
  }

  // `...` -> `…`
  if (key === '.') {
    if (
      selStart >= 2 &&
      value[selStart - 1] === '.' &&
      value[selStart - 2] === '.' &&
      (selStart < 3 || value[selStart - 3] !== '.')
    ) {
      const next = value.slice(0, selStart - 2) + '…' + value.slice(selEnd);
      const pos = selStart - 1;
      return { value: next, selStart: pos, selEnd: pos };
    }
  }

  return null;
}

/**
 * Batch smart typography conversion (`--` -> `—`, `...` -> `…`) for a full text block,
 * skipping fenced code blocks, inline code, horizontal rules, and Fountain/AV cue brackets.
 */
export function applySmartTypographyToText(text: string, docKind: DocKind = 'markdown'): string {
  const lines = text.split('\n');
  let inFence = false;
  let inBoneyard = false;

  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;

    if (docKind === 'fountain') {
      if (inBoneyard) {
        if (trimmed.includes('*/')) inBoneyard = false;
        return line;
      }
      if (trimmed.startsWith('/*')) {
        if (!trimmed.includes('*/')) inBoneyard = true;
        return line;
      }
      if (/^(?:INT\.|EXT\.|EST\.|INT\.\/EXT\.|INT\/EXT\.|I\/E\.)/i.test(trimmed)) {
        return line;
      }
    }

    // Preserve horizontal rules & YAML frontmatter delimiters
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) return line;
    if (docKind === 'av' && /^\[[^\]\n]+\]$/.test(trimmed)) return line;

    // Split line by inline code & protected bracket spans so we only transform prose segments
    const protectedRe =
      docKind === 'av' || docKind === 'fountain'
        ? /(`[^`\n]+`|\[\[[^\]\n]+\]\]|\[[^\]\n]+\])/g
        : /(`[^`\n]+`|\[\[[^\]\n]+\]\])/g;

    return line
      .split(protectedRe)
      .map((part, idx) => {
        if (idx % 2 === 1) return part; // protected span
        return part.replace(/(?<!-)(--)(?!-)/g, '—').replace(/(?<!\.)(\.\.\.)(?!\.)/g, '…');
      })
      .join('');
  });

  return out.join('\n');
}

/**
 * Smart Shift+Enter inside a list item: inserts a soft continuation line aligned
 * to the list item's body without spawning a new bullet or number.
 */
export function handleSmartShiftEnter(
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult | null {
  const lineStart = value.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const lineUpToCaret = value.slice(lineStart, selStart);
  const m = lineUpToCaret.match(/^(\s*)(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/);
  if (!m) return null;
  const insert = `\n${m[1]}  `;
  const next = value.slice(0, selStart) + insert + value.slice(selEnd);
  const pos = selStart + insert.length;
  return { value: next, selStart: pos, selEnd: pos };
}

/**
 * Finds the most recent ordered list number at `targetIndentW` above `beforeLineIdx`
 * within the current section (spanning detail bullets, indented continuations, and
 * single blank lines; stopping at headings, dividers, plain prose, or 2+ blank lines).
 * Returns `null` if no enclosing ordered item exists at `targetIndentW`.
 */
function findEnclosingOrderedNumAtIndent(
  lines: string[],
  beforeLineIdx: number,
  targetIndentW: number
): number | null {
  let blankRun = 0;
  for (let i = beforeLineIdx - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.trim() === '') {
      blankRun++;
      if (blankRun >= 2) break;
      continue;
    }
    blankRun = 0;
    if (SECTION_BREAK_LINE_RE.test(line)) break;

    const ol = parseOrderedLine(line);
    if (ol) {
      if (ol.indentW === targetIndentW) return ol.num;
      if (ol.indentW < targetIndentW) return null;
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line) || /^\s{2,}\S/.test(line)) {
      continue;
    }

    break;
  }
  return null;
}

/**
 * Checks whether previous sibling ordered items at `parentIndentW` in the current section
 * used bullet sub-items (rather than nested ordered sub-items). Returns the bullet marker
 * (e.g. `'-'`) when a repeating bullet-under-numbered pattern is detected, or `null`.
 */
function findSectionSubBulletMarker(
  lines: string[],
  beforeLineIdx: number,
  parentIndentW: number
): string | null {
  let blankRun = 0;
  let seenOrderedAtParent = 0;
  let bulletMarker: string | null = null;

  for (let i = beforeLineIdx - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.trim() === '') {
      blankRun++;
      if (blankRun >= 2) break;
      continue;
    }
    blankRun = 0;
    if (SECTION_BREAK_LINE_RE.test(line)) break;

    const ol = parseOrderedLine(line);
    if (ol) {
      if (ol.indentW > parentIndentW) {
        // Previous items use nested ordered sub-lists, not bullets
        return null;
      }
      if (ol.indentW === parentIndentW) {
        seenOrderedAtParent++;
        if (bulletMarker) return bulletMarker;
        if (seenOrderedAtParent >= 2) return null;
        continue;
      }
      break;
    }

    const ul = line.match(/^(\s*)([-*+])\s+(?!\[[ xX]\]\s+)/);
    if (ul) {
      const w = listIndentWidth(ul[1]);
      if (w >= parentIndentW) {
        bulletMarker = ul[2];
        continue;
      }
      break;
    }

    if (/^\s{2,}\S/.test(line)) continue;
    break;
  }

  return null;
}

/**
 * Indents or outdents list lines on Tab / Shift+Tab with automatic section-aware
 * ordered-list renumbering (Obsidian/Bear-style):
 * - Tab on `2.` under `1.` -> `  1.` (or `  - ` on an empty item when sibling ordered items use bullet details).
 * - Shift+Tab on an indented bullet under `2. ...` -> outdents and adopts parent ordered style (`3. `).
 * - Shift+Tab on an unindented detail bullet (`- `) under `2. ...` / `**2.CSGO**` -> promotes to `3. `.
 * - Shift+Tab on an empty top-level list item with no ordered parent -> exits the list cleanly.
 */
export function handleSmartListTab(
  value: string,
  selStart: number,
  selEnd: number,
  outdent: boolean
): FormatEditResult | null {
  const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const isListBlock = lines.some((l) => /^\s*([-*+]|\d+\.)\s+/.test(l));
  if (!isListBlock) return null;

  const allLinesBefore = value.slice(0, lineStart).split('\n');
  const firstLineIdx = lineStart === 0 ? 0 : allLinesBefore.length - 1;
  const fullLines = value.split('\n');

  const finalizeSingleLine = (nextLine: string, renumberFollowing = false): FormatEditResult => {
    const rawNext = value.slice(0, lineStart) + nextLine + value.slice(lineEnd);
    const delta = nextLine.length - block.length;
    const rawSelStart = selStart === selEnd ? Math.max(lineStart, selStart + delta) : lineStart;
    const rawSelEnd =
      selStart === selEnd ? Math.max(lineStart, selEnd + delta) : lineStart + nextLine.length;
    const firstPass = renumberOrderedListsWithSelection(
      rawNext,
      firstLineIdx + 1,
      rawSelStart,
      rawSelEnd
    );
    if (renumberFollowing && firstLineIdx + 2 <= firstPass.value.split('\n').length) {
      return renumberOrderedListsWithSelection(
        firstPass.value,
        firstLineIdx + 2,
        firstPass.selStart,
        firstPass.selEnd
      );
    }
    return firstPass;
  };

  // Single-line smart Shift+Tab (outdent + parent style adoption / detail-bullet promotion / clean exit)
  if (outdent && lines.length === 1) {
    const line = lines[0];
    const taskMatch = line.match(/^(\s*)([-*+])\s+(\[[ xX]\])\s+(.*)$/);
    const bulletMatch = !taskMatch ? line.match(/^(\s*)([-*+])\s+(.*)$/) : null;
    const orderedMatch = !taskMatch && !bulletMatch ? line.match(/^(\s*)(\d+)\.\s+(.*)$/) : null;

    if (taskMatch || bulletMatch) {
      const indent = (taskMatch ? taskMatch[1] : bulletMatch![1]) ?? '';
      const body = (taskMatch ? taskMatch[4] : bulletMatch![3]) ?? '';
      const isEmpty = body.trim() === '';

      if (indent.length > 0) {
        const outdentedIndent = indent.startsWith('\t')
          ? indent.slice(1)
          : indent.length >= 2
            ? indent.slice(2)
            : '';
        const parentPrefix = findParentListPrefixAtIndent(fullLines, firstLineIdx, outdentedIndent);
        if (parentPrefix && (/^\s*\d+\.\s+$/.test(parentPrefix) || isEmpty)) {
          return finalizeSingleLine(`${parentPrefix}${body}`);
        }
        const stripped = line.startsWith('  ')
          ? line.slice(2)
          : line.startsWith('\t')
            ? line.slice(1)
            : line.slice(1);
        return finalizeSingleLine(stripped);
      }

      // Unindented (indent 0) bullet/task: if it sits under a numbered item in the same section
      // (e.g. `**2.CSGO**` followed by `- Maker:`), Shift+Tab promotes to the next number (`3. `).
      const enclosingOrdered = findEnclosingOrderedNumAtIndent(fullLines, firstLineIdx, 0);
      if (enclosingOrdered !== null) {
        return finalizeSingleLine(`${enclosingOrdered + 1}. ${body}`);
      }

      // No ordered parent above: Shift+Tab on an empty top-level bullet exits the list cleanly.
      if (isEmpty) {
        return finalizeSingleLine('');
      }

      return null;
    }

    if (orderedMatch) {
      const [, indent, , body] = orderedMatch;
      const isEmpty = body.trim() === '';
      if (indent.length > 0) {
        const outdentedIndent = indent.startsWith('\t')
          ? indent.slice(1)
          : indent.length >= 2
            ? indent.slice(2)
            : '';
        const parentPrefix = findParentListPrefixAtIndent(fullLines, firstLineIdx, outdentedIndent);
        if (isEmpty && parentPrefix && !/^\s*\d+\.\s+$/.test(parentPrefix)) {
          return finalizeSingleLine(`${parentPrefix}${body}`, true);
        }
        const stripped = line.startsWith('  ')
          ? line.slice(2)
          : line.startsWith('\t')
            ? line.slice(1)
            : line.slice(1);
        return finalizeSingleLine(stripped);
      }

      // Shift+Tab on an empty top-level ordered item (`3. |`) exits the list cleanly
      if (isEmpty) {
        return finalizeSingleLine('', true);
      }

      return null;
    }
  }

  // Single-line smart Tab on an empty ordered item (`4. |`): if previous sibling ordered items
  // in this section use bullet details (e.g. `2.CSGO` -> `- Maker:`), start the bullet sub-series.
  if (!outdent && lines.length === 1 && firstLineIdx > 0) {
    const emptyOrdered = lines[0].match(/^(\s*)(\d+)\.\s+$/);
    if (emptyOrdered) {
      const curIndent = emptyOrdered[1];
      const curIndentW = listIndentWidth(curIndent);
      const subBullet = findSectionSubBulletMarker(fullLines, firstLineIdx, curIndentW);
      if (subBullet) {
        return finalizeSingleLine(`${curIndent}  ${subBullet} `, true);
      }
    }
  }

  // Prevent over-indenting a single list item more than 1 level deeper than its predecessor
  let maxIndentW: number | null = null;
  if (!outdent && lines.length === 1 && firstLineIdx > 0) {
    for (let i = firstLineIdx - 1; i >= 0; i--) {
      const prev = fullLines[i];
      if (prev.trim() === '') continue;
      if (/^\s*(?:[-*+]|\d+\.)\s+/.test(prev) || parseOrderedLine(prev) !== null) {
        const prevWs = prev.match(/^(\s*)/)?.[1] ?? '';
        maxIndentW = listIndentWidth(prevWs) + 2;
      }
      break;
    }
  }

  const transformed = lines.map((line) => {
    if (outdent) {
      if (line.startsWith('  ')) return line.slice(2);
      if (line.startsWith('\t')) return line.slice(1);
      if (line.startsWith(' ')) return line.slice(1);
      return line;
    }
    if (maxIndentW !== null) {
      const curWs = line.match(/^(\s*)/)?.[1] ?? '';
      if (listIndentWidth(curWs) >= maxIndentW) {
        return line;
      }
    }
    return `  ${line}`;
  });
  const nextBlock = transformed.join('\n');
  if (nextBlock === block) return null;
  const rawNext = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
  const delta = nextBlock.length - block.length;
  const rawSelStart = selStart === selEnd ? Math.max(lineStart, selStart + delta) : lineStart;
  const rawSelEnd =
    selStart === selEnd ? Math.max(lineStart, selEnd + delta) : lineStart + nextBlock.length;

  return renumberOrderedListsWithSelection(rawNext, firstLineIdx + 1, rawSelStart, rawSelEnd);
}

/**
 * Smart Backspace (collapsed caret only):
 * 1. Atomic empty-pair delete: `(|)`, `[|]`, `"|"`, `` `|` ``, `**|**`, `*|*`
 * 2. Smart typography revert: `—|` -> `--`, `…|` -> `...`
 * 3. Prefix unwrap at content start: `- |`, `- [ ] |`, `1. |`, `> |`, `## |`
 *    (with automatic ordered-list renumbering)
 */
export function handleSmartBackspace(
  value: string,
  selStart: number,
  selEnd: number,
  smartTypographyEnabled = false
): FormatEditResult | null {
  if (selStart !== selEnd || selStart <= 0) return null;

  // 1. Atomic pair delete for `**|**`
  if (
    selStart >= 2 &&
    selStart + 2 <= value.length &&
    value.slice(selStart - 2, selStart) === '**' &&
    value.slice(selStart, selStart + 2) === '**'
  ) {
    return {
      value: value.slice(0, selStart - 2) + value.slice(selStart + 2),
      selStart: selStart - 2,
      selEnd: selStart - 2,
    };
  }

  // 1b. Atomic pair delete for single-char pairs
  const prevChar = value[selStart - 1];
  const nextChar = value[selStart];
  const PAIRS: Record<string, string> = {
    '(': ')',
    '[': ']',
    '"': '"',
    '`': '`',
    '*': '*',
    '~': '~',
  };
  if (nextChar && PAIRS[prevChar] === nextChar) {
    return {
      value: value.slice(0, selStart - 1) + value.slice(selStart + 1),
      selStart: selStart - 1,
      selEnd: selStart - 1,
    };
  }

  // 2. Smart typography revert (`—` -> `--`, `…` -> `...`)
  if (smartTypographyEnabled) {
    if (prevChar === '—') {
      const next = value.slice(0, selStart - 1) + '--' + value.slice(selStart);
      return { value: next, selStart: selStart + 1, selEnd: selStart + 1 };
    }
    if (prevChar === '…') {
      const next = value.slice(0, selStart - 1) + '...' + value.slice(selStart);
      return { value: next, selStart: selStart + 2, selEnd: selStart + 2 };
    }
  }

  // 3. Block prefix unwrap when caret sits immediately after prefix at start of line
  const lineStart = value.lastIndexOf('\n', selStart - 1) + 1;
  const beforeOnLine = value.slice(lineStart, selStart);
  const taskMatch = beforeOnLine.match(/^(\s*)[-*+]\s+\[[ xX]\]\s+$/);
  if (taskMatch) {
    const replacement = `${taskMatch[1]}- `;
    const next = value.slice(0, lineStart) + replacement + value.slice(selStart);
    const pos = lineStart + replacement.length;
    return { value: next, selStart: pos, selEnd: pos };
  }
  const blockMatch = beforeOnLine.match(/^(\s*)(?:[-*+]\s+|\d+\.\s+|>\s+|#{1,6}\s+)$/);
  if (blockMatch) {
    const indent = blockMatch[1];
    const isOrdered = /^\s*\d+\.\s+$/.test(beforeOnLine);
    const lineNum = value.slice(0, lineStart).split('\n').length;
    // If indented list item, outdent 2 spaces first; else strip the block prefix cleanly
    if (indent.length >= 2 && /^(\s*)(?:[-*+]\s+|\d+\.\s+)$/.test(beforeOnLine)) {
      const nextLineLead = beforeOnLine.slice(2);
      const next = value.slice(0, lineStart) + nextLineLead + value.slice(selStart);
      const pos = lineStart + nextLineLead.length;
      return isOrdered
        ? renumberOrderedListsWithSelection(next, lineNum, pos, pos)
        : { value: next, selStart: pos, selEnd: pos };
    }
    const next = value.slice(0, lineStart) + indent + value.slice(selStart);
    const pos = lineStart + indent.length;
    if (isOrdered) {
      const firstPass = renumberOrderedListsWithSelection(next, lineNum, pos, pos);
      const nextLineCount = firstPass.value.split('\n').length;
      if (lineNum < nextLineCount) {
        return renumberOrderedListsWithSelection(
          firstPass.value,
          lineNum + 1,
          firstPass.selStart,
          firstPass.selEnd
        );
      }
      return firstPass;
    }
    return { value: next, selStart: pos, selEnd: pos };
  }

  return null;
}

/**
 * Toggle Markdown task checkbox (`⌘L`):
 * plain line -> `- [ ] line`, `- [ ] line` -> `- [x] line`, `- [x] line` -> plain line.
 */
export function toggleTaskCheckbox(
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult {
  const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split('\n');

  const transformed = lines.map((line) => {
    if (lines.length > 1 && line.trim().length === 0) return line;
    const indent = line.match(/^\s*/)?.[0] ?? '';
    const rest = line.slice(indent.length);
    if (/^[-*+]\s+\[\s\]\s+/.test(rest)) {
      return indent + rest.replace(/^[-*+]\s+\[\s\]\s+/, '- [x] ');
    }
    if (/^[-*+]\s+\[[xX]\]\s+/.test(rest)) {
      return indent + rest.replace(/^[-*+]\s+\[[xX]\]\s+/, '');
    }
    const cleaned = rest.replace(/^[-*+]\s+/, '').replace(/^\d+\.\s+/, '');
    return `${indent}- [ ] ${cleaned}`;
  });

  const nextBlock = transformed.join('\n');
  const next = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
  const delta = nextBlock.length - block.length;
  return {
    value: next,
    selStart: selStart === selEnd ? Math.max(lineStart, selStart + delta) : lineStart,
    selEnd: selStart === selEnd ? Math.max(lineStart, selEnd + delta) : lineStart + nextBlock.length,
  };
}

/**
 * Reset current line(s) back to plain body text (`⌘0`):
 * strips headings, blockquotes, lists, and task checkboxes cleanly.
 */
export function stripBlockFormat(
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult {
  const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const transformed = lines.map((line) =>
    line.replace(/^(\s*)(?:#{1,6}\s+|>\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/, '$1')
  );
  const nextBlock = transformed.join('\n');
  const next = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
  const delta = nextBlock.length - block.length;
  return {
    value: next,
    selStart: selStart === selEnd ? Math.max(lineStart, selStart + delta) : lineStart,
    selEnd: selStart === selEnd ? Math.max(lineStart, selEnd + delta) : lineStart + nextBlock.length,
  };
}

/**
 * Fountain Tab element cycler (Highland / Final Draft muscle memory):
 * Action -> CHARACTER -> (parenthetical) -> > TRANSITION: -> Action.
 */
export function cycleFountainLineElement(
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult | null {
  if (selStart !== selEnd) return null;
  const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
  const line = value.slice(lineStart, lineEnd);
  const trimmed = line.trim();
  if (!trimmed) return null;

  let nextLine: string;
  let caretPos: number;

  if (/^>\s*/.test(trimmed)) {
    // Transition -> Action (sentence case)
    const clean = trimmed.replace(/^>\s*/, '').replace(/:$/, '');
    nextLine = clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
    caretPos = lineStart + nextLine.length;
  } else if (/^\(.*\)$/.test(trimmed)) {
    // Parenthetical -> Transition
    const clean = trimmed.slice(1, -1).trim().toUpperCase();
    nextLine = `> ${clean || 'CUT TO'}:`;
    caretPos = lineStart + nextLine.length;
  } else if (trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed) && !/^(?:INT\.|EXT\.|EST\.|I\/E\.)/.test(trimmed)) {
    // CHARACTER -> (parenthetical)
    nextLine = `(${trimmed.toLowerCase()})`;
    caretPos = lineStart + nextLine.length - 1;
  } else {
    // Action -> CHARACTER
    nextLine = trimmed.toUpperCase();
    caretPos = lineStart + nextLine.length;
  }

  return {
    value: value.slice(0, lineStart) + nextLine + value.slice(lineEnd),
    selStart: caretPos,
    selEnd: caretPos,
  };
}

/**
 * Convert tabular spreadsheet TSV (Excel / Google Sheets / Numbers) into a clean GFM pipe table.
 */
export function convertTsvToPipeTable(raw: string): string | null {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized.includes('\t')) return null;
  const rows = normalized
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => l.split('\t').map((c) => c.trim().replace(/\|/g, '\\|')));
  if (rows.length < 2) return null;
  const colCount = Math.max(...rows.map((r) => r.length));
  if (colCount < 2 || colCount > 20) return null;
  // Require at least half the rows to actually contain tabs
  const tabbedRows = rows.filter((r) => r.length >= 2).length;
  if (tabbedRows < Math.ceil(rows.length * 0.7)) return null;

  const padRow = (r: string[]) => {
    const out = r.slice(0, colCount);
    while (out.length < colCount) out.push('');
    return `| ${out.join(' | ')} |`;
  };
  const sep = `| ${new Array<string>(colCount).fill('---').join(' | ')} |`;
  return [padRow(rows[0]), sep, ...rows.slice(1).map(padRow)].join('\n');
}

/**
 * Lightweight browser-native HTML-to-GFM Markdown converter for Universal Smart Paste
 * (preserves headings, bold, italic, code, links, blockquotes, lists, and tables).
 */
export function convertHtmlToMarkdown(html: string): string | null {
  if (typeof DOMParser === 'undefined' || !html || html.length > 200_000) return null;
  // Only activate when HTML actually contains meaningful rich markup beyond plain spans/divs
  if (!/<(?:h[1-6]|strong|b|em|i|a|ul|ol|li|blockquote|pre|code|table|tr|del|s)\b/i.test(html)) {
    return null;
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walk = (node: Node, listDepth = 0): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.textContent || '').replace(/\u00a0/g, ' ');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'meta' || tag === 'link') return '';

    const childrenText = () =>
      Array.from(el.childNodes)
        .map((c) => walk(c, listDepth))
        .join('');

    switch (tag) {
      case 'br':
        return '\n';
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6': {
        const level = Number(tag[1]);
        const text = childrenText().replace(/\s+/g, ' ').trim();
        return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '';
      }
      case 'strong':
      case 'b': {
        const inner = childrenText().trim();
        return inner ? `**${inner}**` : '';
      }
      case 'em':
      case 'i': {
        const inner = childrenText().trim();
        return inner ? `*${inner}*` : '';
      }
      case 'del':
      case 's': {
        const inner = childrenText().trim();
        return inner ? `~~${inner}~~` : '';
      }
      case 'code': {
        if (el.parentElement?.tagName.toLowerCase() === 'pre') {
          return el.textContent || '';
        }
        const inner = (el.textContent || '').trim();
        return inner ? `\`${inner}\`` : '';
      }
      case 'pre': {
        const code = (el.textContent || '').replace(/^\n+|\n+$/g, '');
        return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : '';
      }
      case 'a': {
        const href = (el.getAttribute('href') || '').trim();
        const label = childrenText().trim();
        if (!label) return '';
        if (href && /^(?:https?:\/\/|mailto:)/i.test(href)) {
          return `[${label}](${href})`;
        }
        return label;
      }
      case 'blockquote': {
        const inner = childrenText().trim();
        if (!inner) return '';
        return `\n\n${inner
          .split('\n')
          .map((l) => `> ${l}`)
          .join('\n')}\n\n`;
      }
      case 'ul': {
        const items = Array.from(el.children)
          .filter((c) => c.tagName.toLowerCase() === 'li')
          .map((li) => `${'  '.repeat(listDepth)}- ${walk(li, listDepth + 1).trim()}`)
          .join('\n');
        return items ? `\n${items}\n` : '';
      }
      case 'ol': {
        const items = Array.from(el.children)
          .filter((c) => c.tagName.toLowerCase() === 'li')
          .map((li, i) => `${'  '.repeat(listDepth)}${i + 1}. ${walk(li, listDepth + 1).trim()}`)
          .join('\n');
        return items ? `\n${items}\n` : '';
      }
      case 'li':
        return childrenText();
      case 'table': {
        const trs = Array.from(el.querySelectorAll('tr'));
        if (trs.length === 0) return '';
        const rows = trs.map((tr) =>
          Array.from(tr.children).map((cell) =>
            (cell.textContent || '').replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|')
          )
        );
        const cols = Math.max(...rows.map((r) => r.length), 1);
        const fmt = (r: string[]) => {
          const padded = r.slice(0, cols);
          while (padded.length < cols) padded.push('');
          return `| ${padded.join(' | ')} |`;
        };
        const sep = `| ${new Array<string>(cols).fill('---').join(' | ')} |`;
        return `\n\n${[fmt(rows[0]), sep, ...rows.slice(1).map(fmt)].join('\n')}\n\n`;
      }
      case 'p':
      case 'div': {
        const inner = childrenText().trim();
        return inner ? `\n\n${inner}\n\n` : '';
      }
      default:
        return childrenText();
    }
  };

  const md = walk(doc.body)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return md || null;
}

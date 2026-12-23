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
  | 'code'
  | 'link'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'quote'
  | 'bullet-list'
  | 'numbered-list'
  | 'divider'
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
  }

  const selected = value.slice(s, e);

  if (selected.includes('\n')) {
    const parts = selected.split('\n');
    const nonEmpty = parts.filter((p) => p.trim().length > 0);
    const allWrapped =
      nonEmpty.length > 0 &&
      nonEmpty.every((p) => {
        const t = p.trim();
        return (
          t.length >= mLen * 2 &&
          t.startsWith(marker) &&
          t.endsWith(marker) &&
          !(disallowDoubleMarker && t.startsWith(marker + marker) && t.endsWith(marker + marker))
        );
      });

    const transformed = parts.map((line) => {
      const leadWs = line.match(/^\s*/)?.[0] ?? '';
      const trailWs = line.match(/\s*$/)?.[0] ?? '';
      const core = line.slice(leadWs.length, line.length - trailWs.length);
      if (!core) return line;
      if (allWrapped) {
        return leadWs + core.slice(mLen, core.length - mLen) + trailWs;
      }
      return leadWs + marker + core + marker + trailWs;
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

function applyHeading(value: string, selStart: number, selEnd: number, level: 1 | 2 | 3): FormatEditResult {
  const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);
  const targetPrefix = `${'#'.repeat(level)} `;
  const lines = block.split('\n');

  const allAlreadyLevel = lines.every((l) => l.startsWith(targetPrefix));
  const transformed = lines.map((line) => {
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

function toggleNumberedList(value: string, selStart: number, selEnd: number): FormatEditResult {
  const [lineStart, lineEnd] = getLineRange(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const numRe = /^\s*\d+\.\s+/;
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  const shouldRemove = nonEmpty.length > 0 && nonEmpty.every((l) => numRe.test(l));

  let counter = 1;
  const transformed = lines.map((line) => {
    if (shouldRemove) return line.replace(numRe, '');
    if (line.trim().length === 0 && lines.length > 1) return line;
    const stripped = line.replace(numRe, '').replace(/^[-*+]\s+/, '');
    return `${counter++}. ${stripped}`;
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
      return applyHeading(value, selStart, selEnd, 1);
    case 'h2':
      return applyHeading(value, selStart, selEnd, 2);
    case 'h3':
      return applyHeading(value, selStart, selEnd, 3);
    case 'quote':
      return toggleLinePrefix(value, selStart, selEnd, '> ', /^>\s?/);
    case 'bullet-list':
      return toggleLinePrefix(value, selStart, selEnd, '- ', /^[-*+]\s+/);
    case 'numbered-list':
      return toggleNumberedList(value, selStart, selEnd);
    case 'divider': {
      const lead = selStart > 0 && value[selStart - 1] !== '\n' ? '\n\n' : selStart > 1 && value[selStart - 2] !== '\n' ? '\n' : '';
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
 * Smart List & Blockquote continuation on Enter.
 * Returns null if default Enter behavior should run.
 */
export function handleSmartEnter(
  value: string,
  selStart: number,
  selEnd: number
): FormatEditResult | null {
  if (selStart !== selEnd) return null;
  const lineStart = value.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const lineUpToCaret = value.slice(lineStart, selStart);

  // Ordered list: "  1. item"
  const orderedMatch = lineUpToCaret.match(/^(\s*)(\d+)\.\s+(.*)$/);
  if (orderedMatch) {
    const [, indent, numStr, body] = orderedMatch;
    if (body.trim() === '') {
      // Exit list cleanly
      const next = value.slice(0, lineStart) + value.slice(selStart);
      return { value: next, selStart: lineStart, selEnd: lineStart };
    }
    const nextPrefix = `\n${indent}${Number(numStr) + 1}. `;
    const next = value.slice(0, selStart) + nextPrefix + value.slice(selEnd);
    const pos = selStart + nextPrefix.length;
    return { value: next, selStart: pos, selEnd: pos };
  }

  // Unordered list: "  - item" or "* item"
  const bulletMatch = lineUpToCaret.match(/^(\s*)([-*+])\s+(.*)$/);
  if (bulletMatch) {
    const [, indent, bullet, body] = bulletMatch;
    if (body.trim() === '') {
      const next = value.slice(0, lineStart) + value.slice(selStart);
      return { value: next, selStart: lineStart, selEnd: lineStart };
    }
    const nextPrefix = `\n${indent}${bullet} `;
    const next = value.slice(0, selStart) + nextPrefix + value.slice(selEnd);
    const pos = selStart + nextPrefix.length;
    return { value: next, selStart: pos, selEnd: pos };
  }

  // Heading line: "# Title"
  const headingPrefixMatch = lineUpToCaret.match(/^(#{1,4}\s+)$/);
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

/**
 * Wraps an active text selection when the user types *, _, `, ~, ", (, or [.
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
 * Indents or outdents list lines on Tab / Shift+Tab without leaving the textarea.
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

  const transformed = lines.map((line) => {
    if (outdent) {
      if (line.startsWith('  ')) return line.slice(2);
      if (line.startsWith('\t')) return line.slice(1);
      return line;
    }
    return `  ${line}`;
  });
  const nextBlock = transformed.join('\n');
  if (nextBlock === block) return null;
  const next = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
  const delta = nextBlock.length - block.length;
  return {
    value: next,
    selStart: selStart === selEnd ? Math.max(lineStart, selStart + delta) : lineStart,
    selEnd: selStart === selEnd ? Math.max(lineStart, selEnd + delta) : lineStart + nextBlock.length,
  };
}

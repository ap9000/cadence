export type InlineStyleKey = 'bold' | 'italic' | 'underline' | 'strike';

export type InlineNodeKind =
  | 'bold'
  | 'italic'
  | 'bold-italic'
  | 'underline'
  | 'strike'
  | 'code'
  | 'link';

export interface InlineNode {
  kind: InlineNodeKind;
  /** Offset relative to the parsed string */
  from: number;
  to: number;
  openLen: number;
  closeLen: number;
  children?: InlineNode[];
}

export interface StyleFlags {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
}

interface VisibleAtom {
  /** Raw source text for this atom (1 char for normal text, or full code/link token) */
  text: string;
  /** Original [from, to) offset in the line body */
  srcFrom: number;
  srcTo: number;
  /** Whether this is an atomic literal (inline code / link) that shouldn't be split */
  atomic: boolean;
  flags: StyleFlags;
}

function isSingleStarAt(text: string, idx: number, min: number, max: number): boolean {
  if (idx < min || idx >= max || text[idx] !== '*') return false;
  const prevIsStar = idx > min && text[idx - 1] === '*';
  const nextIsStar = idx + 1 < max && text[idx + 1] === '*';
  return !prevIsStar && !nextIsStar;
}

function isDoubleStarAt(text: string, idx: number, min: number, max: number): boolean {
  if (idx < min || idx + 1 >= max) return false;
  if (text[idx] !== '*' || text[idx + 1] !== '*') return false;
  const prevIsStar = idx > min && text[idx - 1] === '*';
  const nextIsStar = idx + 2 < max && text[idx + 2] === '*';
  return !prevIsStar && !nextIsStar;
}

function findClosingTripleStar(text: string, start: number, end: number): number {
  for (let i = start; i + 2 < end; i++) {
    if (text[i] === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1 && closeTick < end) {
        i = closeTick;
        continue;
      }
    }
    if (
      text[i] === '*' &&
      text[i + 1] === '*' &&
      text[i + 2] === '*' &&
      i > start &&
      !/\s/.test(text[i - 1])
    ) {
      return i;
    }
  }
  return -1;
}

function findClosingDoubleStar(text: string, start: number, end: number): number {
  for (let i = start; i + 1 < end; i++) {
    if (text[i] === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1 && closeTick < end) {
        i = closeTick;
        continue;
      }
    }
    if (
      text[i] === '*' &&
      text[i + 1] === '*' &&
      i > start &&
      !/\s/.test(text[i - 1])
    ) {
      // Allow closing ** even if preceded by a single * (from ***), as long as not whitespace
      if (isDoubleStarAt(text, i, start, end)) {
        return i;
      }
      // Also allow closing ** at the end of a *** run (e.g. **bold *italic***)
      if (i + 2 < end && text[i + 2] === '*' && (i + 3 >= end || text[i + 3] !== '*')) {
        return i + 1;
      }
    }
  }
  return -1;
}

function findClosingSingleStar(text: string, start: number, end: number): number {
  for (let i = start; i < end; i++) {
    if (text[i] === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1 && closeTick < end) {
        i = closeTick;
        continue;
      }
    }
    if (text[i] === '*' && i > start && !/\s/.test(text[i - 1])) {
      if (isSingleStarAt(text, i, start, end)) {
        return i;
      }
      // Closing * at the end of *** (e.g. *italic **bold***)
      if (
        i + 2 < end &&
        text[i + 1] === '*' &&
        text[i + 2] === '*' &&
        (i + 3 >= end || text[i + 3] !== '*')
      ) {
        return i + 2;
      }
    }
  }
  return -1;
}

function countStandaloneStars(text: string, start: number, end: number): number {
  let count = 0;
  for (let i = start; i < end; i++) {
    if (text[i] === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1 && closeTick < end) {
        i = closeTick;
        continue;
      }
    }
    if (isSingleStarAt(text, i, start, end)) count++;
  }
  return count;
}

function findClosingUnderscore(text: string, start: number, end: number): number {
  for (let i = start; i < end; i++) {
    if (text[i] === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1 && closeTick < end) {
        i = closeTick;
        continue;
      }
    }
    if (
      text[i] === '_' &&
      i > start &&
      !/\s/.test(text[i - 1]) &&
      (i + 1 >= end || !/[A-Za-z0-9_]/.test(text[i + 1]))
    ) {
      return i;
    }
  }
  return -1;
}

function findClosingTilde(text: string, start: number, end: number): number {
  for (let i = start; i + 1 < end; i++) {
    if (text[i] === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1 && closeTick < end) {
        i = closeTick;
        continue;
      }
    }
    if (text[i] === '~' && text[i + 1] === '~' && i > start && !/\s/.test(text[i - 1])) {
      return i;
    }
  }
  return -1;
}

function findClosingUnderlineTag(text: string, start: number, end: number): number {
  let depth = 1;
  for (let i = start; i < end; i++) {
    if (text[i] === '`') {
      const closeTick = text.indexOf('`', i + 1);
      if (closeTick !== -1 && closeTick < end) {
        i = closeTick;
        continue;
      }
    }
    if (text.startsWith('<u>', i)) {
      depth++;
      i += 2;
    } else if (text.startsWith('</u>', i)) {
      depth--;
      if (depth === 0) return i;
      i += 3;
    }
  }
  return -1;
}

/**
 * Recursive single-line inline Markdown parser supporting nested styles:
 * `code`, [label](url), <u>underline</u>, ~~strike~~, ***bold italic***, **bold**, *italic*, _italic_.
 */
export function parseInlineMarkdown(text: string, start = 0, end = text.length): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = start;

  while (i < end) {
    const ch = text[i];

    // 1. Inline code (`...`) — literal, no nested parsing
    if (ch === '`') {
      const close = text.indexOf('`', i + 1);
      if (close !== -1 && close < end && close > i + 1) {
        nodes.push({ kind: 'code', from: i, to: close + 1, openLen: 1, closeLen: 1 });
        i = close + 1;
        continue;
      }
    }

    // 2. Link ([label](url))
    if (ch === '[') {
      const slice = text.slice(i, end);
      const m = slice.match(/^\[([^\]\n]+)\](\([^)\n]+\))/);
      if (m) {
        const totalLen = m[0].length;
        const closeLen = 1 + m[2].length; // "](url)"
        nodes.push({
          kind: 'link',
          from: i,
          to: i + totalLen,
          openLen: 1,
          closeLen,
        });
        i += totalLen;
        continue;
      }
    }

    // 3. Underline (<u>...</u>)
    if (ch === '<' && text.startsWith('<u>', i)) {
      const close = findClosingUnderlineTag(text, i + 3, end);
      if (close !== -1 && close > i + 3) {
        nodes.push({
          kind: 'underline',
          from: i,
          to: close + 4,
          openLen: 3,
          closeLen: 4,
          children: parseInlineMarkdown(text, i + 3, close),
        });
        i = close + 4;
        continue;
      }
    }

    // 4. Strikethrough (~~...~~)
    if (ch === '~' && i + 1 < end && text[i + 1] === '~' && i + 2 < end && !/\s/.test(text[i + 2])) {
      const close = findClosingTilde(text, i + 2, end);
      if (close !== -1 && close > i + 2) {
        nodes.push({
          kind: 'strike',
          from: i,
          to: close + 2,
          openLen: 2,
          closeLen: 2,
          children: parseInlineMarkdown(text, i + 2, close),
        });
        i = close + 2;
        continue;
      }
    }

    // 5. Star emphasis (***, **, *)
    if (ch === '*') {
      // Case A: Starts with ***
      if (i + 2 < end && text[i + 1] === '*' && text[i + 2] === '*' && i + 3 < end && !/\s/.test(text[i + 3])) {
        const close3 = findClosingTripleStar(text, i + 3, end);
        if (close3 !== -1 && close3 > i + 3) {
          nodes.push({
            kind: 'bold-italic',
            from: i,
            to: close3 + 3,
            openLen: 3,
            closeLen: 3,
            children: parseInlineMarkdown(text, i + 3, close3),
          });
          i = close3 + 3;
          continue;
        }
        // Try ** outer wrapping * inner (e.g. ***bold-italic* just bold**)
        const close2 = findClosingDoubleStar(text, i + 2, end);
        if (close2 !== -1 && close2 > i + 3 && countStandaloneStars(text, i + 2, close2) % 2 === 0) {
          nodes.push({
            kind: 'bold',
            from: i,
            to: close2 + 2,
            openLen: 2,
            closeLen: 2,
            children: parseInlineMarkdown(text, i + 2, close2),
          });
          i = close2 + 2;
          continue;
        }
        // Try * outer wrapping ** inner (e.g. ***bold-italic** just italic*)
        const close1 = findClosingSingleStar(text, i + 1, end);
        if (close1 !== -1 && close1 > i + 3) {
          nodes.push({
            kind: 'italic',
            from: i,
            to: close1 + 1,
            openLen: 1,
            closeLen: 1,
            children: parseInlineMarkdown(text, i + 1, close1),
          });
          i = close1 + 1;
          continue;
        }
      }

      // Case B: Starts with **
      if (i + 1 < end && text[i + 1] === '*' && i + 2 < end && !/\s/.test(text[i + 2])) {
        const close2 = findClosingDoubleStar(text, i + 2, end);
        if (close2 !== -1 && close2 > i + 2) {
          nodes.push({
            kind: 'bold',
            from: i,
            to: close2 + 2,
            openLen: 2,
            closeLen: 2,
            children: parseInlineMarkdown(text, i + 2, close2),
          });
          i = close2 + 2;
          continue;
        }
      }

      // Case C: Single *
      if (isSingleStarAt(text, i, start, end) && i + 1 < end && !/\s/.test(text[i + 1])) {
        const close1 = findClosingSingleStar(text, i + 1, end);
        if (close1 !== -1 && close1 > i + 1) {
          nodes.push({
            kind: 'italic',
            from: i,
            to: close1 + 1,
            openLen: 1,
            closeLen: 1,
            children: parseInlineMarkdown(text, i + 1, close1),
          });
          i = close1 + 1;
          continue;
        }
      }
    }

    // 6. Underscore italic (_..._)
    if (
      ch === '_' &&
      (i === start || !/[A-Za-z0-9_]/.test(text[i - 1])) &&
      i + 1 < end &&
      !/\s/.test(text[i + 1])
    ) {
      const closeU = findClosingUnderscore(text, i + 1, end);
      if (closeU !== -1 && closeU > i + 1) {
        nodes.push({
          kind: 'italic',
          from: i,
          to: closeU + 1,
          openLen: 1,
          closeLen: 1,
          children: parseInlineMarkdown(text, i + 1, closeU),
        });
        i = closeU + 1;
        continue;
      }
    }

    i++;
  }

  return nodes;
}

function flattenNodesToAtoms(
  text: string,
  start: number,
  end: number,
  nodes: InlineNode[],
  inherited: StyleFlags,
  out: VisibleAtom[]
): void {
  let cursor = start;

  const pushPlainChars = (from: number, to: number, flags: StyleFlags) => {
    for (let idx = from; idx < to; idx++) {
      out.push({
        text: text[idx],
        srcFrom: idx,
        srcTo: idx + 1,
        atomic: false,
        flags: { ...flags },
      });
    }
  };

  for (const node of nodes) {
    if (node.from > cursor) {
      pushPlainChars(cursor, node.from, inherited);
    }

    if (node.kind === 'code' || node.kind === 'link') {
      out.push({
        text: text.slice(node.from, node.to),
        srcFrom: node.from,
        srcTo: node.to,
        atomic: true,
        flags: { ...inherited },
      });
    } else {
      const nextFlags: StyleFlags = {
        bold: inherited.bold || node.kind === 'bold' || node.kind === 'bold-italic',
        italic: inherited.italic || node.kind === 'italic' || node.kind === 'bold-italic',
        underline: inherited.underline || node.kind === 'underline',
        strike: inherited.strike || node.kind === 'strike',
      };
      flattenNodesToAtoms(
        text,
        node.from + node.openLen,
        node.to - node.closeLen,
        node.children || [],
        nextFlags,
        out
      );
    }

    cursor = node.to;
  }

  if (cursor < end) {
    pushPlainChars(cursor, end, inherited);
  }
}

function flagsEqual(a: StyleFlags, b: StyleFlags): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike
  );
}

/**
 * CommonMark prohibits whitespace immediately inside emphasis markers (*, **, ~~),
 * and adjacent runs with different marker sets (e.g. *a* + ***b***) must close before
 * the intervening space so markers never collide into invalid runs like ****.
 * Therefore a whitespace run inherits styles if and only if both neighboring non-whitespace
 * atoms share the exact same style set.
 */
function normalizeWhitespaceFlags(atoms: VisibleAtom[]): void {
  let i = 0;
  while (i < atoms.length) {
    if (!atoms[i].atomic && /^\s+$/.test(atoms[i].text)) {
      let j = i;
      while (j < atoms.length && !atoms[j].atomic && /^\s+$/.test(atoms[j].text)) {
        j++;
      }
      const left = i > 0 ? atoms[i - 1].flags : null;
      const right = j < atoms.length ? atoms[j].flags : null;
      const same = left && right && flagsEqual(left, right);
      for (let k = i; k < j; k++) {
        atoms[k].flags = same
          ? { ...left }
          : { bold: false, italic: false, underline: false, strike: false };
      }
      i = j;
    } else {
      i++;
    }
  }
}

function markerStrings(key: InlineStyleKey): [string, string] {
  if (key === 'bold') return ['**', '**'];
  if (key === 'italic') return ['*', '*'];
  if (key === 'underline') return ['<u>', '</u>'];
  return ['~~', '~~'];
}

function serializeAtoms(
  atoms: VisibleAtom[],
  selAtomStart: number,
  selAtomEnd: number
): { text: string; selStart: number; selEnd: number } {
  normalizeWhitespaceFlags(atoms);

  // Stack of currently open inline styles so shared outer styles stay open across mid-word transitions
  const openStack: InlineStyleKey[] = [];
  const styleOrder: InlineStyleKey[] = ['strike', 'underline', 'bold', 'italic'];

  let out = '';
  let newSelStart = -1;
  let newSelEnd = -1;

  const transitionTo = (target: StyleFlags) => {
    // Find the lowest index in openStack that must close (because target[style] is false)
    let closeFrom = openStack.length;
    for (let s = 0; s < openStack.length; s++) {
      if (!target[openStack[s]]) {
        closeFrom = s;
        break;
      }
    }
    // Close from top of stack down to closeFrom (LIFO guarantees strict nesting)
    while (openStack.length > closeFrom) {
      const top = openStack.pop()!;
      out += markerStrings(top)[1];
    }
    // Open any newly required styles in canonical order
    for (const key of styleOrder) {
      if (target[key] && !openStack.includes(key)) {
        out += markerStrings(key)[0];
        openStack.push(key);
      }
    }
  };

  let i = 0;
  while (i < atoms.length) {
    const runFlags = atoms[i].flags;
    let j = i + 1;
    while (j < atoms.length && flagsEqual(atoms[j].flags, runFlags)) {
      j++;
    }

    transitionTo(runFlags);

    for (let k = i; k < j; k++) {
      if (k === selAtomStart) newSelStart = out.length;
      out += atoms[k].text;
      if (k + 1 === selAtomEnd) newSelEnd = out.length;
    }

    i = j;
  }

  // Close all remaining open styles cleanly at end of line
  transitionTo({ bold: false, italic: false, underline: false, strike: false });

  if (newSelStart === -1) newSelStart = out.length;
  if (newSelEnd === -1) newSelEnd = newSelStart;

  return { text: out, selStart: newSelStart, selEnd: newSelEnd };
}

/**
 * Strips any leading Markdown block prefix (# , > , - , 1. ) so inline formatting
 * operates strictly on the line body and never wraps list bullets or heading hashes.
 */
export function getLineBlockPrefixLen(lineText: string): number {
  const heading = lineText.match(/^(#{1,4}\s+)/);
  if (heading) return heading[0].length;
  const quote = lineText.match(/^(\s*>\s?)/);
  if (quote) return quote[0].length;
  const ul = lineText.match(/^(\s*[-*+]\s+)/);
  if (ul) return ul[0].length;
  const ol = lineText.match(/^(\s*\d+\.\s+)/);
  if (ol) return ol[0].length;
  return 0;
}

export interface LineInlineToggleResult {
  lineText: string;
  selStart: number;
  selEnd: number;
  applied: boolean;
}

/**
 * Range-safe, nesting-safe inline style toggle on a single line.
 * Handles inside-span splitting, partial overlaps, combined bold+italic+underline+strike,
 * and never produces broken/mismatched Markdown markers.
 */
export function toggleInlineStyleOnLine(
  lineText: string,
  selStartInLine: number,
  selEndInLine: number,
  style: InlineStyleKey,
  forceValue?: boolean
): LineInlineToggleResult {
  const prefixLen = getLineBlockPrefixLen(lineText);
  const prefix = lineText.slice(0, prefixLen);
  const body = lineText.slice(prefixLen);

  const relStart = Math.max(0, selStartInLine - prefixLen);
  const relEnd = Math.max(relStart, selEndInLine - prefixLen);

  const nodes = parseInlineMarkdown(body);
  const atoms: VisibleAtom[] = [];
  flattenNodesToAtoms(
    body,
    0,
    body.length,
    nodes,
    { bold: false, italic: false, underline: false, strike: false },
    atoms
  );

  // Map source selection [relStart, relEnd) to visible atom indices [aStart, aEnd)
  let aStart = atoms.length;
  let aEnd = 0;

  if (relStart === relEnd) {
    // Collapsed cursor: find atom touching cursor and expand to word bounds
    let caretAtom = atoms.findIndex((a) => relStart >= a.srcFrom && relStart < a.srcTo);
    if (caretAtom === -1) {
      caretAtom = atoms.findIndex((a) => a.srcTo === relStart);
    }
    const isWordAtom = (a: VisibleAtom | undefined) =>
      !!a && !a.atomic && /[A-Za-z0-9'_'-]/.test(a.text);

    if (caretAtom !== -1 && (isWordAtom(atoms[caretAtom]) || isWordAtom(atoms[caretAtom - 1]))) {
      let wStart = isWordAtom(atoms[caretAtom]) ? caretAtom : caretAtom - 1;
      let wEnd = wStart + 1;
      while (wStart > 0 && isWordAtom(atoms[wStart - 1])) wStart--;
      while (wEnd < atoms.length && isWordAtom(atoms[wEnd])) wEnd++;
      aStart = wStart;
      aEnd = wEnd;
    } else {
      // Empty whitespace / EOL: insert empty pair at cursor
      const pair: Record<InlineStyleKey, [string, string]> = {
        bold: ['**', '**'],
        italic: ['*', '*'],
        underline: ['<u>', '</u>'],
        strike: ['~~', '~~'],
      };
      const [open, close] = pair[style];
      const nextBody = body.slice(0, relStart) + open + close + body.slice(relEnd);
      const pos = prefixLen + relStart + open.length;
      return { lineText: prefix + nextBody, selStart: pos, selEnd: pos, applied: true };
    }
  } else {
    for (let idx = 0; idx < atoms.length; idx++) {
      const a = atoms[idx];
      if (a.srcTo > relStart && a.srcFrom < relEnd) {
        if (idx < aStart) aStart = idx;
        if (idx + 1 > aEnd) aEnd = idx + 1;
      }
    }
    // Trim leading/trailing whitespace atoms from selection
    while (aStart < aEnd && !atoms[aStart].atomic && /^\s+$/.test(atoms[aStart].text)) aStart++;
    while (aEnd > aStart && !atoms[aEnd - 1].atomic && /^\s+$/.test(atoms[aEnd - 1].text)) aEnd--;
  }

  if (aStart >= aEnd) {
    return {
      lineText,
      selStart: selStartInLine,
      selEnd: selEndInLine,
      applied: false,
    };
  }

  const nonWsSelected = atoms
    .slice(aStart, aEnd)
    .filter((a) => a.atomic || !/^\s+$/.test(a.text));
  const allAlreadyStyled =
    nonWsSelected.length > 0 && nonWsSelected.every((a) => a.flags[style]);
  const nextVal = forceValue !== undefined ? forceValue : !allAlreadyStyled;

  for (let idx = aStart; idx < aEnd; idx++) {
    atoms[idx].flags[style] = nextVal;
  }

  const serialized = serializeAtoms(atoms, aStart, aEnd);
  return {
    lineText: prefix + serialized.text,
    selStart: prefixLen + serialized.selStart,
    selEnd: prefixLen + serialized.selEnd,
    applied: nextVal,
  };
}

export interface ActiveFormats {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
  headingLevel: 0 | 1 | 2 | 3 | 4;
  quote: boolean;
}

/**
 * Computes which formatting states are active for the current selection or cursor.
 * Used to highlight active buttons in the floating selection pill and BIU strip.
 */
export function detectActiveFormats(
  docText: string,
  selStart: number,
  selEnd: number
): ActiveFormats {
  const lineStart = docText.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const nextNl = docText.indexOf('\n', selStart);
  const lineEnd = nextNl === -1 ? docText.length : nextNl;
  const firstLine = docText.slice(lineStart, lineEnd);

  const hMatch = firstLine.match(/^(#{1,4})\s+/);
  const headingLevel = (hMatch ? hMatch[1].length : 0) as 0 | 1 | 2 | 3 | 4;
  const quote = /^\s*>\s?/.test(firstLine);

  const prefixLen = getLineBlockPrefixLen(firstLine);
  const body = firstLine.slice(prefixLen);
  const relStart = Math.max(0, selStart - lineStart - prefixLen);
  const relEnd = Math.max(
    relStart,
    Math.min(lineEnd, selEnd) - lineStart - prefixLen
  );

  const nodes = parseInlineMarkdown(body);
  const atoms: VisibleAtom[] = [];
  flattenNodesToAtoms(
    body,
    0,
    body.length,
    nodes,
    { bold: false, italic: false, underline: false, strike: false },
    atoms
  );

  let targetAtoms: VisibleAtom[] = [];
  if (relStart === relEnd) {
    const atom =
      atoms.find((a) => relStart >= a.srcFrom && relStart < a.srcTo) ||
      atoms.find((a) => a.srcTo === relStart);
    if (atom) targetAtoms = [atom];
  } else {
    targetAtoms = atoms.filter(
      (a) =>
        a.srcTo > relStart &&
        a.srcFrom < relEnd &&
        (a.atomic || !/^\s+$/.test(a.text))
    );
  }

  const allFlag = (k: InlineStyleKey) =>
    targetAtoms.length > 0 && targetAtoms.every((a) => a.flags[k]);

  const inCode = nodes.some(
    (n) => n.kind === 'code' && relStart >= n.from && relEnd <= n.to
  );

  return {
    bold: allFlag('bold'),
    italic: allFlag('italic'),
    underline: allFlag('underline'),
    strike: allFlag('strike'),
    code: inCode,
    headingLevel,
    quote,
  };
}

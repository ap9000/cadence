export type InlineStyleKey = 'bold' | 'italic' | 'underline' | 'strike';

export type BaseInlineNodeKind =
  | 'bold'
  | 'italic'
  | 'bold-italic'
  | 'underline'
  | 'strike'
  | 'code'
  | 'link';

export type InlineNodeKind =
  | BaseInlineNodeKind
  | 'highlight'
  | 'image'
  | 'wikilink'
  | 'footnote';

export interface InlineParseOptions {
  /** In `'fountain'` mode, `_word_` parses as `'underline'` and `[[...]]` is left for Fountain notes. */
  mode?: 'markdown' | 'fountain';
  /** Enable `[[WikiLink]]` / `[[target|label]]` parsing. Defaults to `true` in markdown mode, `false` in fountain mode. */
  wikilinks?: boolean;
  /** Enable `[^1]` footnote reference parsing. Defaults to `true` in markdown mode, `false` in fountain mode. */
  footnotes?: boolean;
}

export interface InlineNode<K extends InlineNodeKind = BaseInlineNodeKind> {
  kind: K;
  /** Offset relative to the parsed string */
  from: number;
  to: number;
  openLen: number;
  closeLen: number;
  children?: InlineNode<K>[];
  /** Target URL, wikilink target note, or footnote ID */
  target?: string;
  /** Display label or image alt text */
  label?: string;
}

export type RichInlineNode = InlineNode<InlineNodeKind>;

export interface StyleFlags {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
}

interface VisibleAtom {
  /** Raw source text for this atom (1 char for normal text, or full code/link/image/wikilink/footnote token) */
  text: string;
  /** Original [from, to) offset in the line body */
  srcFrom: number;
  srcTo: number;
  /** Whether this is an atomic literal (inline code / link / image / wikilink / footnote) that shouldn't be split */
  atomic: boolean;
  flags: StyleFlags;
}

const ESCAPABLE_RE = /[\\`*_{}[\]()#+\-.!~<>|]/;

function isEscaped(text: string, idx: number, min: number): boolean {
  let backslashes = 0;
  for (let p = idx - 1; p >= min && text[p] === '\\'; p--) {
    backslashes++;
  }
  return (backslashes & 1) === 1;
}

function isSingleStarAt(text: string, idx: number, min: number, max: number): boolean {
  if (idx < min || idx >= max || text[idx] !== '*') return false;
  if (isEscaped(text, idx, min)) return false;
  const prevIsStar = idx > min && text[idx - 1] === '*' && !isEscaped(text, idx - 1, min);
  const nextIsStar = idx + 1 < max && text[idx + 1] === '*';
  return !prevIsStar && !nextIsStar;
}

function isDoubleStarAt(text: string, idx: number, min: number, max: number): boolean {
  if (idx < min || idx + 1 >= max) return false;
  if (text[idx] !== '*' || text[idx + 1] !== '*') return false;
  if (isEscaped(text, idx, min)) return false;
  const prevIsStar = idx > min && text[idx - 1] === '*' && !isEscaped(text, idx - 1, min);
  const nextIsStar = idx + 2 < max && text[idx + 2] === '*';
  return !prevIsStar && !nextIsStar;
}

function skipInlineCode(text: string, idx: number, end: number, min: number): number {
  if (text[idx] === '`' && !isEscaped(text, idx, min)) {
    const closeTick = text.indexOf('`', idx + 1);
    if (closeTick !== -1 && closeTick < end) {
      return closeTick;
    }
  }
  return -1;
}

function findClosingTripleStar(text: string, start: number, end: number): number {
  for (let i = start; i + 2 < end; i++) {
    const codeEnd = skipInlineCode(text, i, end, start);
    if (codeEnd !== -1) {
      i = codeEnd;
      continue;
    }
    if (
      text[i] === '*' &&
      text[i + 1] === '*' &&
      text[i + 2] === '*' &&
      !isEscaped(text, i, start) &&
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
    const codeEnd = skipInlineCode(text, i, end, start);
    if (codeEnd !== -1) {
      i = codeEnd;
      continue;
    }
    if (
      text[i] === '*' &&
      text[i + 1] === '*' &&
      !isEscaped(text, i, start) &&
      i > start &&
      !/\s/.test(text[i - 1])
    ) {
      if (isDoubleStarAt(text, i, start, end)) {
        return i;
      }
      // Closing ** at the end of a *** run (e.g. **bold *italic***)
      if (i + 2 < end && text[i + 2] === '*' && (i + 3 >= end || text[i + 3] !== '*')) {
        return i + 1;
      }
    }
  }
  return -1;
}

function findClosingSingleStar(text: string, start: number, end: number): number {
  for (let i = start; i < end; i++) {
    const codeEnd = skipInlineCode(text, i, end, start);
    if (codeEnd !== -1) {
      i = codeEnd;
      continue;
    }
    if (text[i] === '*' && !isEscaped(text, i, start) && i > start && !/\s/.test(text[i - 1])) {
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
    const codeEnd = skipInlineCode(text, i, end, start);
    if (codeEnd !== -1) {
      i = codeEnd;
      continue;
    }
    if (isSingleStarAt(text, i, start, end)) count++;
  }
  return count;
}

function findClosingUnderscore(text: string, start: number, end: number): number {
  for (let i = start; i < end; i++) {
    const codeEnd = skipInlineCode(text, i, end, start);
    if (codeEnd !== -1) {
      i = codeEnd;
      continue;
    }
    if (
      text[i] === '_' &&
      !isEscaped(text, i, start) &&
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
    const codeEnd = skipInlineCode(text, i, end, start);
    if (codeEnd !== -1) {
      i = codeEnd;
      continue;
    }
    if (
      text[i] === '~' &&
      text[i + 1] === '~' &&
      !isEscaped(text, i, start) &&
      i > start &&
      !/\s/.test(text[i - 1])
    ) {
      return i;
    }
  }
  return -1;
}

function findClosingEquals(text: string, start: number, end: number): number {
  for (let i = start; i + 1 < end; i++) {
    const codeEnd = skipInlineCode(text, i, end, start);
    if (codeEnd !== -1) {
      i = codeEnd;
      continue;
    }
    if (
      text[i] === '=' &&
      text[i + 1] === '=' &&
      !isEscaped(text, i, start) &&
      i > start &&
      !/\s/.test(text[i - 1])
    ) {
      return i;
    }
  }
  return -1;
}

function findClosingUnderlineTag(text: string, start: number, end: number): number {
  let depth = 1;
  for (let i = start; i < end; i++) {
    const codeEnd = skipInlineCode(text, i, end, start);
    if (codeEnd !== -1) {
      i = codeEnd;
      continue;
    }
    if (text.startsWith('<u>', i) && !isEscaped(text, i, start)) {
      depth++;
      i += 2;
    } else if (text.startsWith('</u>', i) && !isEscaped(text, i, start)) {
      depth--;
      if (depth === 0) return i;
      i += 3;
    }
  }
  return -1;
}

/**
 * Matches `[label](url)` starting at bracket index `openBracket`, supporting escaped `\]`
 * in labels and balanced parentheses inside URLs (e.g. Wikipedia links).
 */
function matchBracketUrl(
  text: string,
  openBracket: number,
  end: number,
  allowEmptyLabel: boolean
): { closeBracket: number; closeParen: number; label: string; target: string } | null {
  if (openBracket >= end || text[openBracket] !== '[') return null;

  let closeBracket = -1;
  for (let j = openBracket + 1; j < end; j++) {
    if (text[j] === '\n') return null;
    if (text[j] === '\\' && j + 1 < end) {
      j++;
      continue;
    }
    if (text[j] === ']') {
      closeBracket = j;
      break;
    }
  }
  if (closeBracket === -1) return null;
  if (!allowEmptyLabel && closeBracket === openBracket + 1) return null;
  if (closeBracket + 1 >= end || text[closeBracket + 1] !== '(') return null;

  let parenDepth = 1;
  let closeParen = -1;
  for (let j = closeBracket + 2; j < end; j++) {
    if (text[j] === '\n') return null;
    if (text[j] === '\\' && j + 1 < end) {
      j++;
      continue;
    }
    if (text[j] === '(') parenDepth++;
    else if (text[j] === ')') {
      parenDepth--;
      if (parenDepth === 0) {
        closeParen = j;
        break;
      }
    }
  }
  if (closeParen === -1 || closeParen === closeBracket + 2) return null;

  const label = text.slice(openBracket + 1, closeBracket);
  const target = text.slice(closeBracket + 2, closeParen).trim();
  if (!target) return null;

  return { closeBracket, closeParen, label, target };
}

/**
 * Unescapes backslash-escaped Markdown punctuation in a plain-text segment.
 */
export function unescapeInlineMarkdown(text: string): string {
  return text.replace(/\\([\\`*_{}[\]()#+\-.!~<>|])/g, '$1');
}

/**
 * Recursive single-line inline Markdown/Fountain parser supporting:
 * - Escaped punctuation (`\*`, `\_`, `\[`, `` \` ``, etc.)
 * - Inline code (`` `...` ``)
 * - Images (`![alt](url)`)
 * - WikiLinks (`[[target]]` / `[[target|label]]`)
 * - Footnote references (`[^1]`)
 * - Links (`[label](url)`)
 * - Nested emphasis (`***bold italic***`, `**bold**`, `*italic*`, `_italic_` or `_underline_` in Fountain mode, `<u>underline</u>`, `~~strike~~`)
 */
export function parseInlineMarkdown(text: string): InlineNode[];
export function parseInlineMarkdown(text: string, options: InlineParseOptions): RichInlineNode[];
export function parseInlineMarkdown(text: string, start: number, end?: number): InlineNode[];
export function parseInlineMarkdown(
  text: string,
  start: number,
  end: number,
  options: InlineParseOptions
): RichInlineNode[];
export function parseInlineMarkdown(
  text: string,
  startOrOptions?: number | InlineParseOptions,
  endArg?: number,
  optionsArg?: InlineParseOptions
): RichInlineNode[] {
  const start = typeof startOrOptions === 'number' ? startOrOptions : 0;
  const end = typeof startOrOptions === 'number' ? (endArg ?? text.length) : text.length;
  const options: InlineParseOptions =
    typeof startOrOptions === 'object' && startOrOptions !== null
      ? startOrOptions
      : (optionsArg ?? {});

  const mode = options.mode ?? 'markdown';
  const enableWikilinks = options.wikilinks ?? mode !== 'fountain';
  const enableFootnotes = options.footnotes ?? mode !== 'fountain';

  const nodes: RichInlineNode[] = [];
  let i = start;

  while (i < end) {
    const ch = text[i];

    // 0. Backslash escape (`\*`, `\_`, `\[`, `` \` ``, etc.) — treat next char as literal
    if (ch === '\\' && i + 1 < end && ESCAPABLE_RE.test(text[i + 1])) {
      i += 2;
      continue;
    }

    // 1. Inline code (`...`) — literal, no nested parsing
    if (ch === '`') {
      const close = text.indexOf('`', i + 1);
      if (close !== -1 && close < end && close > i + 1) {
        nodes.push({ kind: 'code', from: i, to: close + 1, openLen: 1, closeLen: 1 });
        i = close + 1;
        continue;
      }
    }

    // 2. Image (![alt](url)) — MUST precede [label](url) so `!` isn't left stranded
    if (ch === '!' && i + 1 < end && text[i + 1] === '[') {
      const img = matchBracketUrl(text, i + 1, end, true);
      if (img) {
        const to = img.closeParen + 1;
        const closeLen = to - img.closeBracket; // "](url)"
        nodes.push({
          kind: 'image',
          from: i,
          to,
          openLen: 2, // "!["
          closeLen,
          label: img.label,
          target: img.target,
        });
        i = to;
        continue;
      }
    }

    // 3. WikiLink ([[target]] or [[target|label]])
    if (enableWikilinks && ch === '[' && i + 1 < end && text[i + 1] === '[') {
      const slice = text.slice(i, end);
      const m = slice.match(/^\[\[([^\]\n|]+?)(?:\|([^\]\n]+?))?\]\]/);
      if (m) {
        const totalLen = m[0].length;
        const target = m[1].trim();
        const label = (m[2] ?? m[1]).trim();
        const openLen = m[2] !== undefined ? 2 + m[1].length + 1 : 2;
        nodes.push({
          kind: 'wikilink',
          from: i,
          to: i + totalLen,
          openLen,
          closeLen: 2,
          target,
          label,
        });
        i += totalLen;
        continue;
      }
    }

    // 4. Footnote reference ([^id]) — exclude definition syntax `[^id]:`
    if (enableFootnotes && ch === '[' && i + 1 < end && text[i + 1] === '^') {
      const slice = text.slice(i, end);
      const m = slice.match(/^\[\^([^\]\s\n]+)\]/);
      if (m && text[i + m[0].length] !== ':') {
        const totalLen = m[0].length;
        nodes.push({
          kind: 'footnote',
          from: i,
          to: i + totalLen,
          openLen: 2,
          closeLen: 1,
          target: m[1],
          label: m[1],
        });
        i += totalLen;
        continue;
      }
    }

    // 5. Link ([label](url))
    if (ch === '[') {
      const link = matchBracketUrl(text, i, end, false);
      if (link) {
        const to = link.closeParen + 1;
        const closeLen = to - link.closeBracket; // "](url)"
        nodes.push({
          kind: 'link',
          from: i,
          to,
          openLen: 1,
          closeLen,
          label: link.label,
          target: link.target,
        });
        i = to;
        continue;
      }
    }

    // 6. Underline (<u>...</u>)
    if (ch === '<' && text.startsWith('<u>', i)) {
      const close = findClosingUnderlineTag(text, i + 3, end);
      if (close !== -1 && close > i + 3) {
        nodes.push({
          kind: 'underline',
          from: i,
          to: close + 4,
          openLen: 3,
          closeLen: 4,
          children: parseInlineMarkdown(text, i + 3, close, options),
        });
        i = close + 4;
        continue;
      }
    }

    // 7. Strikethrough (~~...~~)
    if (ch === '~' && i + 1 < end && text[i + 1] === '~' && i + 2 < end && !/\s/.test(text[i + 2])) {
      const close = findClosingTilde(text, i + 2, end);
      if (close !== -1 && close > i + 2) {
        nodes.push({
          kind: 'strike',
          from: i,
          to: close + 2,
          openLen: 2,
          closeLen: 2,
          children: parseInlineMarkdown(text, i + 2, close, options),
        });
        i = close + 2;
        continue;
      }
    }

    // 7b. Highlight (==...==)
    if (ch === '=' && i + 1 < end && text[i + 1] === '=' && i + 2 < end && !/\s/.test(text[i + 2])) {
      const close = findClosingEquals(text, i + 2, end);
      if (close !== -1 && close > i + 2) {
        nodes.push({
          kind: 'highlight',
          from: i,
          to: close + 2,
          openLen: 2,
          closeLen: 2,
          children: parseInlineMarkdown(text, i + 2, close, options),
        });
        i = close + 2;
        continue;
      }
    }

    // 8. Star emphasis (***, **, *)
    if (ch === '*') {
      // Case A: Starts with ***
      if (
        i + 2 < end &&
        text[i + 1] === '*' &&
        text[i + 2] === '*' &&
        i + 3 < end &&
        !/\s/.test(text[i + 3])
      ) {
        const close3 = findClosingTripleStar(text, i + 3, end);
        if (close3 !== -1 && close3 > i + 3) {
          nodes.push({
            kind: 'bold-italic',
            from: i,
            to: close3 + 3,
            openLen: 3,
            closeLen: 3,
            children: parseInlineMarkdown(text, i + 3, close3, options),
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
            children: parseInlineMarkdown(text, i + 2, close2, options),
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
            children: parseInlineMarkdown(text, i + 1, close1, options),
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
            children: parseInlineMarkdown(text, i + 2, close2, options),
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
            children: parseInlineMarkdown(text, i + 1, close1, options),
          });
          i = close1 + 1;
          continue;
        }
      }
    }

    // 9. Underscore emphasis: `_..._` is underline in Fountain mode, italic in Markdown mode
    if (
      ch === '_' &&
      (i === start || !/[A-Za-z0-9_]/.test(text[i - 1])) &&
      i + 1 < end &&
      !/\s/.test(text[i + 1])
    ) {
      const closeU = findClosingUnderscore(text, i + 1, end);
      if (closeU !== -1 && closeU > i + 1) {
        nodes.push({
          kind: mode === 'fountain' ? 'underline' : 'italic',
          from: i,
          to: closeU + 1,
          openLen: 1,
          closeLen: 1,
          children: parseInlineMarkdown(text, i + 1, closeU, options),
        });
        i = closeU + 1;
        continue;
      }
    }

    i++;
  }

  return nodes;
}

/**
 * Extracts inline `#tag` and `#nested/subtopic` tags from a single line of Markdown,
 * ignoring headings (`^#{1,6}\s`), inline code spans, and link/image URLs.
 */
export function extractInlineTagsFromLine(line: string): string[] {
  if (/^\s*#{1,6}\s+/.test(line)) return [];

  // Mask inline code and markdown links/images so `#anchor` in URLs or `#comment` in code isn't captured
  const nodes = parseInlineMarkdown(line, { wikilinks: false, footnotes: false });
  const maskedChars = line.split('');
  for (const node of nodes) {
    if (node.kind === 'code' || node.kind === 'link' || node.kind === 'image') {
      for (let k = node.from; k < node.to; k++) {
        maskedChars[k] = ' ';
      }
    }
  }
  const masked = maskedChars
    .join('')
    // Also mask bare URLs containing #anchors
    .replace(/https?:\/\/\S+/gi, (u) => ' '.repeat(u.length));

  const tags: string[] = [];
  const tagRe = /(?:^|[\s([{"',;])#([A-Za-z][A-Za-z0-9_-]*(?:\/[A-Za-z0-9_-]+)*)(?=$|[\s.,;:!?)\]}"'])/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(masked)) !== null) {
    tags.push(m[1]);
  }
  return tags;
}

function flattenNodesToAtoms(
  text: string,
  start: number,
  end: number,
  nodes: RichInlineNode[],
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

    if (
      node.kind === 'code' ||
      node.kind === 'link' ||
      node.kind === 'image' ||
      node.kind === 'wikilink' ||
      node.kind === 'footnote'
    ) {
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
    let closeFrom = openStack.length;
    for (let s = 0; s < openStack.length; s++) {
      if (!target[openStack[s]]) {
        closeFrom = s;
        break;
      }
    }
    while (openStack.length > closeFrom) {
      const top = openStack.pop()!;
      out += markerStrings(top)[1];
    }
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

  transitionTo({ bold: false, italic: false, underline: false, strike: false });

  if (newSelStart === -1) newSelStart = out.length;
  if (newSelEnd === -1) newSelEnd = newSelStart;

  return { text: out, selStart: newSelStart, selEnd: newSelEnd };
}

/**
 * Strips any leading Markdown block prefix (# , > , - [ ] , - , 1. ) so inline formatting
 * operates strictly on the line body and never wraps list bullets or heading hashes.
 */
export function getLineBlockPrefixLen(lineText: string): number {
  const heading = lineText.match(/^(#{1,6}\s+)/);
  if (heading) return heading[0].length;
  const quote = lineText.match(/^(\s*>\s?)/);
  if (quote) return quote[0].length;
  const task = lineText.match(/^(\s*[-*+]\s+\[[ xX]\]\s+)/);
  if (task) return task[0].length;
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

  let aStart = atoms.length;
  let aEnd = 0;

  if (relStart === relEnd) {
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
  highlight: boolean;
  code: boolean;
  headingLevel: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  quote: boolean;
  callout: boolean;
  bulletList: boolean;
  numberedList: boolean;
  checklist: boolean;
  align: 'left' | 'center' | 'right';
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

  const alignMatch = firstLine.match(
    /^\s*<(?:p|div)\s+align=["'](left|center|right)["']\s*>([\s\S]*)<\/(?:p|div)>\s*$/i
  );
  const align = (
    alignMatch ? alignMatch[1].toLowerCase() : 'left'
  ) as 'left' | 'center' | 'right';
  const effectiveLine = alignMatch ? alignMatch[2] : firstLine;

  const hMatch = effectiveLine.match(/^(#{1,6})\s+/);
  const headingLevel = (hMatch ? hMatch[1].length : 0) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
  const callout = /^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(effectiveLine);
  const quote = !callout && /^\s*>\s?/.test(effectiveLine);
  const checklist =
    /^\s*[-*+]\s+\[[ xX]\](\s+|$)/.test(effectiveLine) || /^\s*\[[ xX]\]\s+/.test(effectiveLine);
  const bulletList = !checklist && /^\s*[-*+]\s+/.test(effectiveLine);
  const numberedList = /^\s*\d+\.\s+/.test(effectiveLine);

  const prefixLen = getLineBlockPrefixLen(firstLine);
  const body = firstLine.slice(prefixLen);
  const relStart = Math.max(0, selStart - lineStart - prefixLen);
  const relEnd = Math.max(
    relStart,
    Math.min(lineEnd, selEnd) - lineStart - prefixLen
  );

  const nodes = parseInlineMarkdown(body, { mode: 'markdown' });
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
  const inHighlight = nodes.some(
    (n) => n.kind === 'highlight' && relStart >= n.from && relEnd <= n.to
  );

  return {
    bold: allFlag('bold'),
    italic: allFlag('italic'),
    underline: allFlag('underline'),
    strike: allFlag('strike'),
    highlight: inHighlight,
    code: inCode,
    headingLevel,
    quote,
    callout,
    bulletList,
    numberedList,
    checklist,
    align,
  };
}

import type { CadenceStats, DocKind, StyleIssue } from '../types';
import { parseFountain } from './fountain';
import { parseAvScript } from './avScript';
import { tagWord, type PosTag } from './posTagger';

const FILLER_PHRASES: { pattern: RegExp; message: string; suggestion: string }[] = [
  { pattern: /\b(very|really|actually|basically|literally|totally|simply|just)\b/gi, message: 'Filler / intensifier', suggestion: 'Cut or replace with a sharper verb or noun' },
  { pattern: /\b(kind of|sort of|a bit of|in order to|due to the fact that)\b/gi, message: 'Wordy hedge', suggestion: 'Tighten to direct phrasing' },
  { pattern: /\b(it is important to note that|it's worth noting that|needless to say|that being said)\b/gi, message: 'Throat-clearing phrase', suggestion: 'Start directly with the claim' },
];

const CLICHE_PHRASES: { pattern: RegExp; message: string; suggestion: string }[] = [
  { pattern: /\b(at the end of the day|think outside the box|game[- ]changer|move the needle|double[- ]edged sword|low[- ]hanging fruit)\b/gi, message: 'Overused cliché', suggestion: 'Use a concrete image from your own voice' },
  { pattern: /\b(delve into|rich tapestry|in today's fast-paced world|testament to|unlock the power of|ever-evolving landscape)\b/gi, message: 'AI-ish cliché phrase', suggestion: 'Rewrite in plain, specific language' },
];

const PASSIVE_RE = /\b(is|are|was|were|be|been|being)\s+([a-z]{3,}(?:ed|en|wn|lt|nt))\b/gi;

// Visual cues that reset AV visual-drought timers (audio-only cues like SFX/MUSIC do not)
const AV_ANY_CUE_RE = /^\[[A-Z][A-Z0-9\-\s]*:.*\]$|^\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD|CUE)\b.*\]$/i;
const AV_VISUAL_CUE_RE = /^\[(VISUAL|B-ROLL|GFX|CUT|SHOT|ON SCREEN|LOWER THIRD|CAM|CAMERA|ANGLE|GRAPHIC|TITLE|SCREEN|DEMO)\b.*\]$/i;

// Common English, academic, and screenwriting abbreviations that end with a period
const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'rev', 'gen', 'col', 'lt', 'capt', 'sgt',
  'gov', 'sen', 'rep', 'vs', 'v', 'etc', 'eg', 'ie', 'am', 'pm', 'us', 'usa', 'uk', 'eu',
  'phd', 'md', 'ba', 'ma', 'no', 'vol', 'fig', 'ch', 'sec', 'inc', 'ltd', 'corp', 'co',
  'jan', 'feb', 'mar', 'apr', 'aug', 'sept', 'sep', 'oct', 'nov', 'dec',
  'int', 'ext', 'est', 'os', 'vo', 'oc', "cont'd", 'contd',
]);

export type WordClass = 'plain' | 'noun' | 'verb' | 'adj' | 'adv' | 'conj' | 'prep';

/**
 * Classifies an English word into a POS syntax-highlight class using `posTagger.ts`.
 */
export function classifyWord(rawWord: string, prevWord?: string, nextWord?: string): WordClass {
  const tag: PosTag = tagWord(rawWord, prevWord, nextWord);
  return tag === 'other' ? 'plain' : tag;
}

/**
 * Precomputes 0-indexed start offset of every line for O(log N) `offsetToLine` lookups.
 */
function buildLineStarts(content: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '\n') {
      starts.push(i + 1);
    }
  }
  return starts;
}

/**
 * O(log N) binary search mapping a character offset to a 1-indexed line number.
 */
function offsetToLine(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo + 1;
}

export interface SentenceSpan {
  text: string;
  startOffset: number;
  endOffset: number;
}

/**
 * Checks whether a period at `dotIdx` is part of an abbreviation, initialism (`U.S.`, `e.g.`, `i.e.`,
 * `O.S.`, `V.O.`), decimal number (`3.14`), or ellipsis (`...`).
 */
function isNonTerminalPeriod(text: string, dotIdx: number): boolean {
  const prev = dotIdx > 0 ? text[dotIdx - 1] : '';
  const next = dotIdx + 1 < text.length ? text[dotIdx + 1] : '';

  // Decimal number or version string (e.g. 3.14, v2.0)
  if (/\d/.test(prev) && /\d/.test(next)) {
    return true;
  }

  // Ellipsis (`...`)
  if (prev === '.' || next === '.') {
    // Only allow the final dot of an ellipsis to terminate if followed by whitespace + uppercase/EOF
    if (next === '.') return true;
    const after = text.slice(dotIdx + 1);
    const wsNext = after.match(/^[)"'\]”’]*\s+(\S)/);
    if (wsNext && /^[a-z]/.test(wsNext[1])) {
      return true;
    }
    return false;
  }

  // Extract token immediately preceding the period (allowing internal dots/slashes/apostrophes)
  let tokenStart = dotIdx - 1;
  while (tokenStart >= 0 && /[A-Za-z0-9'./]/.test(text[tokenStart])) {
    tokenStart--;
  }
  const token = text.slice(tokenStart + 1, dotIdx + 1);
  const compact = token.replace(/[.]/g, '').toLowerCase();

  // Multi-part initialism like U.S., U.K., e.g., i.e., O.S., V.O., Ph.D., a.m., p.m.
  if (/^(?:[A-Za-z]\.){2,}$/.test(token)) {
    return true;
  }

  // Single-letter middle initial or first part of an initialism (e.g. "J. K. Rowling", "U.S.")
  if (/^[A-Za-z]\.$/.test(token)) {
    // If followed immediately by another letter+dot ("e.g.", "U.S.") or space+capitalized word
    if (/[A-Za-z]/.test(next)) return true;
    const after = text.slice(dotIdx + 1);
    if (/^\s+[A-Z]/.test(after)) return true;
  }

  // Known abbreviation list (Mr., Dr., vs., etc., INT., EXT., CONT'D, ...)
  if (ABBREVIATIONS.has(compact)) {
    return true;
  }

  // Slash abbreviations like INT./EXT. or I/E.
  if (/^(?:int\.\/ext\.|int\/ext\.|i\/e\.)$/i.test(token)) {
    return true;
  }

  // Domain / filename dots (e.g. example.com, script.av.md) where no space follows the dot
  if (/[A-Za-z0-9]/.test(next)) {
    return true;
  }

  return false;
}

/**
 * Splits prose into sentence spans with exact `[startOffset, endOffset)` offsets,
 * respecting abbreviations (`Mr.`, `Dr.`, `e.g.`, `U.S.`, `INT.`, `O.S.`, `CONT'D`),
 * decimal numbers (`3.14`), and ellipses (`...`).
 */
export function splitSentences(text: string): SentenceSpan[] {
  const sentences: SentenceSpan[] = [];
  const len = text.length;
  let segStart = 0;

  const pushSpan = (from: number, to: number) => {
    let s = from;
    let e = to;
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    if (e > s) {
      sentences.push({
        text: text.slice(s, e),
        startOffset: s,
        endOffset: e,
      });
    }
  };

  for (let i = 0; i < len; i++) {
    const ch = text[i];

    // Blank line / paragraph break ends current sentence
    if (ch === '\n') {
      let j = i + 1;
      while (j < len && (text[j] === ' ' || text[j] === '\t')) j++;
      if (j < len && text[j] === '\n') {
        pushSpan(segStart, i);
        while (j < len && /\s/.test(text[j])) j++;
        segStart = j;
        i = j - 1;
      }
      continue;
    }

    if (ch === '!' || ch === '?' || ch === '.') {
      if (ch === '.' && isNonTerminalPeriod(text, i)) {
        continue;
      }

      // Consume trailing repeated punctuation (`?!`, `...`) and closing quotes/brackets
      let end = i + 1;
      while (end < len && (text[end] === '!' || text[end] === '?' || text[end] === '.')) {
        end++;
      }
      while (end < len && /["')\]”’]/.test(text[end])) {
        end++;
      }

      // Require boundary (EOF, whitespace, or newline) after terminal punctuation
      if (end >= len || /\s/.test(text[end])) {
        pushSpan(segStart, end);
        segStart = end;
        i = end - 1;
      }
    }
  }

  if (segStart < len) {
    pushSpan(segStart, len);
  }

  return sentences;
}

/**
 * Strips non-prose markup (YAML frontmatter, Markdown syntax & link URLs, Fountain title pages,
 * `[[notes]]`, `/* boneyard *\/`, and AV `[CUE: ...]` tags) so word counts reflect actual prose.
 */
export function stripMarkupForWordCount(content: string, kind: DocKind = 'markdown'): string {
  let text = content.replace(/\r\n/g, '\n');

  // 1. Strip YAML frontmatter at top of document
  text = text.replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/, '');

  // 2. Kind-specific stripping
  if (kind === 'fountain') {
    // Strip Fountain title page key: value block at top
    const lines = text.split('\n');
    let startIdx = 0;
    let foundMeta = false;
    while (startIdx < lines.length) {
      const line = lines[startIdx];
      if (!line.trim()) {
        if (foundMeta) startIdx++;
        break;
      }
      if (/^(?:Title|Credit|Author|Authors|Source|Notes|Draft date|Date|Contact|Copyright)\s*:/i.test(line)) {
        foundMeta = true;
        startIdx++;
      } else if (foundMeta && /^(?: {2,}|\t)/.test(line)) {
        // Multi-line title page value continuation
        startIdx++;
      } else {
        break;
      }
    }
    if (foundMeta) {
      text = lines.slice(startIdx).join('\n');
    }

    // Strip /* boneyard */ comments and [[notes]]
    text = text.replace(/\/\*[\s\S]*?\*\//g, ' ');
    text = text.replace(/\[\[[\s\S]*?\]\]/g, ' ');
  } else if (kind === 'av') {
    // Strip AV [CUE: ...] brackets (both full-line and inline cues)
    text = text.replace(
      /\[(?:VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD|CUE|CAM|CAMERA|ANGLE|GRAPHIC|TITLE|SCREEN|DEMO)[^\]\n]*\]/gi,
      ' '
    );
  }

  // 3. Markdown / inline syntax stripping
  // Fenced code delimiter lines (keep code words if any, strip the ```lang markers)
  text = text.replace(/^\s*(?:`{3,}|~{3,})[^\n]*$/gm, '');
  // Images ![alt](url) -> strip completely so URLs don't count
  text = text.replace(/!\[[^\]\n]*\]\([^)\n]+\)/g, ' ');
  // Links [text](url) -> keep visible link text only
  text = text.replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1');
  // WikiLinks [[target|label]] -> label; [[target]] -> target
  text = text.replace(/\[\[[^\]\n|]+\|([^\]\n]+)\]\]/g, '$1');
  text = text.replace(/\[\[([^\]\n]+)\]\]/g, '$1');
  // Footnote refs [^1] and definition markers [^1]:
  text = text.replace(/^\[\^[^\]\s]+\]:\s*/gm, '');
  text = text.replace(/\[\^[^\]\s]+\]/g, '');
  // Headings, blockquotes, horizontal rules, list bullets, task checkboxes, table separators
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/^\s*>\s*(?:\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\])?/gim, '');
  text = text.replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '');
  text = text.replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/gm, '');
  text = text.replace(/^\s*\d+\.\s+/gm, '');
  text = text.replace(/^\s*\|?[\s:-]+\|[\s|:-]*$/gm, '');
  text = text.replace(/\|/g, ' ');
  // HTML inline tags like <u>, </u>
  text = text.replace(/<\/?[a-z][^>]*>/gi, '');
  // Inline formatting markers (**, *, ~~, __, _, `)
  text = text.replace(/(\*{1,3}|~~|`)/g, '');
  text = text.replace(/(^|[\s([{"'])_+|_+($|[\s.,;:!?)\]}"'])/g, '$1$2');

  return text;
}

/**
 * Counts real prose words after stripping markup for the given document kind.
 * Tokens containing no letters or digits (e.g. `---`, `—`, `&`) are excluded.
 */
export function countWords(content: string, kind: DocKind = 'markdown'): number {
  const clean = stripMarkupForWordCount(content, kind).trim();
  if (!clean) return 0;
  return clean.split(/\s+/).filter((tok) => /[A-Za-z0-9\u00C0-\u024F]/.test(tok)).length;
}

/**
 * Builds the set of 1-indexed lines that should be skipped by prose style checks
 * (YAML frontmatter, fenced code blocks, AV cue lines, Fountain title page/headings/notes/boneyard).
 */
function buildSkippedStyleLines(lines: string[], kind: DocKind): Set<number> {
  const skip = new Set<number>();

  // Skip YAML frontmatter
  if (lines.length >= 3 && lines[0].trim() === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---' || lines[i].trim() === '...') {
        for (let k = 0; k <= i; k++) skip.add(k + 1);
        break;
      }
    }
  }

  // Skip Fountain title page
  if (kind === 'fountain') {
    let i = 0;
    let foundMeta = false;
    while (i < lines.length) {
      const trimmed = lines[i].trim();
      if (!trimmed) break;
      if (/^(?:Title|Credit|Author|Authors|Source|Notes|Draft date|Date|Contact|Copyright)\s*:/i.test(trimmed)) {
        foundMeta = true;
        skip.add(i + 1);
        i++;
      } else if (foundMeta && /^(?: {2,}|\t)/.test(lines[i])) {
        skip.add(i + 1);
        i++;
      } else {
        break;
      }
    }
  }

  let inFence = false;
  let inBoneyard = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const trimmed = lines[idx].trim();

    if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      skip.add(lineNum);
      continue;
    }
    if (inFence) {
      skip.add(lineNum);
      continue;
    }

    if (kind === 'fountain') {
      if (inBoneyard) {
        skip.add(lineNum);
        if (trimmed.includes('*/')) inBoneyard = false;
        continue;
      }
      if (trimmed.startsWith('/*')) {
        skip.add(lineNum);
        if (!trimmed.includes('*/')) inBoneyard = true;
        continue;
      }
      if (
        /^(?:INT\.|EXT\.|EST\.|INT\.\/EXT\.|INT\/EXT\.|I\/E\.)/i.test(trimmed) ||
        (trimmed.startsWith('[[') && trimmed.endsWith(']]')) ||
        trimmed.startsWith('#') ||
        trimmed.startsWith('=')
      ) {
        skip.add(lineNum);
      }
    }

    if (kind === 'av') {
      if (AV_ANY_CUE_RE.test(trimmed) || /^#{1,6}\s+/.test(trimmed)) {
        skip.add(lineNum);
      }
    }
  }

  return skip;
}

export function analyzeStyle(
  content: string,
  kind: DocKind = 'markdown',
  speakingWpm = 145
): StyleIssue[] {
  const issues: StyleIssue[] = [];
  let seq = 0;

  const lines = content.split('\n');
  const lineStarts = buildLineStarts(content);
  const skipLines = buildSkippedStyleLines(lines, kind);

  // 1. Filler phrases
  for (const rule of FILLER_PHRASES) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(content)) !== null) {
      const line = offsetToLine(lineStarts, m.index);
      if (skipLines.has(line)) continue;
      issues.push({
        id: `iss-${++seq}`,
        category: 'filler',
        match: m[0],
        message: rule.message,
        suggestion: rule.suggestion,
        line,
        startOffset: m.index,
        endOffset: m.index + m[0].length,
      });
    }
  }

  // 2. Clichés & AI-tells
  for (const rule of CLICHE_PHRASES) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(content)) !== null) {
      const line = offsetToLine(lineStarts, m.index);
      if (skipLines.has(line)) continue;
      issues.push({
        id: `iss-${++seq}`,
        category: 'cliche',
        match: m[0],
        message: rule.message,
        suggestion: rule.suggestion,
        line,
        startOffset: m.index,
        endOffset: m.index + m[0].length,
      });
    }
  }

  // 3. Passive voice
  PASSIVE_RE.lastIndex = 0;
  let pm: RegExpExecArray | null;
  while ((pm = PASSIVE_RE.exec(content)) !== null) {
    const line = offsetToLine(lineStarts, pm.index);
    if (skipLines.has(line)) continue;
    issues.push({
      id: `iss-${++seq}`,
      category: 'passive',
      match: pm[0],
      message: 'Possible passive voice',
      suggestion: 'Consider putting the actor first with an active verb',
      line,
      startOffset: pm.index,
      endOffset: pm.index + pm[0].length,
    });
  }

  // 4. Sentence-length checks using abbreviation-aware sentence splitter
  const sentenceSpans = splitSentences(content);
  for (const span of sentenceSpans) {
    const line = offsetToLine(lineStarts, span.startOffset);
    if (skipLines.has(line)) continue;

    // Strip any embedded inline cues/markdown before measuring sentence length
    const words = stripMarkupForWordCount(span.text, kind)
      .trim()
      .split(/\s+/)
      .filter((tok) => /[A-Za-z0-9\u00C0-\u024F]/.test(tok));

    if (kind === 'av') {
      if (words.length > 22) {
        issues.push({
          id: `iss-${++seq}`,
          category: 'breath',
          match: `${words.slice(0, 6).join(' ')}… (${words.length} words)`,
          message: `Breath check: ${words.length} spoken words in one sentence`,
          suggestion: 'Keep spoken sentences under 22 words for natural delivery',
          line,
          startOffset: span.startOffset,
          endOffset: span.endOffset,
        });
      }
    } else if (words.length > 34) {
      issues.push({
        id: `iss-${++seq}`,
        category: 'long-sentence',
        match: `${words.slice(0, 6).join(' ')}… (${words.length} words)`,
        message: `Long sentence (${words.length} words)`,
        suggestion: 'Split into two beats for stronger cadence',
        line,
        startOffset: span.startOffset,
        endOffset: span.endOffset,
      });
    }
  }

  // 5. AV Script-specific checks: Visual Droughts (>12s / >30 spoken words) & Hook > 30s
  if (kind === 'av') {
    const wpm = Math.max(80, speakingWpm);
    const droughtWordThreshold = Math.min(30, Math.round((12 / 60) * wpm));

    let dryWords = 0;
    let dryStartLine = -1;
    let dryStartOffset = -1;
    let dryEndOffset = -1;

    const flushDrought = () => {
      if (dryWords > droughtWordThreshold && dryStartLine !== -1) {
        const sec = Math.round((dryWords / wpm) * 60);
        issues.push({
          id: `iss-${++seq}`,
          category: 'visual-drought',
          match: `${dryWords} spoken words (~${sec}s) without a visual cue`,
          message: `Visual drought (${dryWords} words / ~${sec}s without a visual, B-roll, or GFX cue)`,
          suggestion: 'Drop in a [VISUAL:], [B-ROLL:], or [GFX:] cue to reset viewer attention',
          line: dryStartLine,
          startOffset: dryStartOffset,
          endOffset: Math.max(dryStartOffset, dryEndOffset),
        });
      }
      dryWords = 0;
      dryStartLine = -1;
      dryStartOffset = -1;
      dryEndOffset = -1;
    };

    // Track opening hook beat length
    let firstBeatLine = -1;
    let firstBeatOffset = 0;
    let firstBeatEndOffset = 0;
    let firstBeatLabel = 'Opening Hook';
    let inFirstBeat = false;
    let hookWords = 0;
    let beatCount = 0;

    for (let idx = 0; idx < lines.length; idx++) {
      const lineNum = idx + 1;
      const raw = lines[idx];
      const trimmed = raw.trim();
      const lineStart = lineStarts[idx];
      const lineEnd = lineStart + raw.length;

      if (!trimmed) continue;

      // H1 title
      if (/^#\s+/.test(trimmed)) {
        continue;
      }

      // Beat heading (## / ###)
      const beatMatch = trimmed.match(/^#{2,3}\s+(.+)$/);
      if (beatMatch) {
        flushDrought();
        beatCount++;
        if (beatCount === 1) {
          inFirstBeat = true;
          firstBeatLine = lineNum;
          firstBeatOffset = lineStart;
          firstBeatEndOffset = lineEnd;
          firstBeatLabel = beatMatch[1].trim();
        } else {
          inFirstBeat = false;
        }
        continue;
      }

      // Visual cue resets drought
      if (AV_VISUAL_CUE_RE.test(trimmed)) {
        flushDrought();
        continue;
      }

      // Other cue lines (e.g. [SFX:], [MUSIC:]) are not spoken words
      if (AV_ANY_CUE_RE.test(trimmed)) {
        continue;
      }

      // Spoken line
      const lineWords = countWords(trimmed, 'av');
      if (lineWords > 0) {
        if (beatCount === 0) {
          // Script starts directly with spoken lines before any ## beat
          beatCount = 1;
          inFirstBeat = true;
          firstBeatLine = lineNum;
          firstBeatOffset = lineStart;
          firstBeatEndOffset = lineEnd;
        }
        if (inFirstBeat) {
          hookWords += lineWords;
        }

        if (dryStartLine === -1) {
          dryStartLine = lineNum;
          dryStartOffset = lineStart;
        }
        dryWords += lineWords;
        dryEndOffset = lineEnd;
      }
    }

    flushDrought();

    // Flag opening hook if it runs longer than 30 seconds
    if (firstBeatLine !== -1 && hookWords > 0) {
      const hookSec = Math.round((hookWords / wpm) * 60);
      if (hookSec > 30) {
        const targetWords = Math.round((30 / 60) * wpm);
        issues.push({
          id: `iss-${++seq}`,
          category: 'hook-length',
          match: `${firstBeatLabel} (~${hookSec}s / ${hookWords} words)`,
          message: `Hook exceeds 30s (~${hookSec}s, ${hookWords} spoken words)`,
          suggestion: `Trim opening beat under 30s (~${targetWords} words) to hold viewer retention`,
          line: firstBeatLine,
          startOffset: firstBeatOffset,
          endOffset: firstBeatEndOffset,
        });
      }
    }
  }

  issues.sort((a, b) => a.startOffset - b.startOffset);
  return issues;
}

export function computeCadenceStats(content: string, kind: DocKind, speakingWpm = 145): CadenceStats {
  const cleanText = stripMarkupForWordCount(content, kind).trim();
  const words = countWords(content, kind);
  const characters = content.length;
  const paragraphs = cleanText
    ? cleanText
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter(Boolean).length
    : 0;

  const sentenceSpans = cleanText ? splitSentences(cleanText) : [];
  const sentenceLengths = sentenceSpans
    .map(
      (s) =>
        s.text
          .trim()
          .split(/\s+/)
          .filter((tok) => /[A-Za-z0-9\u00C0-\u024F]/.test(tok)).length
    )
    .filter((n) => n > 0);

  const sentences = sentenceLengths.length;
  const avgSentenceLength =
    sentences > 0 ? Math.round((sentenceLengths.reduce((a, b) => a + b, 0) / sentences) * 10) / 10 : 0;

  let sentenceLengthVariance: CadenceStats['sentenceLengthVariance'] = 'balanced';
  if (sentences >= 3) {
    const variance =
      sentenceLengths.reduce((acc, n) => acc + Math.pow(n - avgSentenceLength, 2), 0) / sentences;
    const std = Math.sqrt(variance);
    if (avgSentenceLength < 11) sentenceLengthVariance = 'punchy';
    else if (std < 3.5) sentenceLengthVariance = 'monotone';
    else if (std > 8) sentenceLengthVariance = 'flowing';
    else sentenceLengthVariance = 'balanced';
  }

  let spokenWords = words;
  let spokenDurationSec = words === 0 ? 0 : Math.round((words / Math.max(80, speakingWpm)) * 60);
  let scriptPages = 0;
  let sceneCount = 0;

  if (kind === 'av') {
    const av = parseAvScript(content, speakingWpm);
    spokenWords = av.totalSpokenWords;
    spokenDurationSec = av.totalDurationSec;
    sceneCount = av.beats.filter((b) => b.level === 2).length;
  } else if (kind === 'fountain') {
    const ft = parseFountain(content);
    scriptPages = ft.estimatedPages;
    sceneCount = ft.scenes.filter((s) => s.kind === 'scene').length;
    spokenDurationSec = Math.round(ft.estimatedPages * 60);
  }

  return {
    words,
    spokenWords,
    characters,
    sentences,
    paragraphs,
    avgSentenceLength,
    readingMinutes: words === 0 ? 0 : Math.max(1, Math.round(words / 225)),
    spokenDurationSec,
    scriptPages,
    sceneCount,
    sentenceLengthVariance,
  };
}

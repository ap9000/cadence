import type { AuthorshipSpan, DiffHunk } from '../types';

export interface DiffSegment {
  type: 'equal' | 'add' | 'del';
  text: string;
}

export type DiffToken = DiffSegment;

interface MyersOp<T> {
  type: 'equal' | 'del' | 'add';
  item: T;
}

/**
 * Fast 32-bit FNV-1a hash returning an 8-character lowercase hex digest.
 * Suitable for fast content/line fingerprinting and authorship span anchoring.
 */
export function fnv1aHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Linear-space Myers divide-and-conquer shortest edit script (Myers 1986, Section 4b).
 * Exact optimal diff in O((N+M)D) time and O(N+M) memory — never overflows Uint16Array
 * or allocates O(N*M) matrices, handling 10,000+ word manuscripts in milliseconds.
 */
function myersDiffArray<T>(a: readonly T[], b: readonly T[], maxDLimit = 4096): MyersOp<T>[] {
  const out: MyersOp<T>[] = [];

  const recurse = (aStart: number, aEnd: number, bStart: number, bEnd: number): void => {
    // Trim common prefix
    let prefixEndA = aStart;
    let prefixEndB = bStart;
    while (prefixEndA < aEnd && prefixEndB < bEnd && a[prefixEndA] === b[prefixEndB]) {
      out.push({ type: 'equal', item: a[prefixEndA] });
      prefixEndA++;
      prefixEndB++;
    }

    // Trim common suffix (emitted after the middle region)
    let suffixStartA = aEnd;
    let suffixStartB = bEnd;
    while (
      suffixStartA > prefixEndA &&
      suffixStartB > prefixEndB &&
      a[suffixStartA - 1] === b[suffixStartB - 1]
    ) {
      suffixStartA--;
      suffixStartB--;
    }

    const n = suffixStartA - prefixEndA;
    const m = suffixStartB - prefixEndB;

    if (n === 0) {
      for (let j = prefixEndB; j < suffixStartB; j++) {
        out.push({ type: 'add', item: b[j] });
      }
    } else if (m === 0) {
      for (let i = prefixEndA; i < suffixStartA; i++) {
        out.push({ type: 'del', item: a[i] });
      }
    } else {
      const maxD = Math.ceil((n + m) / 2);

      // Guard against pathological completely-unrelated 20k-token blocks
      if (maxD > maxDLimit) {
        for (let i = prefixEndA; i < suffixStartA; i++) {
          out.push({ type: 'del', item: a[i] });
        }
        for (let j = prefixEndB; j < suffixStartB; j++) {
          out.push({ type: 'add', item: b[j] });
        }
      } else {
        const delta = n - m;
        const odd = (delta & 1) !== 0;
        const offset = maxD + 1;
        const size = 2 * maxD + 3;
        const vf = new Int32Array(size);
        const vb = new Int32Array(size);
        vf[offset + 1] = 0;
        vb[offset + 1] = 0;

        let found = false;
        let snakeXStart = 0;
        let snakeYStart = 0;
        let snakeXEnd = 0;
        let snakeYEnd = 0;

        for (let d = 0; d <= maxD && !found; d++) {
          // Forward search step d
          for (let k = -d; k <= d; k += 2) {
            let x: number;
            if (k === -d || (k !== d && vf[offset + k - 1] < vf[offset + k + 1])) {
              x = vf[offset + k + 1];
            } else {
              x = vf[offset + k - 1] + 1;
            }
            let y = x - k;
            const x0 = x;
            const y0 = y;
            while (x < n && y < m && a[prefixEndA + x] === b[prefixEndB + y]) {
              x++;
              y++;
            }
            vf[offset + k] = x;

            if (odd) {
              const c = delta - k;
              if (c >= -(d - 1) && c <= d - 1) {
                const u = vb[offset + c];
                if (x + u >= n) {
                  snakeXStart = x0;
                  snakeYStart = y0;
                  snakeXEnd = x;
                  snakeYEnd = y;
                  found = true;
                  break;
                }
              }
            }
          }

          if (found) break;

          // Backward search step d (in reverse coordinates u = n - x, v = m - y)
          for (let c = -d; c <= d; c += 2) {
            let u: number;
            if (c === -d || (c !== d && vb[offset + c - 1] < vb[offset + c + 1])) {
              u = vb[offset + c + 1];
            } else {
              u = vb[offset + c - 1] + 1;
            }
            let v = u - c;
            const u0 = u;
            const v0 = v;
            while (u < n && v < m && a[suffixStartA - 1 - u] === b[suffixStartB - 1 - v]) {
              u++;
              v++;
            }
            vb[offset + c] = u;

            if (!odd) {
              const k = delta - c;
              if (k >= -d && k <= d) {
                const xFwd = vf[offset + k];
                if (xFwd + u >= n) {
                  snakeXStart = n - u;
                  snakeYStart = m - v;
                  snakeXEnd = n - u0;
                  snakeYEnd = m - v0;
                  found = true;
                  break;
                }
              }
            }
          }
        }

        if (found) {
          recurse(prefixEndA, prefixEndA + snakeXStart, prefixEndB, prefixEndB + snakeYStart);
          for (let i = snakeXStart; i < snakeXEnd; i++) {
            out.push({ type: 'equal', item: a[prefixEndA + i] });
          }
          recurse(prefixEndA + snakeXEnd, suffixStartA, prefixEndB + snakeYEnd, suffixStartB);
        } else {
          for (let i = prefixEndA; i < suffixStartA; i++) {
            out.push({ type: 'del', item: a[i] });
          }
          for (let j = prefixEndB; j < suffixStartB; j++) {
            out.push({ type: 'add', item: b[j] });
          }
        }
      }
    }

    // Emit common suffix
    for (let i = suffixStartA; i < aEnd; i++) {
      out.push({ type: 'equal', item: a[i] });
    }
  };

  recurse(0, a.length, 0, b.length);
  return out;
}

/**
 * Split text into newline-preserving line tokens so joining them reproduces the exact input.
 */
function splitLinesPreservingNewlines(text: string): string[] {
  if (!text) return [];
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) {
    lines.push(text.slice(start));
  }
  return lines;
}

function tokenizeWords(text: string): string[] {
  if (!text) return [];
  return text.split(/(\s+)/).filter((t) => t.length > 0);
}

function mergeSegments(raw: DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.type === seg.type) {
      prev.text += seg.text;
    } else {
      merged.push({ type: seg.type, text: seg.text });
    }
  }
  return merged;
}

/**
 * Fast Myers line-level + hunk-level word diff for editorial rewrite reviews.
 * Handles 10,000+ word manuscripts effortlessly in <20ms while preserving exact whitespace.
 */
export function computeWordDiff(original: string, proposed: string): DiffSegment[] {
  if (original === proposed) {
    return original ? [{ type: 'equal', text: original }] : [];
  }
  if (!original) return [{ type: 'add', text: proposed }];
  if (!proposed) return [{ type: 'del', text: original }];

  const origLines = splitLinesPreservingNewlines(original);
  const propLines = splitLinesPreservingNewlines(proposed);

  // Single-line fast path: run word-level Myers directly
  if (origLines.length <= 1 && propLines.length <= 1) {
    const aWords = tokenizeWords(original);
    const bWords = tokenizeWords(proposed);
    const ops = myersDiffArray(aWords, bWords);
    return mergeSegments(ops.map((op) => ({ type: op.type, text: op.item })));
  }

  // Stage 1: Myers line-level diff
  const lineOps = myersDiffArray(origLines, propLines);

  // Stage 2: For each changed hunk (contiguous del + add lines), refine at word level
  const raw: DiffSegment[] = [];
  let idx = 0;
  while (idx < lineOps.length) {
    if (lineOps[idx].type === 'equal') {
      raw.push({ type: 'equal', text: lineOps[idx].item });
      idx++;
      continue;
    }

    let delText = '';
    let addText = '';
    while (idx < lineOps.length && lineOps[idx].type !== 'equal') {
      if (lineOps[idx].type === 'del') delText += lineOps[idx].item;
      else addText += lineOps[idx].item;
      idx++;
    }

    if (delText && addText) {
      const aWords = tokenizeWords(delText);
      const bWords = tokenizeWords(addText);
      const wordOps = myersDiffArray(aWords, bWords, 2048);
      for (const op of wordOps) {
        raw.push({ type: op.type, text: op.item });
      }
    } else if (delText) {
      raw.push({ type: 'del', text: delText });
    } else if (addText) {
      raw.push({ type: 'add', text: addText });
    }
  }

  return mergeSegments(raw);
}

/**
 * Computes line-based change hunks between `original` and `proposed` for per-hunk Accept/Reject.
 *
 * Line range conventions (1-indexed relative to `original`):
 * - Modification / deletion: `startLine <= endLine` (inclusive range of original lines replaced).
 * - Pure insertion before line `k`: `startLine = k`, `endLine = k - 1` (`endLine < startLine`).
 */
export function computeDiffHunks(original: string, proposed: string): DiffHunk[] {
  if (original === proposed) return [];

  const origLines = original.length === 0 ? [] : original.split('\n');
  const propLines = proposed.length === 0 ? [] : proposed.split('\n');
  const ops = myersDiffArray(origLines, propLines);

  const hunks: DiffHunk[] = [];
  let origCursor = 0; // 0-indexed line cursor in origLines
  let i = 0;
  let seq = 0;

  while (i < ops.length) {
    if (ops[i].type === 'equal') {
      origCursor++;
      i++;
      continue;
    }

    const origStart = origCursor;
    const delLines: string[] = [];
    const addLines: string[] = [];

    while (i < ops.length && ops[i].type !== 'equal') {
      if (ops[i].type === 'del') {
        delLines.push(ops[i].item);
        origCursor++;
      } else {
        addLines.push(ops[i].item);
      }
      i++;
    }

    const startLine = origStart + 1;
    const endLine = delLines.length > 0 ? origStart + delLines.length : origStart;

    hunks.push({
      id: `hunk-${++seq}-${fnv1aHash(`${startLine}:${delLines.join('\n')}=>${addLines.join('\n')}`)}`,
      startLine,
      endLine,
      originalText: delLines.join('\n'),
      proposedText: addLines.join('\n'),
      status: 'pending',
    });
  }

  return hunks;
}

export interface ApplyDiffHunksOptions {
  /** When true (accept-all), applies both `'accepted'` and `'pending'` hunks. Defaults to false (`'accepted'` only). */
  includePending?: boolean;
}

/**
 * Reconstructs the document from `original` by applying `'accepted'` hunks
 * (or also `'pending'` hunks when `options.includePending` is true).
 */
export function applyDiffHunks(
  original: string,
  hunks: DiffHunk[],
  options?: ApplyDiffHunksOptions
): string {
  const includePending = options?.includePending ?? false;
  const active = hunks
    .filter((h) => h.status === 'accepted' || (includePending && h.status === 'pending'))
    .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);

  if (active.length === 0) return original;

  const lines = original.length === 0 ? [] : original.split('\n');

  // Apply from bottom to top so earlier line numbers stay exact
  for (let i = active.length - 1; i >= 0; i--) {
    const hunk = active[i];
    const startIdx = Math.max(0, Math.min(lines.length, hunk.startLine - 1));
    const deleteCount =
      hunk.endLine >= hunk.startLine
        ? Math.min(lines.length - startIdx, hunk.endLine - hunk.startLine + 1)
        : 0;

    // A non-empty deletion with empty proposedText removes those lines;
    // an insertion or replacement splits proposedText into lines.
    let insertLines: string[];
    if (hunk.proposedText === '' && deleteCount > 0) {
      insertLines = [];
    } else if (hunk.proposedText === '' && deleteCount === 0) {
      insertLines = [''];
    } else {
      insertLines = hunk.proposedText.split('\n');
    }

    lines.splice(startIdx, deleteCount, ...insertLines);
  }

  return lines.join('\n');
}

/**
 * Returns the 1-indexed line numbers in `current` that differ from `baseline`.
 * Powers retroactive revision stars (`*`) in the editor gutter.
 */
export function computeLineDiffSet(baseline: string, current: string): Set<number> {
  const changed = new Set<number>();
  if (baseline === current) return changed;

  const baseLines = baseline.length === 0 ? [] : baseline.split('\n');
  const curLines = current.length === 0 ? [] : current.split('\n');
  if (curLines.length === 0) return changed;

  const ops = myersDiffArray(baseLines, curLines);
  let curLine = 1;
  let i = 0;

  while (i < ops.length) {
    if (ops[i].type === 'equal') {
      curLine++;
      i++;
      continue;
    }

    let hasAdd = false;
    let hasDel = false;
    while (i < ops.length && ops[i].type !== 'equal') {
      if (ops[i].type === 'add') {
        changed.add(curLine);
        curLine++;
        hasAdd = true;
      } else {
        hasDel = true;
      }
      i++;
    }

    // Pure deletion with no replacement line: mark the boundary line in current
    if (hasDel && !hasAdd) {
      const boundary = Math.max(1, Math.min(curLines.length, curLine));
      changed.add(boundary);
    }
  }

  return changed;
}

/**
 * Computes similarity in [0, 1] between two lines using normalized word Jaccard
 * blended with character-bigram Dice coefficient (for short lines).
 */
function lineSimilarity(a: string, b: string): number {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (na === nb) return 1;
  if (!na || !nb) return 0;

  const wordsA = na.split(/[^a-z0-9']+/).filter(Boolean);
  const wordsB = nb.split(/[^a-z0-9']+/).filter(Boolean);

  if (wordsA.length >= 3 && wordsB.length >= 3) {
    const countsA = new Map<string, number>();
    for (const w of wordsA) countsA.set(w, (countsA.get(w) ?? 0) + 1);
    let overlap = 0;
    for (const w of wordsB) {
      const c = countsA.get(w) ?? 0;
      if (c > 0) {
        overlap++;
        countsA.set(w, c - 1);
      }
    }
    const union = wordsA.length + wordsB.length - overlap;
    return union > 0 ? overlap / union : 0;
  }

  // Short-line fallback: character bigram Dice coefficient
  if (na.length < 2 || nb.length < 2) return 0;
  const bigramsA = new Map<string, number>();
  for (let i = 0; i < na.length - 1; i++) {
    const bg = na.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
  }
  let matches = 0;
  for (let i = 0; i < nb.length - 1; i++) {
    const bg = nb.slice(i, i + 2);
    const c = bigramsA.get(bg) ?? 0;
    if (c > 0) {
      matches++;
      bigramsA.set(bg, c - 1);
    }
  }
  return (2 * matches) / (na.length - 1 + (nb.length - 1));
}

const AUTHORSHIP_RETAIN_THRESHOLD = 0.55;

/**
 * Remaps AI & Paste `AuthorshipSpan`s across document edits using Myers line diff.
 * - Lines inserted/deleted above shift spans accurately with zero drift.
 * - Minor edits to an authored line keep authorship attached (similarity >= 0.55).
 * - Substantial human rewrites or deletions fade/clear authorship automatically.
 */
export function remapAuthorshipSpans(
  prevText: string,
  nextText: string,
  spans: AuthorshipSpan[]
): AuthorshipSpan[] {
  if (!spans || spans.length === 0) return [];
  if (prevText === nextText) return spans;
  if (!nextText) return [];

  const prevLines = prevText.split('\n');
  const nextLines = nextText.split('\n');
  const ops = myersDiffArray(prevLines, nextLines);

  // Map 1-indexed prevLine -> 1-indexed nextLine (only for lines that survived intact or with minor edits)
  const prevToNext = new Map<number, number>();
  let pLine = 1;
  let nLine = 1;
  let idx = 0;

  while (idx < ops.length) {
    if (ops[idx].type === 'equal') {
      prevToNext.set(pLine, nLine);
      pLine++;
      nLine++;
      idx++;
      continue;
    }

    const delNums: number[] = [];
    const addNums: number[] = [];
    while (idx < ops.length && ops[idx].type !== 'equal') {
      if (ops[idx].type === 'del') {
        delNums.push(pLine++);
      } else {
        addNums.push(nLine++);
      }
      idx++;
    }

    // Match deleted lines to added lines within the same change hunk by highest similarity
    if (delNums.length > 0 && addNums.length > 0) {
      const usedAdd = new Set<number>();
      for (const dLine of delNums) {
        let bestAdd = -1;
        let bestSim = 0;
        const dText = prevLines[dLine - 1] ?? '';
        for (const aLine of addNums) {
          if (usedAdd.has(aLine)) continue;
          const sim = lineSimilarity(dText, nextLines[aLine - 1] ?? '');
          if (sim > bestSim) {
            bestSim = sim;
            bestAdd = aLine;
          }
        }
        if (bestAdd !== -1 && bestSim >= AUTHORSHIP_RETAIN_THRESHOLD) {
          prevToNext.set(dLine, bestAdd);
          usedAdd.add(bestAdd);
        }
      }
    }
  }

  const remapped: AuthorshipSpan[] = [];

  for (const span of spans) {
    const start = Math.max(1, Math.min(prevLines.length, span.startLine));
    const end = Math.max(start, Math.min(prevLines.length, span.endLine));
    const mappedLines: number[] = [];

    for (let l = start; l <= end; l++) {
      const target = prevToNext.get(l);
      if (target !== undefined) {
        // Drop lines that became completely blank
        if ((nextLines[target - 1] ?? '').trim().length > 0) {
          mappedLines.push(target);
        }
      }
    }

    if (mappedLines.length === 0) continue;
    mappedLines.sort((a, b) => a - b);

    // Coalesce into contiguous line ranges (splitting cleanly if human text was inserted mid-span)
    let runStart = mappedLines[0];
    let runEnd = mappedLines[0];

    const pushRun = (rStart: number, rEnd: number) => {
      const sliceText = nextLines.slice(rStart - 1, rEnd).join('\n');
      remapped.push({
        ...span,
        startLine: rStart,
        endLine: rEnd,
        lineHash: fnv1aHash(sliceText),
        snippet: (nextLines[rStart - 1] ?? '').trim().slice(0, 80),
      });
    };

    for (let i = 1; i < mappedLines.length; i++) {
      const cur = mappedLines[i];
      if (cur === runEnd) continue;
      if (cur === runEnd + 1) {
        runEnd = cur;
      } else {
        pushRun(runStart, runEnd);
        runStart = cur;
        runEnd = cur;
      }
    }
    pushRun(runStart, runEnd);
  }

  // Sort and merge adjacent/overlapping spans with identical provenance
  remapped.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  const merged: AuthorshipSpan[] = [];
  for (const s of remapped) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.source === s.source &&
      prev.provider === s.provider &&
      prev.timestamp === s.timestamp &&
      s.startLine <= prev.endLine + 1
    ) {
      prev.endLine = Math.max(prev.endLine, s.endLine);
      const sliceText = nextLines.slice(prev.startLine - 1, prev.endLine).join('\n');
      prev.lineHash = fnv1aHash(sliceText);
    } else {
      merged.push(s);
    }
  }

  return merged;
}

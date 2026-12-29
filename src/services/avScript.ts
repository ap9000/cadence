import type { AvAssetItem, OutlineItem } from '../types';

export type AvCueTypeId =
  | 'VISUAL'
  | 'B-ROLL'
  | 'SFX'
  | 'GFX'
  | 'MUSIC'
  | 'ON SCREEN'
  | 'LOWER THIRD'
  | 'CUT'
  | 'SHOT'
  | 'PAUSE';

export interface AvCueTypeSpec {
  id: AvCueTypeId;
  label: string;
  description: string;
  tone:
    | 'blue'
    | 'amber'
    | 'green'
    | 'purple'
    | 'teal'
    | 'rose'
    | 'indigo'
    | 'orange'
    | 'slate'
    | 'gray';
  color: string;
  bgColor: string;
  isVisualReset: boolean;
  isProductionAsset: boolean;
  defaultSnippet: string;
}

export const AV_CUE_TYPES: readonly AvCueTypeSpec[] = [
  {
    id: 'VISUAL',
    label: 'VISUAL',
    description: 'Primary A-roll framing, screen share, or camera action',
    tone: 'blue',
    color: '#255c8f',
    bgColor: 'rgba(37, 92, 143, 0.12)',
    isVisualReset: true,
    isProductionAsset: true,
    defaultSnippet: '[VISUAL: ]',
  },
  {
    id: 'B-ROLL',
    label: 'B-ROLL',
    description: 'Cutaway footage or timed montage (e.g. [B-ROLL: 4s — desk])',
    tone: 'amber',
    color: '#9c5618',
    bgColor: 'rgba(156, 86, 24, 0.13)',
    isVisualReset: true,
    isProductionAsset: true,
    defaultSnippet: '[B-ROLL: ]',
  },
  {
    id: 'SFX',
    label: 'SFX',
    description: 'Sound effect or foley hit',
    tone: 'green',
    color: '#2b6e49',
    bgColor: 'rgba(43, 110, 73, 0.12)',
    isVisualReset: false,
    isProductionAsset: true,
    defaultSnippet: '[SFX: ]',
  },
  {
    id: 'GFX',
    label: 'GFX',
    description: 'Motion graphic, chart, callout, or overlay',
    tone: 'purple',
    color: '#6b3fa0',
    bgColor: 'rgba(107, 63, 160, 0.12)',
    isVisualReset: true,
    isProductionAsset: true,
    defaultSnippet: '[GFX: ]',
  },
  {
    id: 'MUSIC',
    label: 'MUSIC',
    description: 'Music cue, swell, sting, or track shift',
    tone: 'teal',
    color: '#1f6f78',
    bgColor: 'rgba(31, 111, 120, 0.12)',
    isVisualReset: false,
    isProductionAsset: true,
    defaultSnippet: '[MUSIC: ]',
  },
  {
    id: 'ON SCREEN',
    label: 'ON SCREEN',
    description: 'On-screen text, bullet, or visual caption',
    tone: 'indigo',
    color: '#3f4fa8',
    bgColor: 'rgba(63, 79, 168, 0.12)',
    isVisualReset: true,
    isProductionAsset: true,
    defaultSnippet: '[ON SCREEN: ]',
  },
  {
    id: 'LOWER THIRD',
    label: 'LOWER THIRD',
    description: 'Nameplate, title card, or citation banner',
    tone: 'rose',
    color: '#9c3653',
    bgColor: 'rgba(156, 54, 83, 0.12)',
    isVisualReset: true,
    isProductionAsset: true,
    defaultSnippet: '[LOWER THIRD: ]',
  },
  {
    id: 'CUT',
    label: 'CUT',
    description: 'Hard cut, punch-in, or camera angle switch',
    tone: 'slate',
    color: '#475569',
    bgColor: 'rgba(71, 85, 105, 0.12)',
    isVisualReset: true,
    isProductionAsset: false,
    defaultSnippet: '[CUT: ]',
  },
  {
    id: 'SHOT',
    label: 'SHOT',
    description: 'Specific camera shot size or movement',
    tone: 'orange',
    color: '#a34a20',
    bgColor: 'rgba(163, 74, 32, 0.12)',
    isVisualReset: true,
    isProductionAsset: true,
    defaultSnippet: '[SHOT: ]',
  },
  {
    id: 'PAUSE',
    label: 'PAUSE',
    description: 'Deliberate beat or silence (e.g. [PAUSE: 2s])',
    tone: 'gray',
    color: '#5c5852',
    bgColor: 'rgba(92, 88, 82, 0.12)',
    isVisualReset: false,
    isProductionAsset: false,
    defaultSnippet: '[PAUSE: 2s]',
  },
] as const;

export const AV_CUE_TYPE_MAP: Record<AvCueTypeId, AvCueTypeSpec> = AV_CUE_TYPES.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<AvCueTypeId, AvCueTypeSpec>
);

export function getAvCueSpec(tag: string): AvCueTypeSpec | undefined {
  return AV_CUE_TYPE_MAP[tag.trim().toUpperCase() as AvCueTypeId];
}

export interface AvCue {
  tag: string;
  detail: string;
  durationSec?: number;
  line: number;
  inline?: boolean;
}

export interface AvSpokenLine {
  line: number;
  text: string;
  words: number;
  hasInlineVisualReset?: boolean;
  /** Words spoken before first inline visual reset on this line (if any). */
  wordsBeforeReset?: number;
  /** Words spoken after last inline visual reset on this line (if any). */
  wordsAfterReset?: number;
}

export interface AvRow {
  id: string;
  beatId: string;
  subBeatId?: string;
  section: string;
  beat?: string;
  subBeat?: string;
  beatLevel?: 2 | 3;
  line: number;
  cues: AvCue[];
  spoken: string[];
  spokenLines: AvSpokenLine[];
  spokenWords: number;
  spokenDurationSec: number;
  cueDurationSec: number;
  durationSec: number;
  startSec: number;
}

export interface AvBeatInfo {
  id: string;
  label: string;
  cleanLabel: string;
  line: number;
  endLine: number;
  level: 1 | 2 | 3;
  startSec: number;
  durationSec: number;
  spokenWords: number;
}

export interface ParsedAvScript {
  title: string;
  rows: AvRow[];
  beats: OutlineItem[];
  beatInfos: AvBeatInfo[];
  totalSpokenWords: number;
  totalDurationSec: number;
  wpm: number;
}

export interface AvHookTelemetry {
  beatId: string | null;
  beatLabel: string;
  durationSec: number;
  wordCount: number;
  status: 'great' | 'ok' | 'warning';
  message: string;
  line: number;
}

export interface AvVisualDrought {
  id: string;
  beatId: string;
  beatLabel: string;
  startLine: number;
  endLine: number;
  durationSec: number;
  wordCount: number;
  excerpt: string;
  message: string;
}

export interface AvBreathWarning {
  id: string;
  line: number;
  wordCount: number;
  sentence: string;
  message: string;
}

export interface AvBeatProportion {
  beatId: string;
  label: string;
  cleanLabel: string;
  line: number;
  startSec: number;
  durationSec: number;
  wordCount: number;
  proportionPct: number;
}

export interface AvPacingReport {
  wpm: number;
  totalSpokenWords: number;
  totalDurationSec: number;
  hook: AvHookTelemetry | null;
  visualDroughts: AvVisualDrought[];
  breathWarnings: AvBreathWarning[];
  beatProportions: AvBeatProportion[];
  targetRuntimeSec?: number;
  runtimeBudgetRatio?: number;
  runtimeBudgetDeltaSec?: number;
  runtimeBudgetStatus?: 'under' | 'on-target' | 'over';
}

const CUE_TAG_PATTERN = 'VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD|PAUSE';
const CUE_FULL_LINE_RE = new RegExp(`^\\[(${CUE_TAG_PATTERN})\\s*:?\\s*([^\\]]*)\\]$`, 'i');
const CUE_INLINE_RE = new RegExp(`\\[(${CUE_TAG_PATTERN})\\s*:?\\s*([^\\]]*)\\]`, 'gi');

const VISUAL_RESET_TAGS = new Set<string>(
  AV_CUE_TYPES.filter((t) => t.isVisualReset).map((t) => t.id)
);
const ASSET_CUE_TAGS = new Set<string>(
  AV_CUE_TYPES.filter((t) => t.isProductionAsset).map((t) => t.id)
);

function roundTenth(n: number): number {
  return Math.round(n * 10) / 10;
}

export function countWords(text: string): number {
  const cleaned = text
    .replace(/\*\*\*|\*\*|\*|_|~~|`/g, '')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

export function formatDuration(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/**
 * Parse explicit duration tokens inside AV cues, e.g.:
 * - "4s — desk shot" -> 4
 * - "2.5s" -> 2.5
 * - "3s intro" -> 3
 * - "1m 15s montage" -> 75
 * - "0:08 timelapse" -> 8
 * - "10 sec cutaway" -> 10
 */
export function parseCueDurationSec(detail: string): number {
  const trimmed = detail.trim();
  if (!trimmed) return 0;

  // Match "1m 15s", "2m", "1 min 30 sec"
  const minSecMatch = trimmed.match(
    /(?:^|[\s(—–-])(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)(?:\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds))?(?=$|[\s),.;—–-])/i
  );
  if (minSecMatch) {
    const mins = parseFloat(minSecMatch[1]);
    const secs = minSecMatch[2] ? parseFloat(minSecMatch[2]) : 0;
    if (Number.isFinite(mins) && Number.isFinite(secs)) {
      return roundTenth(mins * 60 + secs);
    }
  }

  // Match "m:ss" (e.g. "0:08" or "1:15")
  const clockMatch = trimmed.match(/(?:^|[\s(—–-])(\d+):(\d{2})(?=$|[\s),.;—–-])/);
  if (clockMatch) {
    const mins = parseInt(clockMatch[1], 10);
    const secs = parseInt(clockMatch[2], 10);
    if (Number.isFinite(mins) && Number.isFinite(secs)) {
      return roundTenth(mins * 60 + secs);
    }
  }

  // Match "4s", "2.5s", "3 sec", "1.5 seconds"
  const secMatch = trimmed.match(
    /(?:^|[\s(—–-])(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)(?=$|[\s),.;—–-])/i
  );
  if (secMatch) {
    const secs = parseFloat(secMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return roundTenth(secs);
    }
  }

  return 0;
}

/**
 * Strip leading timestamps ("0:00 — ", "[00:12] ") and numeric chapter prefixes
 * ("01 — ", "01 - ", "1. ", "02: ", "03) ") from a beat label for clean YouTube chapters.
 */
export function cleanChapterTitle(label: string): string {
  let out = label.trim();
  // Strip optional leading timestamp e.g. "0:00 — ", "[01:23] - "
  out = out.replace(/^\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*[-–—·:]?\s*/, '');
  // Strip optional "Chapter 1:" / "Part 02 —" prefix
  out = out.replace(/^(?:chapter|part|beat|section)\s+\d+\s*[-–—.:)]\s*/i, '');
  // Strip leading numeric prefixes: "01 — ", "01 - ", "1. ", "02: ", "03) "
  out = out.replace(/^\d{1,3}\s*(?:[-–—]+|[.:)])\s+/, '');
  // One more pass in case both timestamp and number existed
  out = out.replace(/^\d{1,3}\s*(?:[-–—]+|[.:)])\s+/, '');
  return out.trim() || label.trim();
}

function stripMarkdownForSpoken(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function extractInlineCuesFromLine(
  trimmed: string,
  lineNum: number
): {
  cues: AvCue[];
  cleanedSpoken: string;
  hasInlineVisualReset: boolean;
  wordsBeforeReset: number;
  wordsAfterReset: number;
} {
  const cues: AvCue[] = [];
  let hasInlineVisualReset = false;

  const matches: { index: number; length: number; tag: string; detail: string }[] = [];
  CUE_INLINE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CUE_INLINE_RE.exec(trimmed)) !== null) {
    matches.push({
      index: m.index,
      length: m[0].length,
      tag: m[1].toUpperCase(),
      detail: m[2].trim(),
    });
  }

  if (matches.length === 0) {
    return {
      cues: [],
      cleanedSpoken: trimmed,
      hasInlineVisualReset: false,
      wordsBeforeReset: 0,
      wordsAfterReset: 0,
    };
  }

  // Strip cues to get pure spoken text
  let lastIdx = 0;
  const spokenParts: string[] = [];
  let firstVisualResetPartIdx = -1;
  let lastVisualResetPartIdx = -1;

  for (const hit of matches) {
    const seg = trimmed.slice(lastIdx, hit.index);
    spokenParts.push(seg);
    const dur = parseCueDurationSec(hit.detail);
    cues.push({
      tag: hit.tag,
      detail: hit.detail,
      durationSec: dur > 0 ? dur : undefined,
      line: lineNum,
      inline: true,
    });
    if (VISUAL_RESET_TAGS.has(hit.tag)) {
      hasInlineVisualReset = true;
      if (firstVisualResetPartIdx === -1) firstVisualResetPartIdx = spokenParts.length;
      lastVisualResetPartIdx = spokenParts.length;
    }
    lastIdx = hit.index + hit.length;
  }
  spokenParts.push(trimmed.slice(lastIdx));

  const cleanedSpoken = spokenParts
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();

  // If the line had ONLY cues (no spoken text), mark inline: false
  if (!cleanedSpoken) {
    for (const c of cues) c.inline = false;
  }

  const wordsBeforeReset =
    firstVisualResetPartIdx !== -1
      ? countWords(spokenParts.slice(0, firstVisualResetPartIdx).join(' '))
      : 0;
  const wordsAfterReset =
    lastVisualResetPartIdx !== -1
      ? countWords(spokenParts.slice(lastVisualResetPartIdx).join(' '))
      : 0;

  return {
    cues,
    cleanedSpoken,
    hasInlineVisualReset,
    wordsBeforeReset,
    wordsAfterReset,
  };
}

export function parseAvScript(content: string, wpm = 145): ParsedAvScript {
  const safeWpm = Math.max(80, wpm);
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  let title = 'Untitled Video Script';
  const rows: AvRow[] = [];
  const beats: OutlineItem[] = [];

  let currentRow: AvRow | null = null;
  let currentBeatId = 'av-intro';
  let currentBeatLabel = 'Opening';
  let currentSubBeatId: string | undefined;
  let currentSubBeatLabel: string | undefined;
  let pendingBeatHeader: { label: string; level: 2 | 3 } | null = null;

  const commitRow = () => {
    if (currentRow && (currentRow.cues.length > 0 || currentRow.spoken.length > 0)) {
      const words = countWords(currentRow.spoken.join(' '));
      const spokenSec = words > 0 ? roundTenth((words / safeWpm) * 60) : 0;
      const cueSec = roundTenth(
        currentRow.cues.reduce((sum, c) => sum + (c.durationSec ?? 0), 0)
      );
      currentRow.spokenWords = words;
      currentRow.spokenDurationSec = spokenSec;
      currentRow.cueDurationSec = cueSec;
      currentRow.durationSec = roundTenth(spokenSec + cueSec);
      rows.push(currentRow);
    }
    currentRow = null;
  };

  const createRow = (lineNum: number): AvRow => {
    const row: AvRow = {
      id: `row-${lineNum}`,
      beatId: currentBeatId,
      subBeatId: currentSubBeatId,
      section: currentBeatLabel,
      beat: pendingBeatHeader?.level === 2 ? pendingBeatHeader.label : undefined,
      subBeat: currentSubBeatLabel,
      beatLevel: pendingBeatHeader?.level ?? (currentSubBeatId ? 3 : 2),
      line: lineNum,
      cues: [],
      spoken: [],
      spokenLines: [],
      spokenWords: 0,
      spokenDurationSec: 0,
      cueDurationSec: 0,
      durationSec: 0,
      startSec: 0,
    };
    pendingBeatHeader = null;
    return row;
  };

  lines.forEach((raw, idx) => {
    const lineNum = idx + 1;
    const trimmed = raw.trim();

    if (!trimmed) {
      return;
    }

    // H1 Document Title
    const h1 = trimmed.match(/^#\s+(.+)$/);
    if (h1) {
      title = h1[1].trim();
      beats.push({
        id: `av-h1-${lineNum}`,
        label: title,
        line: lineNum,
        level: 1,
        kind: 'beat',
      });
      return;
    }

    // H2 Major Beat / Chapter (## ...)
    const h2 = trimmed.match(/^##\s+(.+)$/);
    if (h2) {
      commitRow();
      currentBeatId = `beat-${lineNum}`;
      currentBeatLabel = h2[1].trim();
      currentSubBeatId = undefined;
      currentSubBeatLabel = undefined;
      pendingBeatHeader = { label: currentBeatLabel, level: 2 };
      beats.push({
        id: currentBeatId,
        label: currentBeatLabel,
        line: lineNum,
        level: 2,
        kind: 'beat',
      });
      return;
    }

    // H3 Sub-beat (### ...) — stays inside parent ## beatId so chapters & totals never double-count!
    const h3 = trimmed.match(/^###\s+(.+)$/);
    if (h3) {
      commitRow();
      currentSubBeatId = `subbeat-${lineNum}`;
      currentSubBeatLabel = h3[1].trim();
      pendingBeatHeader = { label: currentSubBeatLabel, level: 3 };
      beats.push({
        id: currentSubBeatId,
        label: currentSubBeatLabel,
        line: lineNum,
        level: 3,
        kind: 'beat',
      });
      return;
    }

    // Horizontal rule dividers (--- / ***)
    if (/^---+$|^\*\*\*+$/.test(trimmed)) {
      return;
    }

    // Full-line single cue: [VISUAL: ...] / [PAUSE: 2.5s] / [B-ROLL: 4s — desk shot]
    const fullCue = trimmed.match(CUE_FULL_LINE_RE);
    if (fullCue) {
      // If currentRow already has spoken lines, start a new paired visual/audio row
      if (currentRow && currentRow.spoken.length > 0) {
        commitRow();
      }
      if (!currentRow) {
        currentRow = createRow(lineNum);
      }
      const tag = fullCue[1].toUpperCase();
      const detail = fullCue[2].trim();
      const dur = parseCueDurationSec(detail);
      currentRow.cues.push({
        tag,
        detail,
        durationSec: dur > 0 ? dur : undefined,
        line: lineNum,
        inline: false,
      });
      return;
    }

    // Spoken line (possibly containing inline cues or multiple cue-only tags on one line)
    const extracted = extractInlineCuesFromLine(trimmed, lineNum);

    // Line had only cue tags (e.g. "[VISUAL: desk] [SFX: click]")
    if (extracted.cues.length > 0 && !extracted.cleanedSpoken) {
      if (currentRow && currentRow.spoken.length > 0) {
        commitRow();
      }
      if (!currentRow) {
        currentRow = createRow(lineNum);
      }
      currentRow.cues.push(...extracted.cues);
      return;
    }

    if (!currentRow) {
      currentRow = createRow(lineNum);
    }

    if (extracted.cues.length > 0) {
      currentRow.cues.push(...extracted.cues);
    }

    if (extracted.cleanedSpoken) {
      const lineWords = countWords(extracted.cleanedSpoken);
      currentRow.spoken.push(extracted.cleanedSpoken);
      currentRow.spokenLines.push({
        line: lineNum,
        text: extracted.cleanedSpoken,
        words: lineWords,
        hasInlineVisualReset: extracted.hasInlineVisualReset || undefined,
        wordsBeforeReset: extracted.hasInlineVisualReset ? extracted.wordsBeforeReset : undefined,
        wordsAfterReset: extracted.hasInlineVisualReset ? extracted.wordsAfterReset : undefined,
      });
    }
  });

  commitRow();

  // Assign cumulative startSec to every row
  let cursorSec = 0;
  for (const row of rows) {
    row.startSec = roundTenth(cursorSec);
    cursorSec += row.durationSec;
  }

  const totalSpokenWords = rows.reduce((sum, r) => sum + r.spokenWords, 0);
  const totalDurationSec = roundTenth(rows.reduce((sum, r) => sum + r.durationSec, 0));

  // Build rich beatInfos and annotate outline beats strictly by unique beatId / subBeatId!
  const beatInfos: AvBeatInfo[] = [];

  for (let bIdx = 0; bIdx < beats.length; bIdx++) {
    const beat = beats[bIdx];
    // Compute endLine up to next beat of same or higher level
    let endLine = lines.length;
    for (let next = bIdx + 1; next < beats.length; next++) {
      if (beats[next].level <= beat.level) {
        endLine = beats[next].line - 1;
        break;
      }
    }

    if (beat.level === 2) {
      const beatRows = rows.filter((r) => r.beatId === beat.id);
      const sec = roundTenth(beatRows.reduce((s, r) => s + r.durationSec, 0));
      const words = beatRows.reduce((s, r) => s + r.spokenWords, 0);
      const startSec =
        beatRows.length > 0
          ? beatRows[0].startSec
          : computeFallbackStartSec(rows, beat.line, totalDurationSec);

      beat.detail = `${formatDuration(startSec)} · ~${formatDuration(sec)}`;
      beatInfos.push({
        id: beat.id,
        label: beat.label,
        cleanLabel: cleanChapterTitle(beat.label),
        line: beat.line,
        endLine,
        level: 2,
        startSec,
        durationSec: sec,
        spokenWords: words,
      });
    } else if (beat.level === 3) {
      const subRows = rows.filter((r) => r.subBeatId === beat.id);
      const sec = roundTenth(subRows.reduce((s, r) => s + r.durationSec, 0));
      const words = subRows.reduce((s, r) => s + r.spokenWords, 0);
      const startSec =
        subRows.length > 0
          ? subRows[0].startSec
          : computeFallbackStartSec(rows, beat.line, totalDurationSec);

      beat.detail = `${formatDuration(startSec)} · ~${formatDuration(sec)}`;
      beatInfos.push({
        id: beat.id,
        label: beat.label,
        cleanLabel: cleanChapterTitle(beat.label),
        line: beat.line,
        endLine,
        level: 3,
        startSec,
        durationSec: sec,
        spokenWords: words,
      });
    } else {
      beatInfos.push({
        id: beat.id,
        label: beat.label,
        cleanLabel: beat.label,
        line: beat.line,
        endLine: lines.length,
        level: 1,
        startSec: 0,
        durationSec: totalDurationSec,
        spokenWords: totalSpokenWords,
      });
    }
  }

  return {
    title,
    rows,
    beats,
    beatInfos,
    totalSpokenWords,
    totalDurationSec,
    wpm: safeWpm,
  };
}

function computeFallbackStartSec(rows: AvRow[], headingLine: number, totalDurationSec: number): number {
  let acc = 0;
  for (const r of rows) {
    if (r.line < headingLine) {
      acc += r.durationSec;
    } else {
      break;
    }
  }
  return roundTenth(Math.min(acc, totalDurationSec));
}

/**
 * Creator Telemetry:
 * - Hook Clock (opening beat duration: <=25s great, 26-30s ok, >30s warning)
 * - Visual Droughts (continuous spoken stretches >12s without a visual/B-roll/GFX/cut cue)
 * - Spoken Breath Warnings (spoken sentences >22 words)
 * - Beat proportions for Proportional Timeline Ribbon + Target Runtime Budget
 */
export function analyzeAvPacing(
  parsed: ParsedAvScript,
  wpm?: number,
  targetRuntimeSec?: number
): AvPacingReport {
  const effectiveWpm = Math.max(80, wpm ?? parsed.wpm ?? 145);
  const wordsToSec = (words: number) => roundTenth((words / effectiveWpm) * 60);

  // 1. Beat proportions (including pre-heading intro rows if present)
  const beatProportions: AvBeatProportion[] = [];
  const introRows = parsed.rows.filter((r) => r.beatId === 'av-intro');
  const level2Infos = parsed.beatInfos.filter((b) => b.level === 2);

  if (introRows.length > 0) {
    const introDur = roundTenth(introRows.reduce((s, r) => s + r.durationSec, 0));
    const introWords = introRows.reduce((s, r) => s + r.spokenWords, 0);
    beatProportions.push({
      beatId: 'av-intro',
      label: 'Intro',
      cleanLabel: 'Intro',
      line: introRows[0].line,
      startSec: 0,
      durationSec: introDur,
      wordCount: introWords,
      proportionPct:
        parsed.totalDurationSec > 0
          ? roundTenth((introDur / parsed.totalDurationSec) * 100)
          : 0,
    });
  }

  for (const bi of level2Infos) {
    beatProportions.push({
      beatId: bi.id,
      label: bi.label,
      cleanLabel: bi.cleanLabel,
      line: bi.line,
      startSec: bi.startSec,
      durationSec: bi.durationSec,
      wordCount: bi.spokenWords,
      proportionPct:
        parsed.totalDurationSec > 0
          ? roundTenth((bi.durationSec / parsed.totalDurationSec) * 100)
          : 0,
    });
  }

  // 2. Hook Clock (first opening beat)
  let hook: AvHookTelemetry | null = null;
  if (beatProportions.length > 0) {
    const first = beatProportions[0];
    let status: AvHookTelemetry['status'] = 'great';
    let message = `Opening hook is ${formatDuration(first.durationSec)} (${first.wordCount} words) — tight and punchy.`;
    if (first.durationSec > 30) {
      status = 'warning';
      message = `Opening hook is ${formatDuration(first.durationSec)} (${first.wordCount} words) — over 0:30 risks early viewer drop-off.`;
    } else if (first.durationSec > 25) {
      status = 'ok';
      message = `Opening hook is ${formatDuration(first.durationSec)} (${first.wordCount} words) — right near the 0:30 mark.`;
    }
    hook = {
      beatId: first.beatId,
      beatLabel: first.cleanLabel,
      durationSec: first.durationSec,
      wordCount: first.wordCount,
      status,
      message,
      line: first.line,
    };
  }

  // 3. Visual Drought Detection (>12s continuous spoken without visual/B-roll/GFX/cut cue)
  const DROUGHT_THRESHOLD_SEC = 12;
  const visualDroughts: AvVisualDrought[] = [];
  let droughtWords = 0;
  let droughtStartLine = 0;
  let droughtEndLine = 0;
  let droughtBeatId = '';
  let droughtBeatLabel = '';
  let droughtExcerpt = '';

  const flushDrought = () => {
    const sec = wordsToSec(droughtWords);
    if (sec > DROUGHT_THRESHOLD_SEC && droughtStartLine > 0) {
      visualDroughts.push({
        id: `drought-${droughtStartLine}-${droughtEndLine}`,
        beatId: droughtBeatId,
        beatLabel: droughtBeatLabel,
        startLine: droughtStartLine,
        endLine: droughtEndLine,
        durationSec: sec,
        wordCount: droughtWords,
        excerpt: droughtExcerpt.slice(0, 80),
        message: `${Math.round(sec)}s talking head (${droughtWords} words) without a visual or B-roll cue.`,
      });
    }
    droughtWords = 0;
    droughtStartLine = 0;
    droughtEndLine = 0;
    droughtExcerpt = '';
  };

  for (const row of parsed.rows) {
    // Check for row-level (non-inline) visual reset cues placed before spoken text
    const hasBlockVisualReset = row.cues.some(
      (c) => !c.inline && VISUAL_RESET_TAGS.has(c.tag.toUpperCase())
    );
    if (hasBlockVisualReset) {
      flushDrought();
    }

    for (const sl of row.spokenLines) {
      if (sl.hasInlineVisualReset) {
        // Account for spoken words BEFORE the inline visual cue
        if ((sl.wordsBeforeReset ?? 0) > 0) {
          if (droughtStartLine === 0) {
            droughtStartLine = sl.line;
            droughtBeatId = row.beatId;
            droughtBeatLabel = row.section;
            droughtExcerpt = sl.text;
          }
          droughtEndLine = sl.line;
          droughtWords += sl.wordsBeforeReset ?? 0;
        }
        flushDrought();
        // Start fresh stretch with words AFTER the inline visual cue
        if ((sl.wordsAfterReset ?? 0) > 0) {
          droughtStartLine = sl.line;
          droughtEndLine = sl.line;
          droughtBeatId = row.beatId;
          droughtBeatLabel = row.section;
          droughtExcerpt = sl.text;
          droughtWords = sl.wordsAfterReset ?? 0;
        }
      } else if (sl.words > 0) {
        if (droughtStartLine === 0) {
          droughtStartLine = sl.line;
          droughtBeatId = row.beatId;
          droughtBeatLabel = row.section;
          droughtExcerpt = sl.text;
        }
        droughtEndLine = sl.line;
        droughtWords += sl.words;
      }
    }
  }
  flushDrought();

  // 4. Spoken Breath Warnings (spoken sentences > 22 words)
  const BREATH_WORD_LIMIT = 22;
  const breathWarnings: AvBreathWarning[] = [];
  for (const row of parsed.rows) {
    for (const sl of row.spokenLines) {
      const plain = stripMarkdownForSpoken(sl.text);
      const sentences = plain.match(/[^.!?]+[.!?]*/g) || [];
      sentences.forEach((rawSent, sIdx) => {
        const sent = rawSent.trim();
        if (!sent) return;
        const wc = countWords(sent);
        if (wc > BREATH_WORD_LIMIT) {
          breathWarnings.push({
            id: `breath-${sl.line}-${sIdx}`,
            line: sl.line,
            wordCount: wc,
            sentence: sent,
            message: `${wc}-word sentence on camera — consider splitting for an easier breath (target ≤${BREATH_WORD_LIMIT} words).`,
          });
        }
      });
    }
  }

  // 5. Optional Target Runtime Budget
  let runtimeBudgetRatio: number | undefined;
  let runtimeBudgetDeltaSec: number | undefined;
  let runtimeBudgetStatus: AvPacingReport['runtimeBudgetStatus'];

  if (targetRuntimeSec && targetRuntimeSec > 0) {
    runtimeBudgetRatio = Math.round((parsed.totalDurationSec / targetRuntimeSec) * 1000) / 1000;
    runtimeBudgetDeltaSec = roundTenth(parsed.totalDurationSec - targetRuntimeSec);
    if (runtimeBudgetRatio < 0.9) runtimeBudgetStatus = 'under';
    else if (runtimeBudgetRatio > 1.1) runtimeBudgetStatus = 'over';
    else runtimeBudgetStatus = 'on-target';
  }

  return {
    wpm: effectiveWpm,
    totalSpokenWords: parsed.totalSpokenWords,
    totalDurationSec: parsed.totalDurationSec,
    hook,
    visualDroughts,
    breathWarnings,
    beatProportions,
    targetRuntimeSec,
    runtimeBudgetRatio,
    runtimeBudgetDeltaSec,
    runtimeBudgetStatus,
  };
}

/**
 * Production Asset Checklist: extract every [B-ROLL], [VISUAL], [GFX], [SFX], [MUSIC],
 * [SHOT], [ON SCREEN], and [LOWER THIRD] cue with beat label, timestamp, line number, and stable ID.
 */
export function extractAvAssets(parsed: ParsedAvScript): AvAssetItem[] {
  const assets: AvAssetItem[] = [];
  const lineOccurrence = new Map<string, number>();

  for (const row of parsed.rows) {
    for (const cue of row.cues) {
      const tag = cue.tag.toUpperCase();
      if (!ASSET_CUE_TAGS.has(tag)) continue;

      const slug = tag.toLowerCase().replace(/\s+/g, '-');
      const key = `${slug}-${cue.line}`;
      const occ = (lineOccurrence.get(key) || 0) + 1;
      lineOccurrence.set(key, occ);

      assets.push({
        id: `asset-${slug}-${cue.line}-${occ}`,
        cueType: tag,
        description: cue.detail || `(Untitled ${tag})`,
        beatLabel: row.section,
        timestampSec: row.startSec,
        line: cue.line,
      });
    }
  }

  return assets;
}

function isAssetChecked(
  id: string,
  checkedIds?: Iterable<string> | Record<string, boolean>
): boolean {
  if (!checkedIds) return false;
  if (Symbol.iterator in Object(checkedIds)) {
    for (const item of checkedIds as Iterable<string>) {
      if (item === id) return true;
    }
    return false;
  }
  return Boolean((checkedIds as Record<string, boolean>)[id]);
}

export function formatAvAssetsMarkdown(
  assets: AvAssetItem[],
  checkedIds?: Iterable<string> | Record<string, boolean>
): string {
  if (assets.length === 0) return '_No production assets found._';

  const lines: string[] = [];
  let lastBeat = '';

  for (const asset of assets) {
    if (asset.beatLabel !== lastBeat) {
      if (lines.length > 0) lines.push('');
      lines.push(`### ${asset.beatLabel}`);
      lastBeat = asset.beatLabel;
    }
    const checked = asset.checked || isAssetChecked(asset.id, checkedIds);
    const box = checked ? 'x' : ' ';
    lines.push(
      `- [${box}] **${formatDuration(asset.timestampSec)}** \`[${asset.cueType}]\` ${asset.description} _(L${asset.line})_`
    );
  }

  return lines.join('\n');
}

function escapeCsvCell(val: string | number): string {
  const str = String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatAvAssetsCsv(assets: AvAssetItem[]): string {
  const header = 'Timestamp,Seconds,Beat,Type,Description,Line,ID';
  const rows = assets.map((a) =>
    [
      formatDuration(a.timestampSec),
      a.timestampSec,
      a.beatLabel,
      a.cueType,
      a.description,
      a.line,
      a.id,
    ]
      .map(escapeCsvCell)
      .join(',')
  );
  return [header, ...rows].join('\n');
}

function formatSrtTimestamp(totalSeconds: number): string {
  const clampedMs = Math.max(0, Math.round(totalSeconds * 1000));
  const hours = Math.floor(clampedMs / 3_600_000);
  const mins = Math.floor((clampedMs % 3_600_000) / 60_000);
  const secs = Math.floor((clampedMs % 60_000) / 1000);
  const ms = clampedMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(
    secs
  ).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function splitCaptionChunks(text: string, maxCharsPerLine = 42, maxLines = 2): string[] {
  const clean = stripMarkdownForSpoken(text);
  if (!clean) return [];

  const maxChunkChars = maxCharsPerLine * maxLines;
  const rawSentences = clean.match(/[^.!?]+[.!?]*/g) || [clean];
  const chunks: string[] = [];

  for (const rawSent of rawSentences) {
    const sent = rawSent.trim();
    if (!sent) continue;

    if (sent.length <= maxChunkChars) {
      chunks.push(wrapTwoLines(sent, maxCharsPerLine));
      continue;
    }

    const words = sent.split(/\s+/);
    let buf: string[] = [];
    let bufLen = 0;

    for (const w of words) {
      const nextLen = bufLen === 0 ? w.length : bufLen + 1 + w.length;
      if (buf.length > 0 && nextLen > maxChunkChars) {
        chunks.push(wrapTwoLines(buf.join(' '), maxCharsPerLine));
        buf = [w];
        bufLen = w.length;
      } else {
        buf.push(w);
        bufLen = nextLen;
      }
    }
    if (buf.length > 0) {
      chunks.push(wrapTwoLines(buf.join(' '), maxCharsPerLine));
    }
  }

  return chunks;
}

function wrapTwoLines(text: string, maxCharsPerLine: number): string {
  if (text.length <= maxCharsPerLine) return text;
  const words = text.split(/\s+/);
  let bestSplit = -1;
  let bestBalance = Infinity;

  let left = '';
  for (let i = 0; i < words.length - 1; i++) {
    left = left ? `${left} ${words[i]}` : words[i];
    const right = words.slice(i + 1).join(' ');
    if (left.length <= maxCharsPerLine && right.length <= maxCharsPerLine) {
      const balance = Math.abs(left.length - right.length);
      if (balance < bestBalance) {
        bestBalance = balance;
        bestSplit = i;
      }
    }
  }

  if (bestSplit !== -1) {
    return `${words.slice(0, bestSplit + 1).join(' ')}\n${words.slice(bestSplit + 1).join(' ')}`;
  }

  // Fallback greedy wrap
  const line1: string[] = [];
  const line2: string[] = [];
  let len1 = 0;
  for (const w of words) {
    if (line2.length === 0 && (len1 === 0 || len1 + 1 + w.length <= maxCharsPerLine)) {
      line1.push(w);
      len1 = len1 === 0 ? w.length : len1 + 1 + w.length;
    } else {
      line2.push(w);
    }
  }
  return line2.length > 0 ? `${line1.join(' ')}\n${line2.join(' ')}` : line1.join(' ');
}

/**
 * Generate timed SubRip (`.srt`) captions from spoken segments and beat/cue timings.
 */
export function buildAvSrt(parsed: ParsedAvScript, wpm?: number): string {
  const effectiveWpm = Math.max(80, wpm ?? parsed.wpm ?? 145);
  const blocks: string[] = [];
  let seq = 1;
  let cursorSec = 0;

  for (const row of parsed.rows) {
    const rowSpokenText = row.spoken.join(' ').trim();
    const rowCueDur = row.cueDurationSec;

    if (!rowSpokenText) {
      // Silent timed beat (e.g. [B-ROLL: 4s], [PAUSE: 2.5s]): advance clock without caption
      cursorSec += rowCueDur;
      continue;
    }

    const firstSpokenLine = row.spokenLines[0]?.line ?? row.line;
    let leadCueDur = 0;
    let tailCueDur = 0;
    for (const cue of row.cues) {
      const dur = cue.durationSec ?? 0;
      if (dur <= 0) continue;
      if (!cue.inline && cue.line < firstSpokenLine) {
        leadCueDur += dur;
      } else {
        tailCueDur += dur;
      }
    }

    cursorSec += leadCueDur;

    const chunks = splitCaptionChunks(rowSpokenText);
    const totalWords = chunks.reduce((s, c) => s + countWords(c), 0);
    const spokenWindowSec =
      row.spokenWords > 0 ? (row.spokenWords / effectiveWpm) * 60 : 0;

    let chunkCursor = cursorSec;
    for (let idx = 0; idx < chunks.length; idx++) {
      const chunk = chunks[idx];
      const cw = Math.max(1, countWords(chunk));
      const chunkDur =
        totalWords > 0 ? spokenWindowSec * (cw / totalWords) : spokenWindowSec / chunks.length;
      const start = chunkCursor;
      const end = Math.max(start + 0.5, chunkCursor + chunkDur);

      blocks.push(
        `${seq}\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}\n${chunk}`
      );
      seq++;
      chunkCursor = end;
    }

    cursorSec = Math.max(chunkCursor, cursorSec + spokenWindowSec) + tailCueDur;
  }

  return blocks.join('\n\n');
}

/**
 * Build clean YouTube description chapters from level-2 (`##`) beats only.
 * Strips both leading timestamps (`0:00 —`) AND numeric prefixes (`01 — `, `1. `, `02: `),
 * and uses unique beat IDs so duplicate beat titles never double-count.
 */
export function buildCleanYoutubeChapters(parsed: ParsedAvScript): string {
  const levelTwoBeats = parsed.beatInfos.filter((b) => b.level === 2);

  if (levelTwoBeats.length === 0) {
    const fallback = cleanChapterTitle(parsed.title || 'Intro') || 'Intro';
    return `0:00 ${fallback}`;
  }

  const lines: string[] = [];
  let runningSec = 0;

  // Include any spoken/timed rows before the first ## Beat as 0:00 Intro
  const introRows = parsed.rows.filter((r) => r.beatId === 'av-intro');
  if (introRows.length > 0) {
    const introSec = introRows.reduce((s, r) => s + r.durationSec, 0);
    lines.push('0:00 Intro');
    runningSec += introSec;
  }

  for (const beat of levelTwoBeats) {
    const clean = cleanChapterTitle(beat.label);
    lines.push(`${formatDuration(runningSec)} ${clean}`);
    const beatRows = parsed.rows.filter((r) => r.beatId === beat.id);
    runningSec += beatRows.reduce((s, r) => s + r.durationSec, 0);
  }

  return lines.join('\n');
}

function getAvBeatSpan(lines: string[], startLine1: number): { startIdx: number; endIdx: number } | null {
  const startIdx = startLine1 - 1;
  if (startIdx < 0 || startIdx >= lines.length) return null;

  const trimmed = lines[startIdx].trim();
  const headingMatch = trimmed.match(/^(#{1,6})\s+/);
  if (!headingMatch) return null;

  const level = headingMatch[1].length;
  let endIdx = lines.length;

  for (let i = startIdx + 1; i < lines.length; i++) {
    const m = lines[i].trim().match(/^(#{1,6})\s+/);
    if (m && m[1].length <= level) {
      endIdx = i;
      break;
    }
  }

  while (endIdx > startIdx + 1 && lines[endIdx - 1].trim() === '') {
    endIdx--;
  }

  return { startIdx, endIdx };
}

/**
 * Safely drag-reorder an AV script beat (`##` or `###` section) from `fromLine` to `toLine` (1-indexed).
 */
export function reorderAvBeat(content: string, fromLine: number, toLine: number): string {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  if (fromLine === toLine || fromLine < 1 || fromLine > lines.length) {
    return content;
  }

  const fromSpan = getAvBeatSpan(lines, fromLine);
  if (!fromSpan) return content;

  const toIdxRaw = Math.max(0, Math.min(lines.length, toLine - 1));
  if (toIdxRaw >= fromSpan.startIdx && toIdxRaw < fromSpan.endIdx) {
    return content;
  }

  let insertBeforeIdx: number;
  if (toLine < fromLine) {
    insertBeforeIdx = toIdxRaw;
  } else if (toIdxRaw >= lines.length) {
    insertBeforeIdx = lines.length;
  } else {
    const targetSpan = getAvBeatSpan(lines, toLine);
    insertBeforeIdx = targetSpan ? targetSpan.endIdx : toIdxRaw;
  }

  const movedBlock = lines.slice(fromSpan.startIdx, fromSpan.endIdx);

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

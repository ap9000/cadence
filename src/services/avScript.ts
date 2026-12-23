import type { OutlineItem } from '../types';

export interface AvRow {
  id: string;
  section: string;
  beat?: string;
  line: number;
  cues: { tag: string; detail: string }[];
  spoken: string[];
  spokenWords: number;
  durationSec: number;
}

export interface ParsedAvScript {
  title: string;
  rows: AvRow[];
  beats: OutlineItem[];
  totalSpokenWords: number;
  totalDurationSec: number;
}

const CUE_RE = /^\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD)\s*:?\s*(.*)\]$/i;

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function formatDuration(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function parseAvScript(content: string, wpm = 145): ParsedAvScript {
  const lines = content.split('\n');
  let title = 'Untitled Video Script';
  const rows: AvRow[] = [];
  const beats: OutlineItem[] = [];

  let currentRow: AvRow | null = null;
  let currentBeat = 'Opening';

  const commitRow = () => {
    if (currentRow && (currentRow.cues.length > 0 || currentRow.spoken.length > 0)) {
      const words = countWords(currentRow.spoken.join(' '));
      currentRow.spokenWords = words;
      currentRow.durationSec = words > 0 ? Math.round((words / Math.max(80, wpm)) * 60) : 0;
      rows.push(currentRow);
    }
    currentRow = null;
  };

  lines.forEach((raw, idx) => {
    const lineNum = idx + 1;
    const trimmed = raw.trim();

    if (!trimmed) {
      return;
    }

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

    const beatMatch = trimmed.match(/^#{2,3}\s+(.+)$/);
    if (beatMatch) {
      commitRow();
      currentBeat = beatMatch[1].trim();
      beats.push({
        id: `av-beat-${lineNum}`,
        label: currentBeat,
        line: lineNum,
        level: 2,
        kind: 'beat',
      });
      currentRow = {
        id: `row-${lineNum}`,
        section: currentBeat,
        beat: currentBeat,
        line: lineNum,
        cues: [],
        spoken: [],
        spokenWords: 0,
        durationSec: 0,
      };
      return;
    }

    const cueMatch = trimmed.match(CUE_RE);
    if (cueMatch) {
      // If currentRow already has spoken lines, start a new paired visual/audio row
      if (currentRow && currentRow.spoken.length > 0) {
        commitRow();
      }
      if (!currentRow) {
        currentRow = {
          id: `row-${lineNum}`,
          section: currentBeat,
          line: lineNum,
          cues: [],
          spoken: [],
          spokenWords: 0,
          durationSec: 0,
        };
      }
      currentRow.cues.push({
        tag: cueMatch[1].toUpperCase(),
        detail: cueMatch[2].trim(),
      });
      return;
    }

    // Spoken narration / voiceover text
    if (!currentRow) {
      currentRow = {
        id: `row-${lineNum}`,
        section: currentBeat,
        beat: currentBeat,
        line: lineNum,
        cues: [],
        spoken: [],
        spokenWords: 0,
        durationSec: 0,
      };
    }
    currentRow.spoken.push(trimmed);
  });

  commitRow();

  const totalSpokenWords = rows.reduce((sum, r) => sum + r.spokenWords, 0);
  const totalDurationSec = rows.reduce((sum, r) => sum + r.durationSec, 0);

  // Annotate beat durations in outline using full section duration
  let runningSec = 0;
  for (const beat of beats) {
    if (beat.level === 2) {
      const beatRows = rows.filter((r) => r.section === beat.label);
      const sec = beatRows.reduce((s, r) => s + r.durationSec, 0);
      beat.detail = `${formatDuration(runningSec)} · ~${formatDuration(sec)}`;
      runningSec += sec;
    }
  }

  return {
    title,
    rows,
    beats,
    totalSpokenWords,
    totalDurationSec,
  };
}

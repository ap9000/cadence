import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Gauge,
  Mic,
  MicOff,
  Minus,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Timer,
  X,
} from 'lucide-react';
import type { TeleprompterState, WorkspaceDocument } from '../types';
import {
  formatDuration,
  getAvCueSpec,
  parseAvScript,
  type AvCue,
} from '../services/avScript';
import { formatFountainInline, parseFountain } from '../services/fountain';
import {
  parseInlineMarkdown,
  unescapeInlineMarkdown,
  type RichInlineNode,
} from '../services/inlineMarkdown';

export interface TeleprompterModalProps {
  open: boolean;
  doc: WorkspaceDocument;
  speakingWpm: number;
  onClose: () => void;
  remoteState?: TeleprompterState | null;
  onBroadcastState?: (state: TeleprompterState) => void;
  isDesktopTauri?: boolean;
  onLiveEditJump?: (line: number) => void;
}

type CueDisplayMode = 'pills' | 'hidden' | 'full';

interface PrompterBeat {
  index: number;
  id: string;
  label: string;
  line: number;
  startSec?: number;
}

interface PrompterBlock {
  id: string;
  line: number;
  kind: 'beat' | 'subbeat' | 'spoken' | 'cues' | 'character' | 'parenthetical' | 'action' | 'scene';
  html?: string;
  plainText?: string;
  cues?: AvCue[];
  wordCount: number;
  beatIndex: number;
  startSec?: number;
}

interface ParsedPrompterScript {
  title: string;
  blocks: PrompterBlock[];
  beats: PrompterBeat[];
  totalWords: number;
  estimatedSec: number;
}

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderPrompterInlineSlice(
  raw: string,
  start: number,
  end: number,
  nodes: RichInlineNode[]
): string {
  let out = '';
  let cursor = start;

  for (const node of nodes) {
    if (node.from > cursor) {
      out += escapeHtml(unescapeInlineMarkdown(raw.slice(cursor, node.from)));
    }
    const innerStart = node.from + node.openLen;
    const innerEnd = node.to - node.closeLen;

    if (node.kind === 'code') {
      out += `<code>${escapeHtml(raw.slice(innerStart, innerEnd))}</code>`;
    } else if (node.kind === 'link' || node.kind === 'wikilink') {
      const label = node.label ?? node.target ?? raw.slice(innerStart, innerEnd);
      out += escapeHtml(unescapeInlineMarkdown(label));
    } else if (node.kind === 'image') {
      const alt = node.label ?? '';
      if (alt) out += escapeHtml(unescapeInlineMarkdown(alt));
    } else if (node.kind === 'footnote') {
      // Omit footnote markers from spoken teleprompter copy
    } else {
      const inner = renderPrompterInlineSlice(raw, innerStart, innerEnd, node.children || []);
      if (node.kind === 'bold-italic') out += `<strong><em>${inner}</em></strong>`;
      else if (node.kind === 'bold') out += `<strong>${inner}</strong>`;
      else if (node.kind === 'italic') out += `<em>${inner}</em>`;
      else if (node.kind === 'underline') out += `<u>${inner}</u>`;
      else if (node.kind === 'strike') out += `<del>${inner}</del>`;
    }
    cursor = node.to;
  }

  if (cursor < end) {
    out += escapeHtml(unescapeInlineMarkdown(raw.slice(cursor, end)));
  }
  return out;
}

function formatSpokenMarkdown(line: string): string {
  const nodes = parseInlineMarkdown(line, {
    mode: 'markdown',
    wikilinks: true,
    footnotes: true,
  });
  return renderPrompterInlineSlice(line, 0, line.length, nodes);
}

function countPlainWords(text: string): number {
  const cleaned = text.replace(/\*\*\*|\*\*|\*|_|~~|`/g, '').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function findFrontmatterEnd(lines: string[]): number {
  if (lines.length < 3 || lines[0].trim() !== '---') return 0;
  let hasKeyValue = false;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === '---' || trimmed === '...') {
      return hasKeyValue ? i + 1 : 0;
    }
    if (/^[A-Za-z0-9_-]+\s*:/.test(trimmed)) {
      hasKeyValue = true;
    }
  }
  return 0;
}

function buildPrompterScript(doc: WorkspaceDocument, wpm: number): ParsedPrompterScript {
  const safeWpm = Math.max(60, wpm || 145);
  const fallbackTitle = doc.name.replace(/\.(av\.md|fountain|md|txt)$/i, '');

  if (doc.kind === 'av') {
    const parsed = parseAvScript(doc.content, safeWpm);
    const beats: PrompterBeat[] = [];
    const beatIndexById = new Map<string, number>();

    const level2Beats = parsed.beatInfos.filter((b) => b.level === 2);
    level2Beats.forEach((b, idx) => {
      beatIndexById.set(b.id, idx);
      beats.push({
        index: idx,
        id: b.id,
        label: b.cleanLabel || b.label,
        line: b.line,
        startSec: b.startSec,
      });
    });

    const blocks: PrompterBlock[] = [];
    let lastBeatId = '';
    let lastSubBeatId = '';

    for (const row of parsed.rows) {
      const beatIndex = beatIndexById.get(row.beatId) ?? 0;

      if (row.beat && row.beatId !== lastBeatId) {
        lastBeatId = row.beatId;
        lastSubBeatId = '';
        blocks.push({
          id: `tp-beat-${row.beatId}`,
          line: row.line,
          kind: 'beat',
          plainText: row.beat,
          wordCount: 0,
          beatIndex,
          startSec: row.startSec,
        });
      }

      if (row.subBeat && row.subBeatId && row.subBeatId !== lastSubBeatId) {
        lastSubBeatId = row.subBeatId;
        blocks.push({
          id: `tp-sub-${row.subBeatId}`,
          line: row.line,
          kind: 'subbeat',
          plainText: row.subBeat,
          wordCount: 0,
          beatIndex,
          startSec: row.startSec,
        });
      }

      if (row.cues.length > 0) {
        blocks.push({
          id: `tp-cues-${row.id}`,
          line: row.cues[0].line,
          kind: 'cues',
          cues: row.cues,
          wordCount: 0,
          beatIndex,
          startSec: row.startSec,
        });
      }

      for (let i = 0; i < row.spokenLines.length; i++) {
        const sl = row.spokenLines[i];
        blocks.push({
          id: `tp-spoken-${row.id}-${i}`,
          line: sl.line,
          kind: 'spoken',
          html: formatSpokenMarkdown(sl.text),
          plainText: sl.text,
          wordCount: sl.words,
          beatIndex,
          startSec: row.startSec,
        });
      }
    }

    if (beats.length === 0 && blocks.length > 0) {
      beats.push({ index: 0, id: 'av-start', label: 'Start', line: blocks[0].line, startSec: 0 });
    }

    return {
      title: parsed.title || fallbackTitle,
      blocks,
      beats,
      totalWords: parsed.totalSpokenWords,
      estimatedSec: parsed.totalDurationSec,
    };
  }

  if (doc.kind === 'fountain') {
    const parsed = parseFountain(doc.content);
    const beats: PrompterBeat[] = [];
    const blocks: PrompterBlock[] = [];
    let totalWords = 0;
    let currentBeatIdx = -1;

    for (let i = 0; i < parsed.tokens.length; i++) {
      const tok = parsed.tokens[i];
      if (
        tok.type === 'blank' ||
        tok.type === 'title_meta' ||
        tok.type === 'boneyard' ||
        tok.type === 'note' ||
        tok.type === 'synopsis' ||
        tok.type === 'page_break'
      ) {
        continue;
      }

      if (tok.type === 'scene_heading' || tok.type === 'section') {
        currentBeatIdx = beats.length;
        beats.push({
          index: currentBeatIdx,
          id: `ft-beat-${tok.line}`,
          label: tok.text,
          line: tok.line,
        });
        blocks.push({
          id: `tp-ft-scene-${i}`,
          line: tok.line,
          kind: tok.type === 'section' ? 'beat' : 'scene',
          plainText: tok.text,
          wordCount: 0,
          beatIndex: currentBeatIdx,
        });
        continue;
      }

      const activeBeat = Math.max(0, currentBeatIdx);
      if (tok.type === 'character') {
        blocks.push({
          id: `tp-ft-char-${i}`,
          line: tok.line,
          kind: 'character',
          plainText: tok.text,
          wordCount: 0,
          beatIndex: activeBeat,
        });
      } else if (tok.type === 'parenthetical') {
        blocks.push({
          id: `tp-ft-paren-${i}`,
          line: tok.line,
          kind: 'parenthetical',
          plainText: tok.text,
          wordCount: 0,
          beatIndex: activeBeat,
        });
      } else if (tok.type === 'dialogue' || tok.type === 'lyric') {
        const words = countPlainWords(tok.text);
        totalWords += words;
        blocks.push({
          id: `tp-ft-dlg-${i}`,
          line: tok.line,
          kind: 'spoken',
          html: formatFountainInline(tok.text, false),
          plainText: tok.text,
          wordCount: words,
          beatIndex: activeBeat,
        });
      } else if (tok.type === 'action' || tok.type === 'centered' || tok.type === 'transition') {
        const words = countPlainWords(tok.text);
        blocks.push({
          id: `tp-ft-act-${i}`,
          line: tok.line,
          kind: 'action',
          html: formatFountainInline(tok.text, false),
          plainText: tok.text,
          wordCount: Math.round(words * 0.35),
          beatIndex: activeBeat,
        });
      }
    }

    if (beats.length === 0 && blocks.length > 0) {
      beats.push({ index: 0, id: 'ft-start', label: 'Start', line: blocks[0].line });
    }

    return {
      title: parsed.titlePage.title || fallbackTitle,
      blocks,
      beats,
      totalWords: Math.max(totalWords, blocks.reduce((s, b) => s + b.wordCount, 0)),
      estimatedSec: Math.round((totalWords / safeWpm) * 60),
    };
  }

  // Markdown / essay / keynote / speech mode
  const rawLines = doc.content.replace(/\r\n/g, '\n').split('\n');
  const startIdx = findFrontmatterEnd(rawLines);
  const beats: PrompterBeat[] = [];
  const blocks: PrompterBlock[] = [];
  let title = fallbackTitle;
  let totalWords = 0;
  let currentBeatIdx = -1;
  let inFence = false;
  let paraLines: string[] = [];
  let paraStartLine = 0;

  const flushPara = () => {
    if (paraLines.length === 0) return;
    const joined = paraLines.join(' ').trim();
    const words = countPlainWords(joined);
    totalWords += words;
    blocks.push({
      id: `tp-md-p-${paraStartLine}`,
      line: paraStartLine,
      kind: 'spoken',
      html: formatSpokenMarkdown(joined),
      plainText: joined,
      wordCount: words,
      beatIndex: Math.max(0, currentBeatIdx),
    });
    paraLines = [];
    paraStartLine = 0;
  };

  for (let i = startIdx; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();
    const lineNum = i + 1;

    if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
      flushPara();
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    if (!trimmed || /^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushPara();
      continue;
    }

    // Footnote definition — skip from spoken copy
    if (/^\[\^[^\]\s]+\]:/.test(trimmed)) {
      flushPara();
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (heading) {
      flushPara();
      const level = heading[1].length;
      const text = heading[2].trim();
      if (level === 1 && title === fallbackTitle) {
        title = text;
      }
      if (level <= 3) {
        currentBeatIdx = beats.length;
        beats.push({
          index: currentBeatIdx,
          id: `md-beat-${lineNum}`,
          label: text,
          line: lineNum,
        });
      }
      blocks.push({
        id: `tp-md-h-${lineNum}`,
        line: lineNum,
        kind: level <= 2 ? 'beat' : 'subbeat',
        plainText: text,
        wordCount: 0,
        beatIndex: Math.max(0, currentBeatIdx),
      });
      continue;
    }

    const cleanedLine = trimmed
      .replace(/^>\s?/, '')
      .replace(/^(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, '');

    if (!cleanedLine || /^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(cleanedLine)) {
      continue;
    }

    if (paraLines.length === 0) paraStartLine = lineNum;
    paraLines.push(cleanedLine);
  }
  flushPara();

  if (beats.length === 0 && blocks.length > 0) {
    beats.push({ index: 0, id: 'md-start', label: 'Start', line: blocks[0].line });
  }

  return {
    title,
    blocks,
    beats,
    totalWords,
    estimatedSec: Math.round((totalWords / safeWpm) * 60),
  };
}

export function TeleprompterModal(props: TeleprompterModalProps) {
  if (!props.open) return null;
  return <TeleprompterStage key={props.doc.path} {...props} />;
}

function TeleprompterStage({
  doc,
  speakingWpm,
  onClose,
  remoteState,
  onBroadcastState,
  isDesktopTauri = false,
  onLiveEditJump,
}: TeleprompterModalProps) {
  const [playing, setPlaying] = useState(false);
  const [wpm, setWpm] = useState(() => Math.max(60, Math.min(260, speakingWpm || 145)));
  const [columnWidthPct, setColumnWidthPct] = useState(52);
  const [fontSizePx, setFontSizePx] = useState(44);
  const [eyeLinePct, setEyeLinePct] = useState(30);
  const [mirrorX, setMirrorX] = useState(false);
  const [mirrorY, setMirrorY] = useState(false);
  const [cueMode, setCueMode] = useState<CueDisplayMode>('pills');
  const [countdownEnabled, setCountdownEnabled] = useState(true);
  const [countdownNum, setCountdownNum] = useState<number | null>(null);
  const [activeBeatIndex, setActiveBeatIndex] = useState(0);
  const [syncEnabled, setSyncEnabled] = useState(() => Boolean(onBroadcastState));
  const [contentProtected, setContentProtected] = useState(false);
  const [protectError, setProtectError] = useState<string | null>(null);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [hudDimmed, setHudDimmed] = useState(false);
  const [graceBanner, setGraceBanner] = useState(false);
  const [scrollProgressPct, setScrollProgressPct] = useState(0);
  const [lastRemoteTs, setLastRemoteTs] = useState(0);
  const [pendingRemoteScrollRatio, setPendingRemoteScrollRatio] = useState<number | null>(null);
  const [voiceFollow, setVoiceFollow] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<string | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const blockRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const scrollFloatRef = useRef(0);
  const lastFrameTimeRef = useRef<number | null>(null);
  const gracePauseUntilRef = useRef(0);
  const graceTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const hudDimTimerRef = useRef<number | null>(null);
  const lastBroadcastTsRef = useRef(0);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const wasProtectedRef = useRef(false);
  const speechRecRef = useRef<{ stop: () => void; abort?: () => void } | null>(null);
  const voiceBlockIdxRef = useRef(0);

  const effectiveSync = syncEnabled && Boolean(onBroadcastState);

  // Incoming remote teleprompter sync state (React render-time prop adjustment, zero cascading effects)
  if (
    effectiveSync &&
    remoteState &&
    remoteState.updatedAt > lastRemoteTs &&
    (!remoteState.docPath || remoteState.docPath === doc.path)
  ) {
    setLastRemoteTs(remoteState.updatedAt);
    setPlaying(remoteState.playing);
    if (remoteState.playing && countdownNum !== null) {
      setCountdownNum(null);
    }
    setWpm(Math.max(60, Math.min(260, remoteState.wpm)));
    setMirrorX(remoteState.mirrorX);
    setMirrorY(remoteState.mirrorY);
    setColumnWidthPct(Math.max(38, Math.min(80, remoteState.columnWidthPct)));
    setFontSizePx(Math.max(24, Math.min(84, remoteState.fontSizePx)));
    setCueMode(remoteState.cueMode);
    setEyeLinePct(Math.max(18, Math.min(45, remoteState.eyeLinePct)));
    setActiveBeatIndex(remoteState.activeBeatIndex);
    setScrollProgressPct(Math.round(remoteState.scrollRatio * 100));
    setPendingRemoteScrollRatio(remoteState.scrollRatio);
  }

  const script = useMemo(() => buildPrompterScript(doc, wpm), [doc, wpm]);

  const getMaxScroll = useCallback((): number => {
    const vp = viewportRef.current;
    if (!vp) return 0;
    return Math.max(0, vp.scrollHeight - vp.clientHeight);
  }, []);

  const getScrollRatio = useCallback((): number => {
    const maxScroll = getMaxScroll();
    if (maxScroll <= 0) return 0;
    return Math.max(0, Math.min(1, scrollFloatRef.current / maxScroll));
  }, [getMaxScroll]);

  const emitSyncState = useCallback(
    (overrides?: Partial<TeleprompterState>, force = false) => {
      if (!effectiveSync || !onBroadcastState) return;
      const now = Date.now();
      if (!force && now - lastBroadcastTsRef.current < 120) return;
      lastBroadcastTsRef.current = now;

      const payload: TeleprompterState = {
        docPath: doc.path,
        playing: overrides?.playing ?? playing,
        wpm: overrides?.wpm ?? wpm,
        scrollRatio: overrides?.scrollRatio ?? getScrollRatio(),
        mirrorX: overrides?.mirrorX ?? mirrorX,
        mirrorY: overrides?.mirrorY ?? mirrorY,
        columnWidthPct: overrides?.columnWidthPct ?? columnWidthPct,
        fontSizePx: overrides?.fontSizePx ?? fontSizePx,
        cueMode: overrides?.cueMode ?? cueMode,
        activeBeatIndex: overrides?.activeBeatIndex ?? activeBeatIndex,
        eyeLinePct: overrides?.eyeLinePct ?? eyeLinePct,
        updatedAt: now,
      };
      onBroadcastState(payload);
    },
    [
      effectiveSync,
      onBroadcastState,
      doc.path,
      playing,
      wpm,
      getScrollRatio,
      mirrorX,
      mirrorY,
      columnWidthPct,
      fontSizePx,
      cueMode,
      activeBeatIndex,
      eyeLinePct,
    ]
  );

  // Cancel timers cleanly
  const clearCountdown = useCallback(() => {
    if (countdownTimerRef.current !== null) {
      window.clearTimeout(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    setCountdownNum(null);
  }, []);

  const clearGracePause = useCallback(() => {
    gracePauseUntilRef.current = 0;
    if (graceTimerRef.current !== null) {
      window.clearTimeout(graceTimerRef.current);
      graceTimerRef.current = null;
    }
    setGraceBanner(false);
  }, []);

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      if (countdownTimerRef.current !== null) window.clearTimeout(countdownTimerRef.current);
      if (graceTimerRef.current !== null) window.clearTimeout(graceTimerRef.current);
      if (hudDimTimerRef.current !== null) window.clearTimeout(hudDimTimerRef.current);
    };
  }, []);

  // Apply imperative scroll position from incoming remote sync
  useEffect(() => {
    if (pendingRemoteScrollRatio === null) return;
    const vp = viewportRef.current;
    if (!vp) return;
    const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
    const targetScroll = Math.max(0, Math.min(maxScroll, pendingRemoteScrollRatio * maxScroll));
    if (maxScroll > 0 && Math.abs(targetScroll - vp.scrollTop) > maxScroll * 0.008) {
      scrollFloatRef.current = targetScroll;
      vp.scrollTop = targetScroll;
    }
  }, [pendingRemoteScrollRatio, lastRemoteTs]);

  // Screen Wake Lock while mounted
  useEffect(() => {
    let cancelled = false;

    const acquireWakeLock = async () => {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      };
      if (!nav.wakeLock) return;
      try {
        const sentinel = await nav.wakeLock.request('screen');
        if (cancelled) {
          await sentinel.release().catch(() => {});
          return;
        }
        wakeLockRef.current = sentinel;
        setWakeLockActive(true);
      } catch {
        setWakeLockActive(false);
      }
    };

    void acquireWakeLock();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !cancelled) {
        void acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, []);

  // Screen-share-hidden content protection cleanup on unmount
  const applyWindowContentProtection = useCallback(async (nextProtected: boolean) => {
    setProtectError(null);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('set_window_content_protected', { protected: nextProtected });
      wasProtectedRef.current = nextProtected;
      setContentProtected(nextProtected);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to toggle screen-share privacy';
      setProtectError(msg);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (wasProtectedRef.current && isDesktopTauri) {
        void import('@tauri-apps/api/core')
          .then(({ invoke }) => invoke('set_window_content_protected', { protected: false }))
          .catch(() => {});
        wasProtectedRef.current = false;
      }
    };
  }, [isDesktopTauri]);

  // Track which beat is aligned at the eye-line reticle
  const syncActiveBeatFromScroll = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || script.beats.length === 0) return;

    const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
    if (maxScroll > 0) {
      setScrollProgressPct(Math.round((vp.scrollTop / maxScroll) * 100));
    }

    const vpRect = vp.getBoundingClientRect();
    const eyeLineY = vpRect.top + (vpRect.height * eyeLinePct) / 100;

    let currentBeat = 0;
    for (const block of script.blocks) {
      const el = blockRefs.current.get(block.id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top <= eyeLineY + 24) {
        currentBeat = block.beatIndex;
      } else {
        break;
      }
    }
    setActiveBeatIndex((prev) => (prev === currentBeat ? prev : currentBeat));
  }, [script.beats.length, script.blocks, eyeLinePct]);

  // Calibrated smooth requestAnimationFrame WPM auto-scroll loop
  useEffect(() => {
    if (!playing) {
      lastFrameTimeRef.current = null;
      return;
    }

    let rafId = 0;

    const tick = (now: number) => {
      const vp = viewportRef.current;
      const track = trackRef.current;
      if (!vp || !track) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      if (lastFrameTimeRef.current === null) {
        lastFrameTimeRef.current = now;
        scrollFloatRef.current = vp.scrollTop;
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      const dtSec = Math.min(0.1, (now - lastFrameTimeRef.current) / 1000);
      lastFrameTimeRef.current = now;

      // Honor 1.5s retake grace pause after rewind
      if (now < gracePauseUntilRef.current) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
      if (maxScroll <= 0) {
        setPlaying(false);
        return;
      }

      // Measure actual rendered pixels per spoken word based on current font size & column width
      const trackHeight = Math.max(1, track.offsetHeight);
      const effectiveWords = Math.max(1, script.totalWords);
      const pxPerWord = Math.max(1.2, Math.min(48, trackHeight / effectiveWords));
      const pxPerSec = (wpm / 60) * pxPerWord;

      const nextScroll = Math.min(maxScroll, scrollFloatRef.current + pxPerSec * dtSec);
      scrollFloatRef.current = nextScroll;
      vp.scrollTop = nextScroll;

      syncActiveBeatFromScroll();
      emitSyncState({ scrollRatio: nextScroll / maxScroll }, false);

      if (nextScroll >= maxScroll - 0.5) {
        setPlaying(false);
        emitSyncState({ playing: false, scrollRatio: 1 }, true);
        return;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      lastFrameTimeRef.current = null;
    };
  }, [playing, wpm, script.totalWords, syncActiveBeatFromScroll, emitSyncState]);

  // Auto-dim controls calmly while rolling
  const pokeHud = useCallback(() => {
    setHudDimmed(false);
    if (hudDimTimerRef.current !== null) {
      window.clearTimeout(hudDimTimerRef.current);
      hudDimTimerRef.current = null;
    }
    if (playing && !controlsOpen) {
      hudDimTimerRef.current = window.setTimeout(() => {
        setHudDimmed(true);
      }, 2400);
    }
  }, [playing, controlsOpen]);

  useEffect(() => {
    if (!playing || controlsOpen) {
      if (hudDimTimerRef.current !== null) {
        window.clearTimeout(hudDimTimerRef.current);
        hudDimTimerRef.current = null;
      }
      return;
    }
    hudDimTimerRef.current = window.setTimeout(() => {
      setHudDimmed(true);
    }, 2400);
    return () => {
      if (hudDimTimerRef.current !== null) {
        window.clearTimeout(hudDimTimerRef.current);
        hudDimTimerRef.current = null;
      }
    };
  }, [playing, controlsOpen]);

  const startRollingNow = useCallback(() => {
    clearCountdown();
    clearGracePause();
    setPlaying(true);
    emitSyncState({ playing: true }, true);
  }, [clearCountdown, clearGracePause, emitSyncState]);

  const togglePlayPause = useCallback(() => {
    if (countdownNum !== null) {
      clearCountdown();
      return;
    }
    if (playing) {
      clearGracePause();
      setPlaying(false);
      emitSyncState({ playing: false }, true);
      return;
    }
    // If at very end, rewind to top before rolling
    const vp = viewportRef.current;
    if (vp) {
      const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
      if (maxScroll > 0 && vp.scrollTop >= maxScroll - 4) {
        scrollFloatRef.current = 0;
        vp.scrollTop = 0;
        setActiveBeatIndex(0);
      }
    }

    if (countdownEnabled) {
      setCountdownNum(3);
      countdownTimerRef.current = window.setTimeout(() => {
        setCountdownNum(2);
        countdownTimerRef.current = window.setTimeout(() => {
          setCountdownNum(1);
          countdownTimerRef.current = window.setTimeout(() => {
            startRollingNow();
          }, 720);
        }, 720);
      }, 720);
    } else {
      startRollingNow();
    }
  }, [
    countdownNum,
    clearCountdown,
    playing,
    clearGracePause,
    emitSyncState,
    countdownEnabled,
    startRollingNow,
  ]);

  // 5-Line / Previous-Sentence Quick Rewind with 1.5s grace pause for clean retakes
  const handleQuickRewind = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;

    const linePx = fontSizePx * 1.48;
    const defaultRewindPx = linePx * 5;
    const eyeLineOffset = (vp.clientHeight * eyeLinePct) / 100;
    const currentScroll = vp.scrollTop;

    // Look for a spoken block start 1.5–7 lines above the eye-line for sentence/paragraph-aligned retakes
    let targetScroll = Math.max(0, currentScroll - defaultRewindPx);
    for (let i = script.blocks.length - 1; i >= 0; i--) {
      const block = script.blocks[i];
      if (block.kind !== 'spoken') continue;
      const el = blockRefs.current.get(block.id);
      if (!el) continue;
      const blockAlignedScroll = Math.max(0, el.offsetTop - eyeLineOffset);
      const delta = currentScroll - blockAlignedScroll;
      if (delta >= linePx * 1.5 && delta <= linePx * 7.5) {
        targetScroll = blockAlignedScroll;
        break;
      }
    }

    scrollFloatRef.current = targetScroll;
    vp.scrollTo({ top: targetScroll, behavior: 'smooth' });
    syncActiveBeatFromScroll();

    const maxScroll = Math.max(1, vp.scrollHeight - vp.clientHeight);
    emitSyncState({ scrollRatio: targetScroll / maxScroll }, true);

    if (playing) {
      clearGracePause();
      gracePauseUntilRef.current = performance.now() + 1500;
      setGraceBanner(true);
      graceTimerRef.current = window.setTimeout(() => {
        setGraceBanner(false);
        graceTimerRef.current = null;
      }, 1500);
    }
  }, [
    fontSizePx,
    eyeLinePct,
    script.blocks,
    syncActiveBeatFromScroll,
    emitSyncState,
    playing,
    clearGracePause,
  ]);

  const jumpToBeat = useCallback(
    (beatIdx: number) => {
      const vp = viewportRef.current;
      if (!vp) return;
      const targetBlock = script.blocks.find((b) => b.beatIndex === beatIdx);
      if (!targetBlock) return;
      const el = blockRefs.current.get(targetBlock.id);
      if (!el) return;

      const eyeLineOffset = (vp.clientHeight * eyeLinePct) / 100;
      const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
      const nextTop = Math.max(0, Math.min(maxScroll, el.offsetTop - eyeLineOffset));

      scrollFloatRef.current = nextTop;
      vp.scrollTo({ top: nextTop, behavior: 'smooth' });
      setActiveBeatIndex(beatIdx);
      if (maxScroll > 0) {
        setScrollProgressPct(Math.round((nextTop / maxScroll) * 100));
        emitSyncState({ activeBeatIndex: beatIdx, scrollRatio: nextTop / maxScroll }, true);
      } else {
        emitSyncState({ activeBeatIndex: beatIdx, scrollRatio: 0 }, true);
      }
    },
    [script.blocks, eyeLinePct, emitSyncState]
  );

  const adjustWpm = useCallback(
    (delta: number) => {
      setWpm((prev) => {
        const next = Math.max(60, Math.min(260, prev + delta));
        emitSyncState({ wpm: next }, true);
        return next;
      });
    },
    [emitSyncState]
  );

  const adjustFontSize = useCallback(
    (delta: number) => {
      setFontSizePx((prev) => {
        const next = Math.max(24, Math.min(84, prev + delta));
        emitSyncState({ fontSizePx: next }, true);
        return next;
      });
    },
    [emitSyncState]
  );

  // Keyboard shortcuts while mounted
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isRangeOrInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if (e.key === 'Escape') {
        e.preventDefault();
        if (countdownNum !== null) {
          clearCountdown();
          return;
        }
        onClose();
        return;
      }

      if (isRangeOrInput) return;

      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'ArrowLeft' || e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        handleQuickRewind();
      } else if (e.key === 'ArrowUp' || e.key === '+' || e.key === '=') {
        e.preventDefault();
        adjustWpm(e.shiftKey ? 10 : 5);
      } else if (e.key === 'ArrowDown' || e.key === '-') {
        e.preventDefault();
        adjustWpm(e.shiftKey ? -10 : -5);
      } else if (e.key === ']') {
        e.preventDefault();
        adjustFontSize(2);
      } else if (e.key === '[') {
        e.preventDefault();
        adjustFontSize(-2);
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        setMirrorX((prev) => {
          const next = !prev;
          emitSyncState({ mirrorX: next }, true);
          return next;
        });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    countdownNum,
    clearCountdown,
    onClose,
    togglePlayPause,
    handleQuickRewind,
    adjustWpm,
    adjustFontSize,
    emitSyncState,
  ]);

  const handleManualScroll = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    if (!playing) {
      scrollFloatRef.current = vp.scrollTop;
      syncActiveBeatFromScroll();
      const maxScroll = Math.max(1, vp.scrollHeight - vp.clientHeight);
      emitSyncState({ scrollRatio: vp.scrollTop / maxScroll }, false);
    } else if (Math.abs(vp.scrollTop - scrollFloatRef.current) > 8) {
      // User manually nudged scroll wheel or touch during playback — honor immediately
      scrollFloatRef.current = vp.scrollTop;
      syncActiveBeatFromScroll();
    }
  }, [playing, syncActiveBeatFromScroll, emitSyncState]);

  const handleResetTop = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    scrollFloatRef.current = 0;
    voiceBlockIdxRef.current = 0;
    vp.scrollTo({ top: 0, behavior: 'smooth' });
    setActiveBeatIndex(0);
    setScrollProgressPct(0);
    emitSyncState({ scrollRatio: 0, activeBeatIndex: 0 }, true);
  }, [emitSyncState]);

  // Normalized word tokens per block for fast Voice-Tracked Auto-Scroll
  const voiceBlockTokens = useMemo(() => {
    return script.blocks.map((block) => {
      const raw =
        block.plainText ||
        (block.html ? block.html.replace(/<[^>]+>/g, ' ') : '');
      return raw
        .toLowerCase()
        .replace(/[^a-z0-9'\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 0);
    });
  }, [script.blocks]);

  const toggleVoiceFollow = useCallback(() => {
    if (voiceFollow) {
      setVoiceFollow(false);
      setVoiceStatus(null);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => unknown;
      webkitSpeechRecognition?: new () => unknown;
    };
    if (!win.SpeechRecognition && !win.webkitSpeechRecognition) {
      setVoiceStatus('Voice Follow requires Web Speech API (unavailable here — use WPM scroll)');
      return;
    }
    clearCountdown();
    setPlaying(false);
    setVoiceStatus('Listening… speak to advance');
    setVoiceFollow(true);
  }, [voiceFollow, clearCountdown]);

  // Web Speech API live tracking effect
  useEffect(() => {
    if (!voiceFollow) {
      if (speechRecRef.current) {
        try {
          speechRecRef.current.stop();
        } catch {
          // ignore
        }
        speechRecRef.current = null;
      }
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: ((e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
        onerror: ((e: { error?: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: ((e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
        onerror: ((e: { error?: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };

    const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechCtor) return;

    // Seed starting block index from current scroll position
    const vpInit = viewportRef.current;
    if (vpInit) {
      const eyeY = vpInit.scrollTop + (vpInit.clientHeight * eyeLinePct) / 100;
      let nearest = 0;
      for (let i = 0; i < script.blocks.length; i++) {
        const el = blockRefs.current.get(script.blocks[i].id);
        if (el && el.offsetTop <= eyeY + 24) nearest = i;
      }
      voiceBlockIdxRef.current = nearest;
    }

    let active = true;
    const rec = new SpeechCtor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || 'en-US';

    rec.onresult = (event) => {
      if (!active) return;
      const vp = viewportRef.current;
      if (!vp) return;

      // Concatenate last 2 speech results to get a crisp sliding window of spoken words
      const total = event.results.length;
      const pieces: string[] = [];
      for (let i = Math.max(0, total - 2); i < total; i++) {
        const t = event.results[i]?.[0]?.transcript;
        if (t) pieces.push(t);
      }
      const spokenTokens = pieces
        .join(' ')
        .toLowerCase()
        .replace(/[^a-z0-9'\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 2);
      if (spokenTokens.length === 0) return;

      const tail = spokenTokens.slice(-6);
      const startIdx = Math.max(0, voiceBlockIdxRef.current);
      const endIdx = Math.min(script.blocks.length - 1, startIdx + 7);

      let bestIdx = -1;
      let bestScore = 0;
      let bestFrac = 0;

      for (let bi = startIdx; bi <= endIdx; bi++) {
        const tokens = voiceBlockTokens[bi];
        if (!tokens || tokens.length === 0) continue;

        let hits = 0;
        let lastMatchedWordIdx = 0;
        for (const sw of tail) {
          const idxInBlock = tokens.findIndex(
            (bw) => bw === sw || (sw.length >= 4 && bw.startsWith(sw))
          );
          if (idxInBlock !== -1) {
            hits += sw.length >= 4 ? 1.5 : 1;
            if (idxInBlock > lastMatchedWordIdx) lastMatchedWordIdx = idxInBlock;
          }
        }

        // Favor closer upcoming blocks slightly to prevent false far jumps
        const distancePenalty = (bi - startIdx) * 0.25;
        const score = hits - distancePenalty;
        if (hits >= 2 && score > bestScore) {
          bestScore = score;
          bestIdx = bi;
          bestFrac = tokens.length > 1 ? lastMatchedWordIdx / tokens.length : 0;
        }
      }

      if (bestIdx !== -1) {
        voiceBlockIdxRef.current = bestIdx;
        const block = script.blocks[bestIdx];
        const el = blockRefs.current.get(block.id);
        if (el) {
          const eyeLineOffset = (vp.clientHeight * eyeLinePct) / 100;
          const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
          const targetTop = Math.max(
            0,
            Math.min(maxScroll, el.offsetTop + el.offsetHeight * bestFrac - eyeLineOffset)
          );
          if (targetTop >= scrollFloatRef.current - 24) {
            scrollFloatRef.current = targetTop;
            vp.scrollTo({ top: targetTop, behavior: 'smooth' });
            syncActiveBeatFromScroll();
            if (maxScroll > 0) {
              emitSyncState({ scrollRatio: targetTop / maxScroll }, false);
            }
          }
        }
        setVoiceStatus(`Tracking · "${tail.slice(-3).join(' ')}"`);
      }
    };

    rec.onerror = (err) => {
      if (!active) return;
      if (err.error === 'not-allowed' || err.error === 'service-not-allowed') {
        setVoiceStatus('Microphone permission denied');
        setVoiceFollow(false);
      } else if (err.error !== 'no-speech') {
        setVoiceStatus(`Voice paused (${err.error || 'mic error'})`);
      }
    };

    rec.onend = () => {
      if (active) {
        try {
          rec.start();
        } catch {
          // ignore restart errors
        }
      }
    };

    speechRecRef.current = rec;
    try {
      rec.start();
    } catch {
      queueMicrotask(() => {
        if (!active) return;
        setVoiceStatus('Could not start microphone');
        setVoiceFollow(false);
      });
    }

    return () => {
      active = false;
      try {
        rec.stop();
      } catch {
        // ignore
      }
      speechRecRef.current = null;
    };
  }, [voiceFollow, script.blocks, voiceBlockTokens, eyeLinePct, syncActiveBeatFromScroll, emitSyncState]);

  const effectiveHudDimmed = playing && !controlsOpen && hudDimmed;

  const stageTransform = [mirrorX ? 'scaleX(-1)' : '', mirrorY ? 'scaleY(-1)' : '']
    .filter(Boolean)
    .join(' ');

  const remainingSec = Math.max(
    0,
    Math.round(script.estimatedSec * (1 - scrollProgressPct / 100))
  );

  return (
    <div
      className={`tp-overlay ${playing ? 'is-playing' : ''} ${effectiveHudDimmed ? 'is-hud-dimmed' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Teleprompter — ${script.title}`}
      onMouseMove={pokeHud}
      onTouchStart={pokeHud}
    >
      {/* Top Control HUD */}
      <header className="tp-topbar">
        <div className="tp-topbar-left">
          <span className="tp-doc-title" title={script.title}>
            {script.title}
          </span>
          <span className="tp-runtime-badge" title="Estimated remaining runtime">
            {formatDuration(remainingSec)} left · {script.totalWords}w
          </span>
          {wakeLockActive && (
            <span className="tp-status-pill" title="Screen Wake Lock active — display stays awake">
              Awake
            </span>
          )}
          {voiceStatus && (
            <span className={`tp-status-pill ${voiceFollow ? 'is-voice-live' : ''}`} title="Voice-Tracked Auto-Scroll status">
              {voiceStatus}
            </span>
          )}
        </div>

        <div className="tp-topbar-center">
          <button
            type="button"
            className={`tp-btn tp-btn-primary ${playing ? 'is-rolling' : ''}`}
            onClick={() => {
              if (voiceFollow) setVoiceFollow(false);
              togglePlayPause();
            }}
            title="Play / Pause (Space)"
          >
            {playing ? <Pause size={14} /> : <Play size={14} />}
            <span>{playing ? 'Pause' : 'Roll'}</span>
          </button>

          <button
            type="button"
            className={`tp-btn ${voiceFollow ? 'is-active' : ''}`}
            onClick={toggleVoiceFollow}
            title="Voice-Tracked Auto-Scroll: scrolls automatically as you speak and pauses when you ad-lib"
          >
            {voiceFollow ? <Mic size={13} /> : <MicOff size={13} />}
            <span>{voiceFollow ? 'Voice On' : 'Voice'}</span>
          </button>

          <button
            type="button"
            className="tp-btn"
            onClick={handleQuickRewind}
            title="Rewind 5 lines with 1.5s retake pause (← or R)"
          >
            <RotateCcw size={13} />
            <span>Rewind</span>
          </button>

          <div className="tp-wpm-pill" aria-label="Speaking pace in words per minute">
            <button
              type="button"
              className="tp-step-btn"
              onClick={() => adjustWpm(-5)}
              title="Slower (↓ or -)"
              aria-label="Decrease WPM"
            >
              <Minus size={12} />
            </button>
            <span className="tp-wpm-readout">
              <Gauge size={12} />
              <strong>{wpm}</strong> WPM
            </span>
            <button
              type="button"
              className="tp-step-btn"
              onClick={() => adjustWpm(5)}
              title="Faster (↑ or +)"
              aria-label="Increase WPM"
            >
              <Plus size={12} />
            </button>
          </div>

          <button
            type="button"
            className={`tp-btn ${countdownEnabled ? 'is-active' : ''}`}
            onClick={() => setCountdownEnabled((v) => !v)}
            title="Toggle 3-2-1 countdown before rolling"
          >
            <Timer size={13} />
            <span>3-2-1</span>
          </button>
        </div>

        <div className="tp-topbar-right">
          {onBroadcastState && (
            <button
              type="button"
              className={`tp-btn ${syncEnabled ? 'is-active' : ''}`}
              onClick={() => setSyncEnabled((v) => !v)}
              title="Sync Play/Pause, WPM, and Beat Jumps across paired phone & desktop"
            >
              <Radio size={13} />
              <span>Sync Paired Devices</span>
            </button>
          )}

          {isDesktopTauri && (
            <button
              type="button"
              className={`tp-btn ${contentProtected ? 'is-active' : ''}`}
              onClick={() => void applyWindowContentProtection(!contentProtected)}
              title="Hide teleprompter window from screen share & screen recordings"
            >
              {contentProtected ? <EyeOff size={13} /> : <Eye size={13} />}
              <span>{contentProtected ? 'Hidden from Share' : 'Hide from Share'}</span>
            </button>
          )}

          <button
            type="button"
            className={`tp-btn ${controlsOpen ? 'is-active' : ''}`}
            onClick={() => setControlsOpen((v) => !v)}
            title="Column width, eye-line reticle, font size, mirror & cues"
          >
            <SlidersHorizontal size={13} />
            <span>Optics</span>
          </button>

          <button
            type="button"
            className="tp-btn tp-btn-close"
            onClick={onClose}
            title="Close Teleprompter (Esc)"
            aria-label="Close Teleprompter"
          >
            <X size={15} />
          </button>
        </div>
      </header>

      {/* Optics & Beam-Splitter Control Strip */}
      {controlsOpen && (
        <div className="tp-optics-bar" role="region" aria-label="Teleprompter Optics Controls">
          <label className="tp-slider-group">
            <span className="tp-slider-label">
              Column Width <strong>{columnWidthPct}%</strong>
            </span>
            <input
              type="range"
              min={38}
              max={80}
              step={1}
              value={columnWidthPct}
              onChange={(e) => {
                const next = Number(e.target.value);
                setColumnWidthPct(next);
                emitSyncState({ columnWidthPct: next }, true);
              }}
            />
          </label>

          <label className="tp-slider-group">
            <span className="tp-slider-label">
              Font Size <strong>{fontSizePx}px</strong>
            </span>
            <input
              type="range"
              min={24}
              max={84}
              step={2}
              value={fontSizePx}
              onChange={(e) => {
                const next = Number(e.target.value);
                setFontSizePx(next);
                emitSyncState({ fontSizePx: next }, true);
              }}
            />
          </label>

          <label className="tp-slider-group">
            <span className="tp-slider-label">
              Eye-Line <strong>{eyeLinePct}%</strong>
            </span>
            <input
              type="range"
              min={18}
              max={45}
              step={1}
              value={eyeLinePct}
              onChange={(e) => {
                const next = Number(e.target.value);
                setEyeLinePct(next);
                emitSyncState({ eyeLinePct: next }, true);
              }}
            />
          </label>

          <div className="tp-optics-group">
            <span className="tp-slider-label">Mirror Rig</span>
            <div className="tp-segmented">
              <button
                type="button"
                className={`tp-seg-btn ${mirrorX ? 'is-active' : ''}`}
                onClick={() => {
                  const next = !mirrorX;
                  setMirrorX(next);
                  emitSyncState({ mirrorX: next }, true);
                }}
                title="Mirror Horizontal for beam-splitter glass (M)"
              >
                <FlipHorizontal2 size={12} />
                <span>Mirror X</span>
              </button>
              <button
                type="button"
                className={`tp-seg-btn ${mirrorY ? 'is-active' : ''}`}
                onClick={() => {
                  const next = !mirrorY;
                  setMirrorY(next);
                  emitSyncState({ mirrorY: next }, true);
                }}
                title="Mirror Vertical"
              >
                <FlipVertical2 size={12} />
                <span>Mirror Y</span>
              </button>
            </div>
          </div>

          <div className="tp-optics-group">
            <span className="tp-slider-label">Non-Spoken Cues</span>
            <div className="tp-segmented" role="radiogroup" aria-label="Cue Shielding Mode">
              {(['pills', 'hidden', 'full'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={cueMode === mode}
                  className={`tp-seg-btn ${cueMode === mode ? 'is-active' : ''}`}
                  onClick={() => {
                    setCueMode(mode);
                    emitSyncState({ cueMode: mode }, true);
                  }}
                >
                  {mode === 'pills' ? 'Pills' : mode === 'hidden' ? 'Hidden' : 'Full'}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            className="tp-btn"
            onClick={handleResetTop}
            title="Jump back to top"
          >
            Top
          </button>
        </div>
      )}

      {protectError && (
        <div className="tp-inline-notice" role="status">
          {protectError}
        </div>
      )}

      {/* Beat / Section Jump Bar */}
      {script.beats.length > 0 && (
        <nav className="tp-beat-bar" aria-label="Jump to Beat or Section">
          {script.beats.map((beat) => (
            <button
              key={beat.id}
              type="button"
              className={`tp-beat-pill ${beat.index === activeBeatIndex ? 'is-active' : ''}`}
              onClick={() => jumpToBeat(beat.index)}
              title={`Jump to ${beat.label}`}
            >
              <span className="tp-beat-pill-label">{beat.label}</span>
              {beat.startSec !== undefined && (
                <span className="tp-beat-pill-time">{formatDuration(beat.startSec)}</span>
              )}
            </button>
          ))}
        </nav>
      )}

      {/* Main Prompter Stage with Eye-Line Reticle */}
      <div className="tp-stage-wrap">
        {/* Camera Eye-Line Reticle + Soft Reading-Zone Band */}
        <div
          className="tp-eyeline-layer"
          aria-hidden="true"
          style={{ ['--tp-eyeline-pct' as string]: `${eyeLinePct}%` }}
        >
          <div className="tp-eyeline-band" style={{ top: `${eyeLinePct}%` }}>
            <div
              className="tp-eyeline-frame"
              style={{ width: `min(94%, ${columnWidthPct + 6}%)` }}
            >
              <span className="tp-reticle-tri tp-reticle-left" />
              <span className="tp-reticle-line" />
              <span className="tp-reticle-tri tp-reticle-right" />
            </div>
          </div>
          <div
            className="tp-fade-top"
            style={{ height: `max(0%, calc(${eyeLinePct}% - 10%))` }}
          />
          <div
            className="tp-fade-bottom"
            style={{ top: `min(100%, calc(${eyeLinePct}% + 26%))` }}
          />
        </div>

        {/* Scrollable Script Column */}
        <div
          ref={viewportRef}
          className="tp-viewport"
          onScroll={handleManualScroll}
          style={{ transform: stageTransform || undefined }}
        >
          <div
            className="tp-column"
            style={{
              width: `${columnWidthPct}%`,
              fontSize: `${fontSizePx}px`,
              paddingTop: `${eyeLinePct}vh`,
              paddingBottom: `${Math.max(55, 100 - eyeLinePct)}vh`,
            }}
          >
            <div ref={trackRef} className="tp-track">
              {script.blocks.length === 0 ? (
                <div className="tp-empty">
                  Add spoken lines or paragraphs to this document to roll the teleprompter.
                </div>
              ) : (
                script.blocks.map((block) => {
                  const bindRef = (el: HTMLDivElement | null) => {
                    if (el) blockRefs.current.set(block.id, el);
                    else blockRefs.current.delete(block.id);
                  };

                  if (block.kind === 'beat' || block.kind === 'subbeat' || block.kind === 'scene') {
                    return (
                      <div
                        key={block.id}
                        ref={bindRef}
                        className={`tp-block tp-block-${block.kind}`}
                        data-line={block.line}
                      >
                        <span className="tp-section-marker">{block.plainText}</span>
                        {block.startSec !== undefined && (
                          <span className="tp-section-time">{formatDuration(block.startSec)}</span>
                        )}
                      </div>
                    );
                  }

                  if (block.kind === 'cues') {
                    if (cueMode === 'hidden') return null;
                    return (
                      <div
                        key={block.id}
                        ref={bindRef}
                        className={`tp-block tp-block-cues tp-cues-${cueMode}`}
                        data-line={block.line}
                        aria-label="Production cue (non-spoken)"
                      >
                        {(block.cues || []).map((cue, idx) => {
                          const spec = getAvCueSpec(cue.tag);
                          return (
                            <span
                              key={`${block.id}-cue-${idx}`}
                              className="tp-cue-pill"
                              data-cue-tone={spec?.tone || 'gray'}
                              style={{
                                ['--cue-color' as string]: spec?.color || '#9ca3af',
                                ['--cue-bg' as string]: spec?.bgColor || 'rgba(156, 163, 175, 0.16)',
                              }}
                            >
                              <span className="tp-cue-tag">{cue.tag}</span>
                              {cue.detail && (
                                <span className="tp-cue-detail">
                                  {cueMode === 'pills' && cue.detail.length > 52
                                    ? `${cue.detail.slice(0, 52)}…`
                                    : cue.detail}
                                </span>
                              )}
                              {cue.durationSec ? (
                                <span className="tp-cue-dur">{cue.durationSec}s</span>
                              ) : null}
                            </span>
                          );
                        })}
                      </div>
                    );
                  }

                  if (block.kind === 'character') {
                    return (
                      <div
                        key={block.id}
                        ref={bindRef}
                        className="tp-block tp-block-character"
                        data-line={block.line}
                      >
                        {block.plainText}
                      </div>
                    );
                  }

                  if (block.kind === 'parenthetical' || block.kind === 'action') {
                    if (cueMode === 'hidden') return null;
                    return (
                      <div
                        key={block.id}
                        ref={bindRef}
                        className={`tp-block tp-block-${block.kind} tp-cues-${cueMode}`}
                        data-line={block.line}
                      >
                        {block.html ? (
                          <span dangerouslySetInnerHTML={{ __html: block.html }} />
                        ) : (
                          block.plainText
                        )}
                      </div>
                    );
                  }

                  return (
                    <div
                      key={block.id}
                      ref={bindRef}
                      className="tp-block tp-block-spoken"
                      data-line={block.line}
                      onDoubleClick={() => onLiveEditJump?.(block.line)}
                    >
                      <p
                        className="tp-spoken-text"
                        dangerouslySetInnerHTML={{ __html: block.html || '' }}
                      />
                      {onLiveEditJump && (
                        <button
                          type="button"
                          className="tp-edit-line-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onLiveEditJump(block.line);
                          }}
                          title={`Jump to line ${block.line} in editor`}
                          aria-label={`Edit line ${block.line}`}
                        >
                          <Pencil size={12} />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* 3-2-1 Countdown Overlay */}
        {countdownNum !== null && (
          <div className="tp-countdown-overlay" aria-live="assertive">
            <div className="tp-countdown-num">{countdownNum}</div>
            <div className="tp-countdown-hint">Eyes on camera · Space to cancel</div>
          </div>
        )}

        {/* 1.5s Retake Grace Pause Pill */}
        {graceBanner && (
          <div className="tp-grace-toast" role="status" aria-live="polite">
            Rewound 5 lines · Resuming in 1.5s…
          </div>
        )}
      </div>

      {/* Quiet Footer Progress & Keycap Legend */}
      <footer className="tp-footer">
        <div className="tp-progress-track" aria-hidden="true">
          <div className="tp-progress-fill" style={{ width: `${scrollProgressPct}%` }} />
        </div>
        <div className="tp-footer-meta">
          <span className="tp-shortcut-hints">
            <kbd>Space</kbd> Play/Pause · <kbd>←</kbd>/<kbd>R</kbd> Rewind · <kbd>↑</kbd>/
            <kbd>↓</kbd> WPM · <kbd>[</kbd>/<kbd>]</kbd> Size · <kbd>M</kbd> Mirror ·{' '}
            <kbd>Esc</kbd> Exit
          </span>
          <span className="tp-progress-pct">{scrollProgressPct}%</span>
        </div>
      </footer>
    </div>
  );
}

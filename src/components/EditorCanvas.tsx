import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Compartment, EditorState, Prec, Transaction, type Extension } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  keymap,
  placeholder as cmPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Archive,
  Bold,
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code,
  Code2,
  Columns2,
  FilePlus2,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Maximize2,
  MessageSquareText,
  MessageSquareWarning,
  Minimize2,
  Minus,
  Plus,
  Quote,
  RemoveFormatting,
  Scissors,
  Sparkles,
  Strikethrough,
  Table2,
  Trash2,
  Type,
  Underline,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AppPreferences,
  AuthorshipSpan,
  DiffHunk,
  DiffProposal,
  DocKind,
  EditorialActionId,
  MarginComment,
  StyleIssue,
  WorkspaceDocument,
} from '../types';
import { FrontmatterBar } from './FrontmatterBar';
import {
  expandTemplate,
  formatLongDate,
  getAdjacentDailyInfo,
  parseDailyNoteDate,
  parseFrontmatter,
  type NoteTemplate,
} from '../services/pkmEngine';
import {
  applyDiffHunks,
  computeDiffHunks,
  computeWordDiff,
  fnv1aHash,
} from '../services/diffEngine';
import {
  applyFormatAction,
  computeMinimalDiff,
  convertHtmlToMarkdown,
  convertTsvToPipeTable,
  cycleFountainLineElement,
  findNextOrderedNumberInSection,
  handleAutoClosePair,
  handleSmartBackspace,
  handleSmartEnter,
  handleSmartListTab,
  handleSmartPaste,
  handleSmartShiftEnter,
  handleSmartTypography,
  handleSmartWrapKey,
  moveLinesDown,
  moveLinesUp,
  renumberOrderedListsWithSelection,
  stripBlockFormat,
  toggleTaskCheckbox,
  type FormatActionId,
  type FormatEditResult,
} from '../services/formatEngine';
import {
  detectActiveFormats,
  parseInlineMarkdown,
  type ActiveFormats,
  type RichInlineNode,
} from '../services/inlineMarkdown';
import {
  cadenceConfigField,
  clearTextAnim,
  documentStructureField,
  livePreviewPlugin,
  setCadenceConfig,
  textAnimField,
  triggerTextAnim,
  type TextAnimKind,
} from '../services/livePreviewPlugin';
import {
  cadenceFoldingExtension,
  cadenceSearchExtension,
  smartTypeExtension,
} from '../services/cmExtensions';
import { countWords, splitSentences, stripMarkupForWordCount } from '../services/styleEngine';
import {
  applyPipeTableAction,
  findPipeTableAtLine,
  type PipeTableBlock,
  type TableActionKind,
} from '../services/tableOps';
import {
  applySpellReplacement,
  createSpellcheckExtension,
  dismissActiveSpellPill,
  ignoreAndClearSpellWord,
  learnAndClearSpellWord,
  setSpellEnabledEffect,
  type ActiveSpellPopover,
} from '../services/spellcheckPlugin';

const MAX_INTERNAL_CLIPBOARD_ENTRIES = 24;
const recentInternalClipboard = new Set<string>();

function normalizeClipboardText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function recordInternalClipboard(text: string): void {
  const normalized = normalizeClipboardText(text);
  if (!normalized) return;
  const variants = [normalized];
  const trimmed = normalized.trim();
  if (trimmed && trimmed !== normalized) {
    variants.push(trimmed);
  }
  for (const variant of variants) {
    recentInternalClipboard.delete(variant);
    recentInternalClipboard.add(variant);
    while (recentInternalClipboard.size > MAX_INTERNAL_CLIPBOARD_ENTRIES) {
      const oldest = recentInternalClipboard.values().next().value;
      if (oldest === undefined) break;
      recentInternalClipboard.delete(oldest);
    }
  }
}

function isInternalClipboardText(text: string): boolean {
  const normalized = normalizeClipboardText(text);
  if (!normalized) return false;
  if (recentInternalClipboard.has(normalized)) return true;
  const trimmed = normalized.trim();
  return Boolean(trimmed && recentInternalClipboard.has(trimmed));
}

function getSelectedEditorText(view: EditorView): string {
  const nonEmpty = view.state.selection.ranges.filter((r) => !r.empty);
  if (nonEmpty.length > 0) {
    return nonEmpty.map((r) => view.state.sliceDoc(r.from, r.to)).join('\n');
  }
  return view.state.doc.lineAt(view.state.selection.main.head).text;
}

interface SelectionRange {
  start: number;
  end: number;
  text: string;
}

interface FloatingPillPos {
  top: number;
  left: number;
  below: boolean;
  compact: boolean;
}

interface CachedDocState {
  state: EditorState;
  scrollTop: number;
}

type StatusMetricMode = 'words' | 'time' | 'chars' | 'sentences';

const MAX_CACHED_DOCS = 40;

const DEFAULT_ACTIVE_FORMATS: ActiveFormats = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  highlight: false,
  code: false,
  headingLevel: 0,
  quote: false,
  callout: false,
  bulletList: false,
  numberedList: false,
  checklist: false,
  align: 'left',
};

function actionToAnimSpec(
  action?: FormatActionId
): { kind: TextAnimKind; lineMode?: boolean } | null {
  if (!action) return null;
  if (action === 'bold') return { kind: 'bold' };
  if (action === 'italic') return { kind: 'italic' };
  if (action === 'underline') return { kind: 'underline' };
  if (action === 'strike') return { kind: 'strike' };
  if (action === 'code') return { kind: 'code' };
  if (action === 'link') return { kind: 'link' };
  if (action === 'quote') return { kind: 'quote', lineMode: true };
  if (action === 'h1' || action === 'h2' || action === 'h3') {
    return { kind: 'heading', lineMode: true };
  }
  return null;
}

function formatDurationShort(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export interface EditorCanvasProps {
  docPath: string;
  content: string;
  docKind: DocKind;
  prefs: AppPreferences;
  showFormatBar: boolean;
  styleIssues: StyleIssue[];
  authorshipSpans: AuthorshipSpan[];
  pendingDiff: DiffProposal | null;
  aiBusy: boolean;
  jumpToLineRequest: { line: number; seq: number } | null;
  onChange: (next: string) => void;
  onSelectionChange: (sel: SelectionRange) => void;
  onTypingActivity: () => void;
  onTriggerEditorial: (action: EditorialActionId) => void;
  onAcceptDiff: () => void;
  onRejectDiff: () => void;
  onCloseFormatBar: () => void;
  // Upgraded optional props (100% backwards-compatible with existing App.tsx)
  changedLines?: Set<number>;
  highlightCharacter?: string | null;
  marginComments?: MarginComment[];
  onOpenWikiLink?: (target: string) => void;
  onExternalPaste?: (span: {
    startLine: number;
    endLine: number;
    lineHash: string;
    snippet: string;
  }) => void;
  onMoveToShelf?: (text: string, from: number, to: number) => void;
  onAcceptHunks?: (hunks: DiffHunk[]) => void;
  onDiscardDiff?: () => void;
  onScrollLine?: (line: number) => void;
  scrollToLine?: { line: number; nonce: number } | null;
  writingGoalWords?: number;
  sessionDeltaWords?: number;
  isSecondaryPane?: boolean;
  onFocusPane?: () => void;
  onDropAsset?: (file: File) => void;
  onToggleRawSyntax?: () => void;
  onOpenCraft?: () => void;
  onInlineAiPrompt?: (prompt: string) => void;
  documents?: WorkspaceDocument[];
  templates?: NoteTemplate[];
  onOpenSplitDoc?: (path: string) => void;
  onSelectTag?: (tag: string) => void;
  onOpenDailyDate?: (isoDate: string) => void;
  priorDailyOpenTaskCount?: number;
  onCarryOverDailyTasks?: () => void;
}

function getPlaceholderText(docKind: DocKind): string {
  if (docKind === 'fountain') {
    return 'FADE IN:\n\nINT. ROOM - NIGHT\n\nStart writing your scene…';
  }
  if (docKind === 'av') {
    return '# Script Title\n\n## 01 — Hook\n\n[VISUAL: Describe the opening shot]\n\nWrite what you will say out loud…';
  }
  return 'Start writing…';
}

export function EditorCanvas({
  docPath,
  content,
  docKind,
  prefs,
  showFormatBar,
  styleIssues,
  authorshipSpans,
  pendingDiff,
  aiBusy,
  jumpToLineRequest,
  onChange,
  onSelectionChange,
  onTypingActivity,
  onTriggerEditorial,
  onAcceptDiff,
  onRejectDiff,
  onCloseFormatBar,
  changedLines,
  highlightCharacter,
  marginComments,
  onOpenWikiLink,
  onExternalPaste,
  onMoveToShelf,
  onAcceptHunks,
  onDiscardDiff,
  onScrollLine,
  scrollToLine,
  writingGoalWords,
  sessionDeltaWords,
  isSecondaryPane = false,
  onFocusPane,
  onDropAsset,
  onToggleRawSyntax,
  onOpenCraft,
  onInlineAiPrompt,
  documents,
  templates,
  onOpenSplitDoc,
  onSelectTag,
  onOpenDailyDate,
  priorDailyOpenTaskCount = 0,
  onCarryOverDailyTasks,
}: EditorCanvasProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const stateCacheRef = useRef<Map<string, CachedDocState>>(new Map());
  const placeholderCompartmentRef = useRef<Compartment>(new Compartment());
  const contentAttrsCompartmentRef = useRef<Compartment>(new Compartment());
  const activeDocPathRef = useRef<string>(docPath);
  const buildExtensionsRef = useRef<((kind: DocKind) => Extension[]) | null>(null);

  const animSeqRef = useRef(1);
  const toastTimerRef = useRef<number | null>(null);
  const caretSolidTimerRef = useRef<number | null>(null);
  const typewriterRafRef = useRef<number | null>(null);
  const typewriterTargetRef = useRef<number | null>(null);
  const scrollSyncRafRef = useRef<number | null>(null);
  const suppressScrollEmitRef = useRef(false);
  const lastEmittedContentRef = useRef<string | null>(null);
  const hadNonEmptySelRef = useRef(false);
  const pillVisibleRef = useRef(false);
  const prevCaretLineRef = useRef<number | null>(null);

  const [selection, setSelection] = useState<SelectionRange>({ start: 0, end: 0, text: '' });
  const [activeFormats, setActiveFormats] = useState<ActiveFormats>(DEFAULT_ACTIVE_FORMATS);
  const [pillPos, setPillPos] = useState<FloatingPillPos | null>(null);
  const [pillMenu, setPillMenu] = useState<'block' | 'align' | 'ai' | null>(null);
  const [spellPopover, setSpellPopover] = useState<ActiveSpellPopover | null>(null);
  const [whisperToast, setWhisperToast] = useState<{ id: number; label: string } | null>(null);
  const [isPaneFocused, setIsPaneFocused] = useState(!isSecondaryPane);
  const [isDragOver, setIsDragOver] = useState(false);
  const [statusMetric, setStatusMetric] = useState<StatusMetricMode>('words');
  const [activeTable, setActiveTable] = useState<PipeTableBlock | null>(null);
  const [inlineAiOpen, setInlineAiOpen] = useState(false);
  const [inlineAiPrompt, setInlineAiPrompt] = useState('');
  const [inlineAiLine, setInlineAiLine] = useState<number | null>(null);
  const [templatePickerLine, setTemplatePickerLine] = useState<number | null>(null);
  const [wikiHover, setWikiHover] = useState<{
    target: string;
    top: number;
    left: number;
    doc: WorkspaceDocument | null;
    excerpt: string;
    words: number;
  } | null>(null);
  const wikiHoverTimerRef = useRef<number | null>(null);
  const wikiLeaveTimerRef = useRef<number | null>(null);
  const documentsRef = useRef(documents);
  const templatesRef = useRef(templates);
  const onInlineAiPromptRef = useRef(onInlineAiPrompt);
  const onDropAssetRef = useRef(onDropAsset);
  useEffect(() => {
    documentsRef.current = documents;
    templatesRef.current = templates;
    onInlineAiPromptRef.current = onInlineAiPrompt;
    onDropAssetRef.current = onDropAsset;
  }, [documents, templates, onInlineAiPrompt, onDropAsset]);
  useEffect(() => {
    return () => {
      if (wikiHoverTimerRef.current !== null) window.clearTimeout(wikiHoverTimerRef.current);
      if (wikiLeaveTimerRef.current !== null) window.clearTimeout(wikiLeaveTimerRef.current);
    };
  }, []);
  const [localRawOverride, setLocalRawOverride] = useState<{
    prefKey: string;
    raw: boolean;
  } | null>(null);
  const [hunkOverrides, setHunkOverrides] = useState<{
    diffId: string;
    statuses: Record<string, 'pending' | 'accepted' | 'rejected'>;
  } | null>(null);
  const [diffExpanded, setDiffExpanded] = useState(false);

  const rawPrefKey = `${prefs.showMarkdownSyntax ? '1' : '0'}:${prefs.liveFountainLayout ? '1' : '0'}`;
  const activeRawOverride =
    localRawOverride && localRawOverride.prefKey === rawPrefKey ? localRawOverride.raw : null;

  const effectivePrefs = useMemo<AppPreferences>(() => {
    if (activeRawOverride === null) return prefs;
    if (docKind === 'fountain') {
      return {
        ...prefs,
        showMarkdownSyntax: activeRawOverride,
        liveFountainLayout: !activeRawOverride,
      };
    }
    return {
      ...prefs,
      showMarkdownSyntax: activeRawOverride,
    };
  }, [prefs, activeRawOverride, docKind]);

  // Refs synced in the FIRST effect so docPath swap and CodeMirror handlers always read fresh values
  const latestContentRef = useRef(content);
  const docKindRef = useRef(docKind);
  const prefsRef = useRef(effectivePrefs);
  const showFormatBarRef = useRef(showFormatBar);
  const styleIssuesRef = useRef(styleIssues);
  const authorshipSpansRef = useRef(authorshipSpans);
  const changedLinesRef = useRef(changedLines);
  const highlightCharacterRef = useRef(highlightCharacter);
  const marginCommentsRef = useRef(marginComments);
  const onChangeRef = useRef(onChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onTypingActivityRef = useRef(onTypingActivity);
  const onOpenWikiLinkRef = useRef(onOpenWikiLink);
  const onExternalPasteRef = useRef(onExternalPaste);
  const onScrollLineRef = useRef(onScrollLine);
  const onFocusPaneRef = useRef(onFocusPane);
  const onToggleRawSyntaxRef = useRef(onToggleRawSyntax);

  useEffect(() => {
    latestContentRef.current = content;
    docKindRef.current = docKind;
    prefsRef.current = effectivePrefs;
    showFormatBarRef.current = showFormatBar;
    styleIssuesRef.current = styleIssues;
    authorshipSpansRef.current = authorshipSpans;
    changedLinesRef.current = changedLines;
    highlightCharacterRef.current = highlightCharacter;
    marginCommentsRef.current = marginComments;
    onChangeRef.current = onChange;
    onSelectionChangeRef.current = onSelectionChange;
    onTypingActivityRef.current = onTypingActivity;
    onOpenWikiLinkRef.current = onOpenWikiLink;
    onExternalPasteRef.current = onExternalPaste;
    onScrollLineRef.current = onScrollLine;
    onFocusPaneRef.current = onFocusPane;
    onToggleRawSyntaxRef.current = onToggleRawSyntax;
  }, [
    content,
    docKind,
    effectivePrefs,
    showFormatBar,
    styleIssues,
    authorshipSpans,
    changedLines,
    highlightCharacter,
    marginComments,
    onChange,
    onSelectionChange,
    onTypingActivity,
    onOpenWikiLink,
    onExternalPaste,
    onScrollLine,
    onFocusPane,
    onToggleRawSyntax,
  ]);

  const handleDismissDiff = useCallback(() => {
    if (onDiscardDiff) {
      onDiscardDiff();
    } else {
      onRejectDiff();
    }
  }, [onDiscardDiff, onRejectDiff]);

  const cancelTypewriterSpring = useCallback(() => {
    if (typewriterRafRef.current !== null) {
      window.cancelAnimationFrame(typewriterRafRef.current);
      typewriterRafRef.current = null;
    }
    typewriterTargetRef.current = null;
  }, []);

  const animateScrollTo = useCallback((desiredTop: number) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const clamped = Math.max(0, Math.min(maxTop, desiredTop));
    if (Math.abs(scroller.scrollTop - clamped) < 0.75) {
      return;
    }
    typewriterTargetRef.current = clamped;
    if (typewriterRafRef.current !== null) return;

    let lastTs = performance.now();
    const step = (now: number) => {
      const el = scrollRef.current;
      const target = typewriterTargetRef.current;
      if (!el || target === null) {
        typewriterRafRef.current = null;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
      lastTs = now;
      const delta = target - el.scrollTop;
      if (Math.abs(delta) < 0.6) {
        el.scrollTop = target;
        typewriterTargetRef.current = null;
        typewriterRafRef.current = null;
        return;
      }
      el.scrollTop += delta * (1 - Math.exp(-dt * 16));
      typewriterRafRef.current = window.requestAnimationFrame(step);
    };
    typewriterRafRef.current = window.requestAnimationFrame(step);
  }, []);

  const pulseCaretSolid = useCallback((view: EditorView) => {
    view.dom.classList.add('cm-typing-active');
    if (caretSolidTimerRef.current) window.clearTimeout(caretSolidTimerRef.current);
    caretSolidTimerRef.current = window.setTimeout(() => {
      view.dom.classList.remove('cm-typing-active');
      caretSolidTimerRef.current = null;
    }, 520);
  }, []);

  const showWhisperToast = useCallback((label: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setWhisperToast({ id: Date.now(), label });
    toastTimerRef.current = window.setTimeout(() => setWhisperToast(null), 950);
  }, []);

  const flashTextAnim = useCallback(
    (view: EditorView, kind: TextAnimKind, from: number, to: number, lineMode = false) => {
      const id = animSeqRef.current++;
      view.dispatch({
        effects: triggerTextAnim.of({ id, kind, from, to, lineMode }),
      });
      const durationMs = kind === 'paste' || kind === 'quote' ? 400 : 340;
      window.setTimeout(() => {
        if (viewRef.current === view) {
          view.dispatch({ effects: clearTextAnim.of(id) });
        }
      }, durationMs);
    },
    []
  );

  const syncTypewriterScroll = useCallback(
    (view: EditorView) => {
      if (!prefsRef.current.typewriterScroll || !scrollRef.current) return;
      view.requestMeasure({
        read(v) {
          const scroller = scrollRef.current;
          if (!scroller) return null;
          const head = v.state.selection.main.head;
          const coords = v.coordsAtPos(head);
          if (!coords) return null;
          const scrollerRect = scroller.getBoundingClientRect();
          const relativeTop = coords.top - scrollerRect.top + scroller.scrollTop;
          const desired = Math.max(0, relativeTop - scroller.clientHeight * 0.38);
          // ±12px dead-zone prevents vertical jitter while editing on the same line
          if (Math.abs(desired - scroller.scrollTop) < 12) return null;
          return desired;
        },
        write(desiredTop) {
          if (desiredTop == null) return;
          animateScrollTo(desiredTop);
        },
      });
    },
    [animateScrollTo]
  );

  const updateFloatingPillPos = useCallback((view: EditorView) => {
    const main = view.state.selection.main;
    if (main.empty || view.state.doc.sliceString(main.from, main.to).trim().length === 0) {
      if (pillVisibleRef.current) {
        pillVisibleRef.current = false;
        setPillPos(null);
        setPillMenu(null);
      }
      return;
    }
    view.requestMeasure({
      read(v) {
        const scroller = scrollRef.current;
        if (!scroller) return null;
        const r = v.state.selection.main;
        if (r.empty) return null;
        const startCoords = v.coordsAtPos(r.from);
        const endCoords = v.coordsAtPos(r.to);
        if (!startCoords || !endCoords) return null;

        const scrollerRect = scroller.getBoundingClientRect();
        const compact = scrollerRect.width < 560;
        const measuredPillWidth = pillRef.current?.offsetWidth ?? (compact ? 260 : 420);
        const halfPill = Math.ceil(measuredPillWidth / 2) + 12;

        const topEdge = Math.min(startCoords.top, endCoords.top);
        const bottomEdge = Math.max(startCoords.bottom, endCoords.bottom);
        const sameLine = Math.abs(startCoords.top - endCoords.top) < 8;
        const centerX = sameLine
          ? (startCoords.left + endCoords.right) / 2
          : (scrollerRect.left + scrollerRect.right) / 2;
        const relX = centerX - scrollerRect.left;

        const clampedX =
          halfPill * 2 >= scrollerRect.width
            ? scrollerRect.width / 2
            : Math.max(halfPill, Math.min(scrollerRect.width - halfPill, relX));

        const spaceAbove = topEdge - scrollerRect.top;
        const below = spaceAbove < 52;
        const relTop = below
          ? bottomEdge - scrollerRect.top + scroller.scrollTop + 8
          : topEdge - scrollerRect.top + scroller.scrollTop - 42;
        return { top: Math.max(8, relTop), left: Math.round(clampedX), below, compact };
      },
      write(measured) {
        pillVisibleRef.current = measured !== null;
        setPillPos(measured);
      },
    });
  }, []);

  const dispatchFormatEdit = useCallback(
    (view: EditorView, result: FormatEditResult, action?: FormatActionId) => {
      const current = view.state.doc.toString();
      const animSpec = actionToAnimSpec(action);
      const animId = animSpec ? animSeqRef.current++ : null;
      const animEffects =
        animSpec && animId !== null
          ? [
              triggerTextAnim.of({
                id: animId,
                kind: animSpec.kind,
                from: Math.min(result.selStart, result.selEnd),
                to: Math.max(result.selStart, result.selEnd),
                lineMode: animSpec.lineMode,
              }),
            ]
          : undefined;

      if (result.value === current) {
        view.dispatch({
          selection: { anchor: result.selStart, head: result.selEnd },
          effects: animEffects,
          scrollIntoView: true,
        });
        view.focus();
      } else {
        const diff = computeMinimalDiff(current, result.value);
        view.dispatch({
          changes: { from: diff.start, to: diff.end, insert: diff.insert },
          selection: { anchor: result.selStart, head: result.selEnd },
          effects: animEffects,
          scrollIntoView: true,
          userEvent: 'input.format',
        });
        view.focus();
        syncTypewriterScroll(view);
      }

      if (animSpec && animId !== null) {
        const durationMs = animSpec.kind === 'quote' ? 500 : 390;
        window.setTimeout(() => {
          if (viewRef.current === view) {
            view.dispatch({ effects: clearTextAnim.of(animId) });
          }
        }, durationMs);
      }
    },
    [syncTypewriterScroll]
  );

  const runFormat = useCallback(
    (action: FormatActionId) => {
      const view = viewRef.current;
      if (!view) return;
      const value = view.state.doc.toString();
      const main = view.state.selection.main;
      const res = applyFormatAction(action, value, main.from, main.to, docKindRef.current);
      dispatchFormatEdit(view, res, action);
    },
    [dispatchFormatEdit]
  );

  const handleToggleRawMode = useCallback(() => {
    if (onToggleRawSyntaxRef.current) {
      onToggleRawSyntaxRef.current();
      return;
    }
    setLocalRawOverride((prev) => {
      const prevVal = prev && prev.prefKey === rawPrefKey ? prev.raw : null;
      const currentlyRaw =
        prevVal !== null
          ? prevVal
          : docKindRef.current === 'fountain'
            ? !prefsRef.current.liveFountainLayout
            : prefsRef.current.showMarkdownSyntax;
      const nextRaw = !currentlyRaw;
      if (docKindRef.current === 'fountain') {
        showWhisperToast(nextRaw ? 'Plain Fountain' : 'Screenplay layout');
      } else {
        showWhisperToast(nextRaw ? 'Raw Markdown' : 'Live preview');
      }
      return { prefKey: rawPrefKey, raw: nextRaw };
    });
  }, [rawPrefKey, showWhisperToast]);

  const handleToggleRawModeRef = useRef(handleToggleRawMode);
  useEffect(() => {
    handleToggleRawModeRef.current = handleToggleRawMode;
  }, [handleToggleRawMode]);

  const currentConfigSnapshot = useCallback(
    () => ({
      docKind: docKindRef.current,
      prefs: prefsRef.current,
      styleIssues: styleIssuesRef.current,
      authorshipSpans: authorshipSpansRef.current,
      changedLines: changedLinesRef.current,
      highlightCharacter: highlightCharacterRef.current,
      marginComments: marginCommentsRef.current,
      onOpenWikiLink: onOpenWikiLinkRef.current,
    }),
    []
  );

  // Mount a single persistent CodeMirror 6 EditorView; swap cached EditorStates per docPath
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const formatKeymap = Prec.high(
      keymap.of([
        {
          key: 'Mod-/',
          run: () => {
            handleToggleRawModeRef.current();
            return true;
          },
        },
        {
          key: 'Alt-ArrowUp',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const moved = moveLinesUp(view.state.doc.toString(), from, to);
            if (!moved) return false;
            dispatchFormatEdit(view, moved);
            return true;
          },
        },
        {
          key: 'Alt-ArrowDown',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const moved = moveLinesDown(view.state.doc.toString(), from, to);
            if (!moved) return false;
            dispatchFormatEdit(view, moved);
            return true;
          },
        },
        {
          key: 'Mod-b',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('bold', view.state.doc.toString(), from, to, docKindRef.current),
              'bold'
            );
            return true;
          },
        },
        {
          key: 'Mod-i',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('italic', view.state.doc.toString(), from, to, docKindRef.current),
              'italic'
            );
            return true;
          },
        },
        {
          key: 'Mod-u',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction(
                'underline',
                view.state.doc.toString(),
                from,
                to,
                docKindRef.current
              ),
              'underline'
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-k',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('link', view.state.doc.toString(), from, to, docKindRef.current),
              'link'
            );
            return true;
          },
        },
        {
          key: 'Mod-k',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            if (from === to) return false; // Let App.tsx open Quick Switcher when nothing is selected
            dispatchFormatEdit(
              view,
              applyFormatAction('link', view.state.doc.toString(), from, to, docKindRef.current),
              'link'
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-x',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('strike', view.state.doc.toString(), from, to, docKindRef.current),
              'strike'
            );
            return true;
          },
        },
        {
          key: 'Mod-Alt-u',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('strike', view.state.doc.toString(), from, to, docKindRef.current),
              'strike'
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-e',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('code', view.state.doc.toString(), from, to, docKindRef.current),
              'code'
            );
            return true;
          },
        },
        {
          key: 'Mod-1',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const act: FormatActionId = docKindRef.current === 'fountain' ? 'ft-scene' : 'h1';
            dispatchFormatEdit(
              view,
              applyFormatAction(act, view.state.doc.toString(), from, to, docKindRef.current),
              act
            );
            return true;
          },
        },
        {
          key: 'Mod-2',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const act: FormatActionId = docKindRef.current === 'fountain' ? 'ft-character' : 'h2';
            dispatchFormatEdit(
              view,
              applyFormatAction(act, view.state.doc.toString(), from, to, docKindRef.current),
              act
            );
            return true;
          },
        },
        {
          key: 'Mod-3',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const act: FormatActionId =
              docKindRef.current === 'fountain' ? 'ft-parenthetical' : 'h3';
            dispatchFormatEdit(
              view,
              applyFormatAction(act, view.state.doc.toString(), from, to, docKindRef.current),
              act
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-8',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction(
                'bullet-list',
                view.state.doc.toString(),
                from,
                to,
                docKindRef.current
              ),
              'bullet-list'
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-7',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction(
                'numbered-list',
                view.state.doc.toString(),
                from,
                to,
                docKindRef.current
              ),
              'numbered-list'
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-.',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('quote', view.state.doc.toString(), from, to, docKindRef.current),
              'quote'
            );
            return true;
          },
        },
        {
          key: 'Mod-l',
          run: (view) => {
            if (docKindRef.current === 'fountain') return false;
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(view, toggleTaskCheckbox(view.state.doc.toString(), from, to));
            return true;
          },
        },
        {
          key: 'Mod-0',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(view, stripBlockFormat(view.state.doc.toString(), from, to));
            return true;
          },
        },
        {
          key: 'Backspace',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            if (from !== to) return false;
            const smart = handleSmartBackspace(
              view.state.doc.toString(),
              from,
              to,
              Boolean(prefsRef.current.smartTypography)
            );
            if (!smart) return false;
            dispatchFormatEdit(view, smart);
            return true;
          },
        },
        {
          key: 'Enter',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            if (docKindRef.current === 'markdown' && from === to) {
              const curLine = view.state.doc.lineAt(from);
              if (curLine.text.includes('|')) {
                const tbl = findPipeTableAtLine(
                  view.state.doc.toString(),
                  curLine.number,
                  from - curLine.from
                );
                if (tbl) {
                  const res = applyPipeTableAction(tbl, 'enter-next-row');
                  if (res) {
                    const startPos = view.state.doc.line(res.startLine).from;
                    const endPos = view.state.doc.line(res.endLine).to;
                    view.dispatch({
                      changes: { from: startPos, to: endPos, insert: res.replacementText },
                      userEvent: 'input',
                    });
                    const targetLine = view.state.doc.line(
                      Math.min(res.selectLine, view.state.doc.lines)
                    );
                    view.dispatch({
                      selection: {
                        anchor: targetLine.from + res.selectFromCol,
                        head: targetLine.from + res.selectToCol,
                      },
                      scrollIntoView: true,
                    });
                    return true;
                  }
                }
              }
            }
            const smart = handleSmartEnter(view.state.doc.toString(), from, to);
            if (!smart) return false;
            dispatchFormatEdit(view, smart);
            return true;
          },
        },
        {
          key: 'Shift-Enter',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            if (docKindRef.current === 'markdown' && from === to) {
              const curLine = view.state.doc.lineAt(from);
              if (curLine.text.includes('|')) {
                const tbl = findPipeTableAtLine(
                  view.state.doc.toString(),
                  curLine.number,
                  from - curLine.from
                );
                if (tbl) {
                  view.dispatch({
                    changes: { from, to, insert: '<br>' },
                    selection: { anchor: from + 4 },
                    scrollIntoView: true,
                    userEvent: 'input',
                  });
                  return true;
                }
              }
            }
            const softBreak = handleSmartShiftEnter(view.state.doc.toString(), from, to);
            if (softBreak) {
              dispatchFormatEdit(view, softBreak);
              return true;
            }
            view.dispatch({
              changes: { from, to, insert: '\n' },
              selection: { anchor: from + 1 },
              scrollIntoView: true,
              userEvent: 'input',
            });
            return true;
          },
        },
        {
          key: 'Tab',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            if (docKindRef.current === 'fountain' && from === to) {
              const cycled = cycleFountainLineElement(view.state.doc.toString(), from, to);
              if (cycled) {
                dispatchFormatEdit(view, cycled);
                return true;
              }
            }
            if (docKindRef.current === 'markdown') {
              const curLine = view.state.doc.lineAt(from);
              if (curLine.text.includes('|')) {
                const tbl = findPipeTableAtLine(
                  view.state.doc.toString(),
                  curLine.number,
                  from - curLine.from
                );
                if (tbl) {
                  const res = applyPipeTableAction(tbl, 'tab-next');
                  if (res) {
                    const startPos = view.state.doc.line(res.startLine).from;
                    const endPos = view.state.doc.line(res.endLine).to;
                    view.dispatch({
                      changes: { from: startPos, to: endPos, insert: res.replacementText },
                      userEvent: 'input',
                    });
                    const targetLine = view.state.doc.line(
                      Math.min(res.selectLine, view.state.doc.lines)
                    );
                    view.dispatch({
                      selection: {
                        anchor: targetLine.from + res.selectFromCol,
                        head: targetLine.from + res.selectToCol,
                      },
                      scrollIntoView: true,
                    });
                    return true;
                  }
                }
              }
            }
            const smart = handleSmartListTab(view.state.doc.toString(), from, to, false);
            if (smart) {
              dispatchFormatEdit(view, smart);
              return true;
            }
            // Fallback: indent line(s) or insert 2 spaces; never let Tab jump focus out of the editor
            const startLine = view.state.doc.lineAt(from);
            const endLine = view.state.doc.lineAt(to > from && to === view.state.doc.lineAt(to).from ? to - 1 : to);
            const beforeCaretOnLine = startLine.text.slice(0, from - startLine.from);
            if (startLine.number !== endLine.number || /^\s*$/.test(beforeCaretOnLine)) {
              const changes: { from: number; insert: string }[] = [];
              for (let ln = startLine.number; ln <= endLine.number; ln++) {
                const l = view.state.doc.line(ln);
                changes.push({ from: l.from, insert: '  ' });
              }
              const lineCount = endLine.number - startLine.number + 1;
              view.dispatch({
                changes,
                selection: {
                  anchor: from + 2,
                  head: to + lineCount * 2,
                },
                scrollIntoView: true,
                userEvent: 'input.indent',
              });
            } else {
              view.dispatch({
                changes: { from, to, insert: '  ' },
                selection: { anchor: from + 2 },
                scrollIntoView: true,
                userEvent: 'input.indent',
              });
            }
            return true;
          },
        },
        {
          key: 'Shift-Tab',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            if (docKindRef.current === 'markdown') {
              const curLine = view.state.doc.lineAt(from);
              if (curLine.text.includes('|')) {
                const tbl = findPipeTableAtLine(
                  view.state.doc.toString(),
                  curLine.number,
                  from - curLine.from
                );
                if (tbl) {
                  const res = applyPipeTableAction(tbl, 'tab-prev');
                  if (res) {
                    const startPos = view.state.doc.line(res.startLine).from;
                    const endPos = view.state.doc.line(res.endLine).to;
                    view.dispatch({
                      changes: { from: startPos, to: endPos, insert: res.replacementText },
                      userEvent: 'input',
                    });
                    const targetLine = view.state.doc.line(
                      Math.min(res.selectLine, view.state.doc.lines)
                    );
                    view.dispatch({
                      selection: {
                        anchor: targetLine.from + res.selectFromCol,
                        head: targetLine.from + res.selectToCol,
                      },
                      scrollIntoView: true,
                    });
                    return true;
                  }
                }
              }
            }
            const smart = handleSmartListTab(view.state.doc.toString(), from, to, true);
            if (smart) {
              dispatchFormatEdit(view, smart);
              return true;
            }
            // Fallback: outdent up to 2 spaces or 1 tab on current/selected lines; never steal editor focus
            const startLine = view.state.doc.lineAt(from);
            const endLine = view.state.doc.lineAt(to > from && to === view.state.doc.lineAt(to).from ? to - 1 : to);
            const changes: { from: number; to: number; insert: string }[] = [];
            let firstRemoved = 0;
            let totalRemoved = 0;
            for (let ln = startLine.number; ln <= endLine.number; ln++) {
              const l = view.state.doc.line(ln);
              let removeLen = 0;
              if (l.text.startsWith('\t')) removeLen = 1;
              else if (l.text.startsWith('  ')) removeLen = 2;
              else if (l.text.startsWith(' ')) removeLen = 1;
              if (removeLen > 0) {
                changes.push({ from: l.from, to: l.from + removeLen, insert: '' });
                if (ln === startLine.number) firstRemoved = removeLen;
                totalRemoved += removeLen;
              }
            }
            if (changes.length > 0) {
              view.dispatch({
                changes,
                selection: {
                  anchor: Math.max(startLine.from, from - firstRemoved),
                  head: Math.max(startLine.from, to - totalRemoved),
                },
                scrollIntoView: true,
                userEvent: 'input.dedent',
              });
            }
            return true;
          },
        },
      ])
    );

    // Smart wrap (on selection), opt-in smart typography (-- / ...), and auto-close pairs
    const smartInputHandler = EditorView.inputHandler.of((view, from, to, text) => {
      if (text.length !== 1) return false;

      if (from !== to) {
        const wrapped = handleSmartWrapKey(text, view.state.doc.toString(), from, to);
        if (!wrapped) return false;
        dispatchFormatEdit(view, wrapped);
        return true;
      }

      // Collapsed caret: instant checkbox shorthand (`[] `, `[ ] `, `[x] `, `- [] ` -> `- [ ] ` / `- [x] `)
      if (text === ' ' && docKindRef.current === 'markdown') {
        const curLine = view.state.doc.lineAt(from);
        const beforeCaret = view.state.doc.sliceString(curLine.from, from);
        const bareBox = beforeCaret.match(/^(\s*)\[([ xX]?)\]$/);
        if (bareBox) {
          const indent = bareBox[1];
          const mark = bareBox[2].toLowerCase() === 'x' ? 'x' : ' ';
          const replacement = `${indent}- [${mark}] `;
          view.dispatch({
            changes: { from: curLine.from, to: from, insert: replacement },
            selection: { anchor: curLine.from + replacement.length },
            scrollIntoView: true,
            userEvent: 'input.type',
          });
          return true;
        }
        const emptyListBox = beforeCaret.match(/^(\s*[-*+]\s+)\[\]$/);
        if (emptyListBox) {
          const replacement = `${emptyListBox[1]}[ ] `;
          view.dispatch({
            changes: { from: curLine.from, to: from, insert: replacement },
            selection: { anchor: curLine.from + replacement.length },
            scrollIntoView: true,
            userEvent: 'input.type',
          });
          return true;
        }
        // Smart section-aware ordered list continuation: typing `1. ` after an existing `1.` item
        // in the same section (even across detail bullets & a blank line) continues with `2. `,
        // and inserting `2. ` mid-list renumbers following items automatically.
        const typedOrdered = beforeCaret.match(/^(\s*)(\d+)\.$/);
        if (typedOrdered) {
          const indent = typedOrdered[1];
          const typedNum = Number(typedOrdered[2]);
          const docStr = view.state.doc.toString();
          const fullLines = docStr.split('\n');
          let indentW = 0;
          for (const ch of indent) indentW += ch === '\t' ? 2 : 1;
          const expectedNum = findNextOrderedNumberInSection(
            fullLines,
            curLine.number - 1,
            indentW
          );
          if ((typedNum === 1 && expectedNum > 1) || (typedNum === expectedNum && expectedNum > 1)) {
            const replacement = `${indent}${expectedNum}. `;
            const rawNext = docStr.slice(0, curLine.from) + replacement + docStr.slice(from);
            const rawPos = curLine.from + replacement.length;
            const renumbered = renumberOrderedListsWithSelection(
              rawNext,
              curLine.number,
              rawPos,
              rawPos
            );
            dispatchFormatEdit(view, renumbered);
            return true;
          }
        }
      }

      // Collapsed caret: opt-in smart typography (`--` -> `—`, `...` -> `…`)
      if (prefsRef.current.smartTypography && (text === '-' || text === '.')) {
        const typo = handleSmartTypography(
          text,
          view.state.doc.toString(),
          from,
          to,
          docKindRef.current
        );
        if (typo) {
          dispatchFormatEdit(view, typo);
          return true;
        }
      }

      // Auto-close pairs (`(`, `[`, `"`, `` ` ``) + overtype skip
      if (text === '(' || text === ')' || text === '[' || text === ']' || text === '"' || text === '`') {
        const paired = handleAutoClosePair(text, view.state.doc.toString(), from, to);
        if (paired) {
          // Use input.type userEvent so SmartType/AV autocomplete still triggers on `[` or `(`
          const current = view.state.doc.toString();
          if (paired.value === current) {
            view.dispatch({
              selection: { anchor: paired.selStart, head: paired.selEnd },
              userEvent: 'input.type',
            });
          } else {
            const diff = computeMinimalDiff(current, paired.value);
            view.dispatch({
              changes: { from: diff.start, to: diff.end, insert: diff.insert },
              selection: { anchor: paired.selStart, head: paired.selEnd },
              scrollIntoView: true,
              userEvent: 'input.type',
            });
          }
          return true;
        }
      }

      return false;
    });

    // Clipboard (Universal Smart Paste: Images, URL wrap, TSV table, Rich HTML -> GFM) + Cmd+Click links
    const domInteractionHandlers = EditorView.domEventHandlers({
      paste(event, view) {
        const dt = event.clipboardData;
        if (!dt) return false;

        // 1. Pasted screenshot / image binary -> save locally & insert Markdown image
        if (onDropAssetRef.current && dt.items) {
          for (const item of Array.from(dt.items)) {
            if (item.kind === 'file' && item.type.startsWith('image/')) {
              const file = item.getAsFile();
              if (file) {
                event.preventDefault();
                onDropAssetRef.current(file);
                showWhisperToast('Image pasted');
                return true;
              }
            }
          }
        }

        const pasted = dt.getData('text/plain');
        const { from, to } = view.state.selection.main;
        const isInternalPaste = Boolean(pasted && isInternalClipboardText(pasted));

        // 2. Smart URL link wrap on selected text
        if (pasted && from !== to) {
          const smartLink = handleSmartPaste(pasted, view.state.doc.toString(), from, to);
          if (smartLink) {
            event.preventDefault();
            dispatchFormatEdit(view, smartLink, 'link');
            showWhisperToast('Linked');
            return true;
          }
        }

        // 3. Spreadsheet TSV -> GFM Pipe Table (Markdown docs, external pastes only)
        if (!isInternalPaste && docKindRef.current === 'markdown' && pasted) {
          const pipeTable = convertTsvToPipeTable(pasted);
          if (pipeTable) {
            event.preventDefault();
            view.dispatch({
              changes: { from, to, insert: pipeTable },
              selection: { anchor: from + pipeTable.length },
              scrollIntoView: true,
              userEvent: 'input.paste',
            });
            showWhisperToast('Pasted as Table');
            return true;
          }
        }

        // 4. Rich HTML -> clean GFM Markdown (Markdown docs, external pastes only)
        if (!isInternalPaste && docKindRef.current === 'markdown') {
          const html = dt.getData('text/html');
          if (html) {
            const converted = convertHtmlToMarkdown(html);
            if (converted && converted !== pasted?.trim()) {
              event.preventDefault();
              view.dispatch({
                changes: { from, to, insert: converted },
                selection: { anchor: from + converted.length },
                scrollIntoView: true,
                userEvent: 'input.paste',
              });
              showWhisperToast('Pasted as Markdown');
              return true;
            }
          }
        }

        // 5. Smart section-aware renumbering when pasting an ordered list block
        // (e.g. duplicating `1. The O.C.` + detail bullets below item 1 -> auto-becomes `2. The O.C.`)
        if (docKindRef.current === 'markdown' && pasted) {
          const normalized = pasted.replace(/\r\n?/g, '\n');
          const firstNonEmpty = normalized.split('\n').find((l) => l.trim().length > 0) ?? '';
          if (/^\s*(?:\*\*|__)?\d+\.\s+/.test(firstNonEmpty)) {
            const docStr = view.state.doc.toString();
            const rawNext = docStr.slice(0, from) + normalized + docStr.slice(to);
            const rawEnd = from + normalized.length;
            const pasteLineNum = docStr.slice(0, from).split('\n').length;
            const renumbered = renumberOrderedListsWithSelection(
              rawNext,
              pasteLineNum,
              rawEnd,
              rawEnd
            );
            if (renumbered.value !== rawNext) {
              event.preventDefault();
              const diff = computeMinimalDiff(docStr, renumbered.value);
              view.dispatch({
                changes: { from: diff.start, to: diff.end, insert: diff.insert },
                selection: { anchor: renumbered.selEnd },
                scrollIntoView: true,
                userEvent: 'input.paste',
              });
              return true;
            }
          }
        }

        return false;
      },
      copy(_event, view) {
        recordInternalClipboard(getSelectedEditorText(view));
        const main = view.state.selection.main;
        if (!main.empty) {
          flashTextAnim(view, 'copy', main.from, main.to);
          showWhisperToast('Copied');
        }
        return false;
      },
      cut(_event, view) {
        recordInternalClipboard(getSelectedEditorText(view));
        if (!view.state.selection.main.empty) {
          showWhisperToast('Cut');
        }
        return false;
      },
      mousedown(event) {
        if (!event.metaKey && !event.ctrlKey) return false;
        const target = event.target as HTMLElement | null;
        if (!target) return false;

        const wikiEl = target.closest<HTMLElement>('[data-wikilink]');
        if (wikiEl) {
          const wikiTarget = wikiEl.getAttribute('data-wikilink');
          if (wikiTarget) {
            event.preventDefault();
            if (onOpenWikiLinkRef.current) {
              onOpenWikiLinkRef.current(wikiTarget);
            } else {
              showWhisperToast(`[[${wikiTarget}]]`);
            }
            return true;
          }
        }

        const linkEl = target.closest<HTMLElement>('[data-href]');
        if (linkEl) {
          const href = linkEl.getAttribute('data-href')?.trim();
          if (href && /^(?:https?:\/\/|mailto:)/i.test(href)) {
            event.preventDefault();
            window.open(href, '_blank', 'noopener,noreferrer');
            return true;
          }
        }

        return false;
      },
      focus() {
        setIsPaneFocused(true);
        onFocusPaneRef.current?.();
        return false;
      },
      blur() {
        setIsPaneFocused(false);
        return false;
      },
    });

    const sameActiveFormats = (a: ActiveFormats, b: ActiveFormats) =>
      a.bold === b.bold &&
      a.italic === b.italic &&
      a.underline === b.underline &&
      a.strike === b.strike &&
      a.code === b.code &&
      a.headingLevel === b.headingLevel &&
      a.quote === b.quote;

    const updateListener = EditorView.updateListener.of((update) => {
      let cachedDocStr: string | null = null;
      const getDocStr = () => {
        if (cachedDocStr === null) cachedDocStr = update.state.doc.toString();
        return cachedDocStr;
      };

      if (update.docChanged) {
        const isRemote = update.transactions.some((tr) => tr.annotation(Transaction.remote));
        if (!isRemote) {
          pulseCaretSolid(update.view);
          const nextText = getDocStr();
          lastEmittedContentRef.current = nextText;
          onChangeRef.current(nextText);
          onTypingActivityRef.current();
          syncTypewriterScroll(update.view);

          // Subtle paper-ink reveal animation on paste + external paste authorship detection (>20 chars)
          const pasteTr = update.transactions.find((tr) => tr.isUserEvent('input.paste'));
          if (pasteTr) {
            let minFrom = Number.MAX_SAFE_INTEGER;
            let maxTo = -1;
            let insertedLen = 0;
            pasteTr.changes.iterChanges((_fromA, _toA, fromB, toB) => {
              if (toB > fromB) {
                minFrom = Math.min(minFrom, fromB);
                maxTo = Math.max(maxTo, toB);
                insertedLen += toB - fromB;
              }
            });
            if (maxTo > minFrom) {
              if (insertedLen > 20 && onExternalPasteRef.current) {
                const pastedSlice = update.state.doc.sliceString(minFrom, maxTo);
                if (!isInternalClipboardText(pastedSlice)) {
                  const startLine = update.state.doc.lineAt(minFrom).number;
                  const endLine = update.state.doc.lineAt(maxTo).number;
                  onExternalPasteRef.current({
                    startLine,
                    endLine,
                    lineHash: fnv1aHash(pastedSlice),
                    snippet: pastedSlice.trim().slice(0, 80),
                  });
                }
              }
              window.requestAnimationFrame(() => {
                if (viewRef.current === update.view) {
                  flashTextAnim(update.view, 'paste', minFrom, maxTo);
                }
              });
            }
          } else {
            // Subtle whisper ink-settle when typing a closing *, **, ~~, `, or </u> completes an inline span
            const typeTr = update.transactions.find((tr) => tr.isUserEvent('input.type'));
            if (typeTr && docKindRef.current !== 'fountain') {
              let insertedChar = '';
              let insertEnd = -1;
              typeTr.changes.iterChanges((_fromA, _toA, fromB, toB, inserted) => {
                if (toB - fromB === 1) {
                  insertedChar = inserted.toString();
                  insertEnd = toB;
                }
              });
              if (
                insertEnd > 0 &&
                (insertedChar === '*' ||
                  insertedChar === '~' ||
                  insertedChar === '`' ||
                  insertedChar === '>')
              ) {
                const line = update.state.doc.lineAt(insertEnd);
                const relEnd = insertEnd - line.from;
                const findClosedNode = (nodes: RichInlineNode[]): RichInlineNode | null => {
                  for (const n of nodes) {
                    if (n.to === relEnd && n.to - n.closeLen > n.from + n.openLen) {
                      return n;
                    }
                    if (n.children) {
                      const nested = findClosedNode(n.children);
                      if (nested) return nested;
                    }
                  }
                  return null;
                };
                const closed = findClosedNode(parseInlineMarkdown(line.text));
                if (
                  closed &&
                  closed.kind !== 'image' &&
                  closed.kind !== 'wikilink' &&
                  closed.kind !== 'footnote' &&
                  closed.kind !== 'highlight'
                ) {
                  const animKind: TextAnimKind =
                    closed.kind === 'bold-italic' ? 'bold' : closed.kind;
                  const animFrom = line.from + closed.from + closed.openLen;
                  const animTo = line.from + closed.to - closed.closeLen;
                  window.requestAnimationFrame(() => {
                    if (viewRef.current === update.view) {
                      flashTextAnim(update.view, animKind, animFrom, animTo);
                    }
                  });
                }
              }
            }
          }
        }
      } else if (update.selectionSet) {
        pulseCaretSolid(update.view);
        const isPointer = update.transactions.some((tr) => tr.isUserEvent('select.pointer'));
        if (!isPointer) {
          syncTypewriterScroll(update.view);
        }
      }

      if (update.selectionSet || update.docChanged || update.geometryChanged) {
        const main = update.state.selection.main;
        const curLineNo = update.state.doc.lineAt(main.head).number;
        const prevLineNo = prevCaretLineRef.current;
        prevCaretLineRef.current = curLineNo;
        if (prevLineNo !== null) {
          const smallMove = Math.abs(curLineNo - prevLineNo) <= 2;
          update.view.dom.classList.toggle('cm-caret-glide', smallMove);
        }
        const isNonEmpty = main.to > main.from;

        if (isNonEmpty || hadNonEmptySelRef.current) {
          hadNonEmptySelRef.current = isNonEmpty;
          const text = isNonEmpty ? update.state.doc.sliceString(main.from, main.to) : '';
          const nextSel: SelectionRange = { start: main.from, end: main.to, text };
          setSelection(nextSel);
          onSelectionChangeRef.current(nextSel);
        }

        if (isNonEmpty || showFormatBarRef.current) {
          const nextFormats = detectActiveFormats(getDocStr(), main.from, main.to);
          setActiveFormats((prev) => (sameActiveFormats(prev, nextFormats) ? prev : nextFormats));
        }

        if (isNonEmpty || pillVisibleRef.current) {
          updateFloatingPillPos(update.view);
        }

        // Detect Markdown pipe table at caret for the visual Table Bar
        if (docKindRef.current === 'markdown') {
          const curLine = update.state.doc.lineAt(main.head);
          if (curLine.text.includes('|')) {
            const tbl = findPipeTableAtLine(
              getDocStr(),
              curLine.number,
              main.head - curLine.from
            );
            setActiveTable(tbl);
          } else {
            setActiveTable((prev) => (prev ? null : prev));
          }
        } else {
          setActiveTable((prev) => (prev ? null : prev));
        }

        // Optional inline canvas AI trigger (`/ai` or `+++`) and `/template` slash trigger
        if (update.docChanged && !isSecondaryPane) {
          const typed = update.transactions.some((tr) => tr.isUserEvent('input.type'));
          if (typed) {
            const curLine = update.state.doc.lineAt(main.head);
            const trimmedLine = curLine.text.trim();
            if (
              prefsRef.current.inlineAiTrigger !== false &&
              onInlineAiPromptRef.current &&
              (trimmedLine === '/ai' || trimmedLine === '+++')
            ) {
              setInlineAiLine(curLine.number);
              setInlineAiPrompt('');
              setInlineAiOpen(true);
            } else if (
              (trimmedLine === '/template' || trimmedLine === '/tpl') &&
              templatesRef.current &&
              templatesRef.current.length > 0
            ) {
              setTemplatePickerLine(curLine.number);
            }
          }
        }
      }
    });

    const buildEditorContentAttrs = (
      useNativeOverlay: boolean,
      enabled: boolean
    ): Record<string, string> => ({
      id: isSecondaryPane ? 'cadence-editor-secondary' : 'cadence-editor',
      spellcheck: !enabled || useNativeOverlay ? 'false' : 'true',
      autocorrect: !enabled || useNativeOverlay ? 'off' : 'on',
      autocapitalize: enabled ? 'sentences' : 'off',
      writingsuggestions: !enabled || useNativeOverlay ? 'false' : 'true',
      'aria-label': isSecondaryPane ? 'Secondary Writing Canvas Editor' : 'Writing Canvas Editor',
    });

    const spellcheckExtension = createSpellcheckExtension({
      getEnabled: () => prefsRef.current.autocorrectSuggestions !== false,
      getDocKind: () => docKindRef.current,
      contentAttrsCompartment: contentAttrsCompartmentRef.current,
      buildContentAttrs: buildEditorContentAttrs,
      onPopoverChange: setSpellPopover,
    });

    const buildExtensions = (kind: DocKind): Extension[] => [
      history(),
      drawSelection({ cursorBlinkRate: 0 }),
      cadenceConfigField,
      documentStructureField,
      textAnimField,
      cadenceSearchExtension,
      cadenceFoldingExtension,
      smartTypeExtension,
      spellcheckExtension,
      formatKeymap,
      keymap.of([...historyKeymap, ...defaultKeymap]),
      smartInputHandler,
      domInteractionHandlers,
      EditorView.lineWrapping,
      EditorView.scrollMargins.of(() => ({ top: 72, bottom: 96 })),
      contentAttrsCompartmentRef.current.of(
        EditorView.contentAttributes.of(
          buildEditorContentAttrs(false, prefsRef.current.autocorrectSuggestions !== false)
        )
      ),
      placeholderCompartmentRef.current.of(cmPlaceholder(getPlaceholderText(kind))),
      livePreviewPlugin,
      updateListener,
    ];

    buildExtensionsRef.current = buildExtensions;

    const initialState = EditorState.create({
      doc: latestContentRef.current,
      extensions: buildExtensions(docKindRef.current),
    });

    const view = new EditorView({ state: initialState, parent: host });
    viewRef.current = view;
    activeDocPathRef.current = docPath;
    lastEmittedContentRef.current = latestContentRef.current;

    view.dispatch({
      effects: setCadenceConfig.of(currentConfigSnapshot()),
    });

    return () => {
      cancelTypewriterSpring();
      if (scrollSyncRafRef.current !== null) {
        window.cancelAnimationFrame(scrollSyncRafRef.current);
        scrollSyncRafRef.current = null;
      }
      if (caretSolidTimerRef.current) {
        window.clearTimeout(caretSolidTimerRef.current);
        caretSolidTimerRef.current = null;
      }
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      view.destroy();
      viewRef.current = null;
    };
    // Intentionally mounted once per EditorCanvas instance; docPath swaps EditorState in-place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    cancelTypewriterSpring,
    currentConfigSnapshot,
    dispatchFormatEdit,
    flashTextAnim,
    isSecondaryPane,
    pulseCaretSolid,
    showWhisperToast,
    syncTypewriterScroll,
    updateFloatingPillPos,
  ]);

  // Swap cached EditorState & scrollTop on docPath change — preserves Cmd+Z history & cursor!
  useEffect(() => {
    const view = viewRef.current;
    const buildExtensions = buildExtensionsRef.current;
    if (!view || !buildExtensions) return;

    const prevPath = activeDocPathRef.current;
    if (prevPath === docPath) return;

    cancelTypewriterSpring();

    // 1. Save outgoing document's EditorState + exact scrollTop
    const cache = stateCacheRef.current;
    cache.delete(prevPath);
    cache.set(prevPath, {
      state: view.state,
      scrollTop: scrollRef.current?.scrollTop ?? 0,
    });
    if (cache.size > MAX_CACHED_DOCS) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }

    // 2. Restore cached state or initialize a fresh EditorState
    const incomingContent = latestContentRef.current;
    const cached = cache.get(docPath);
    let targetScrollTop = 0;

    if (cached) {
      // Touch for LRU recency
      cache.delete(docPath);
      cache.set(docPath, cached);
      view.setState(cached.state);
      targetScrollTop = cached.scrollTop;

      // Only patch if file changed externally while switched away; leave history untouched if equal
      const cachedDocStr = view.state.doc.toString();
      if (cachedDocStr !== incomingContent) {
        const diff = computeMinimalDiff(cachedDocStr, incomingContent);
        view.dispatch({
          changes: { from: diff.start, to: diff.end, insert: diff.insert },
          annotations: Transaction.remote.of(true),
        });
      }
    } else {
      const nextState = EditorState.create({
        doc: incomingContent,
        extensions: buildExtensions(docKindRef.current),
      });
      view.setState(nextState);
      targetScrollTop = 0;
    }

    activeDocPathRef.current = docPath;
    lastEmittedContentRef.current = incomingContent;
    hadNonEmptySelRef.current = false;
    pillVisibleRef.current = false;
    setPillPos(null);
    setSelection({ start: 0, end: 0, text: '' });

    view.dispatch({
      effects: [
        setCadenceConfig.of(currentConfigSnapshot()),
        placeholderCompartmentRef.current.reconfigure(
          cmPlaceholder(getPlaceholderText(docKindRef.current))
        ),
      ],
    });

    // Restore exact scrollTop cleanly
    if (scrollRef.current) {
      suppressScrollEmitRef.current = true;
      scrollRef.current.scrollTop = targetScrollTop;
      window.requestAnimationFrame(() => {
        if (scrollRef.current && activeDocPathRef.current === docPath) {
          scrollRef.current.scrollTop = targetScrollTop;
        }
        suppressScrollEmitRef.current = false;
      });
    }
  }, [docPath, cancelTypewriterSpring, currentConfigSnapshot]);

  // Keep BIU strip active states fresh the moment the format bar opens
  useEffect(() => {
    if (!showFormatBar || !viewRef.current) return;
    const view = viewRef.current;
    const main = view.state.selection.main;
    const nextFormats = detectActiveFormats(view.state.doc.toString(), main.from, main.to);
    setActiveFormats((prev) =>
      prev.bold === nextFormats.bold &&
      prev.italic === nextFormats.italic &&
      prev.underline === nextFormats.underline &&
      prev.strike === nextFormats.strike &&
      prev.code === nextFormats.code &&
      prev.headingLevel === nextFormats.headingLevel &&
      prev.quote === nextFormats.quote
        ? prev
        : nextFormats
    );
  }, [showFormatBar]);

  // Sync external content changes (AI diff acceptance, snapshot restore, remote/disk sync)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (content === lastEmittedContentRef.current) return;
    const current = view.state.doc.toString();
    if (current === content) {
      lastEmittedContentRef.current = content;
      return;
    }
    const diff = computeMinimalDiff(current, content);
    lastEmittedContentRef.current = content;
    view.dispatch({
      changes: { from: diff.start, to: diff.end, insert: diff.insert },
      annotations: Transaction.remote.of(true),
    });
  }, [content]);

  // Sync dynamic Live Preview, Revision Stars, Spotlight, Comments, and Placeholder
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        setCadenceConfig.of({
          docKind,
          prefs: effectivePrefs,
          styleIssues,
          authorshipSpans,
          changedLines,
          highlightCharacter,
          marginComments,
          onOpenWikiLink,
        }),
        placeholderCompartmentRef.current.reconfigure(
          cmPlaceholder(getPlaceholderText(docKind))
        ),
        setSpellEnabledEffect.of(effectivePrefs.autocorrectSuggestions !== false),
      ],
    });
  }, [
    docKind,
    effectivePrefs,
    styleIssues,
    authorshipSpans,
    changedLines,
    highlightCharacter,
    marginComments,
    onOpenWikiLink,
  ]);

  // Re-clamp floating selection pill once rendered so real pill width prevents horizontal overflow
  useEffect(() => {
    if (!pillPos || !viewRef.current || !pillRef.current || !scrollRef.current) return;
    const scrollerWidth = scrollRef.current.clientWidth;
    const pillWidth = pillRef.current.offsetWidth;
    if (pillWidth <= 0 || scrollerWidth <= 0) return;
    const halfPill = Math.ceil(pillWidth / 2) + 12;
    const clampedLeft =
      halfPill * 2 >= scrollerWidth
        ? Math.round(scrollerWidth / 2)
        : Math.round(Math.max(halfPill, Math.min(scrollerWidth - halfPill, pillPos.left)));
    if (Math.abs(clampedLeft - pillPos.left) > 2) {
      setPillPos((prev) => (prev ? { ...prev, left: clampedLeft } : prev));
    }
  }, [pillPos]);

  // Handle jump-to-line from Outline or Style Check clicks (focuses editor)
  useEffect(() => {
    if (!jumpToLineRequest || !viewRef.current) return;
    const view = viewRef.current;
    const clampedLine = Math.max(1, Math.min(view.state.doc.lines, jumpToLineRequest.line));
    const line = view.state.doc.line(clampedLine);
    view.dispatch({
      selection: { anchor: line.from },
    });
    view.requestMeasure({
      read(v) {
        const scroller = scrollRef.current;
        if (!scroller) return null;
        const coords = v.coordsAtPos(line.from);
        if (!coords) return null;
        const rect = scroller.getBoundingClientRect();
        const relativeTop = coords.top - rect.top + scroller.scrollTop;
        return Math.max(0, relativeTop - scroller.clientHeight * 0.25);
      },
      write(targetTop) {
        if (targetTop != null) animateScrollTo(targetTop);
      },
    });
    view.focus();
  }, [jumpToLineRequest, animateScrollTo]);

  // Handle passive scroll-sync requests (e.g. from PreviewPane sync-scroll)
  useEffect(() => {
    if (!scrollToLine || !viewRef.current) return;
    const view = viewRef.current;
    const clampedLine = Math.max(1, Math.min(view.state.doc.lines, scrollToLine.line));
    const line = view.state.doc.line(clampedLine);
    view.requestMeasure({
      read(v) {
        const scroller = scrollRef.current;
        if (!scroller) return null;
        const coords = v.coordsAtPos(line.from);
        if (!coords) return null;
        const rect = scroller.getBoundingClientRect();
        const relativeTop = coords.top - rect.top + scroller.scrollTop;
        return Math.max(0, relativeTop - 48);
      },
      write(targetTop) {
        if (targetTop != null && scrollRef.current) {
          suppressScrollEmitRef.current = true;
          animateScrollTo(targetTop);
          window.setTimeout(() => {
            suppressScrollEmitRef.current = false;
          }, 260);
        }
      },
    });
  }, [scrollToLine, animateScrollTo]);

  // Derive per-hunk diff state cleanly from pendingDiff + user toggles (zero setState in effect)
  const diffHunks = useMemo<DiffHunk[]>(() => {
    if (!pendingDiff) return [];
    const baseHunks =
      pendingDiff.hunks && pendingDiff.hunks.length > 0
        ? pendingDiff.hunks
        : computeDiffHunks(pendingDiff.originalText, pendingDiff.proposedText);
    const overrides =
      hunkOverrides && hunkOverrides.diffId === pendingDiff.id ? hunkOverrides.statuses : null;
    if (!overrides) return baseHunks.map((h) => ({ ...h }));
    return baseHunks.map((h) => ({
      ...h,
      status: overrides[h.id] ?? h.status,
    }));
  }, [pendingDiff, hunkOverrides]);

  const toggleHunkStatus = useCallback(
    (hunkId: string, nextStatus: 'accepted' | 'rejected') => {
      if (!pendingDiff) return;
      const diffId = pendingDiff.id;
      setHunkOverrides((prev) => {
        const currentMap = prev && prev.diffId === diffId ? { ...prev.statuses } : {};
        currentMap[hunkId] = nextStatus;
        return { diffId, statuses: currentMap };
      });
    },
    [pendingDiff]
  );

  const setAllHunksStatus = useCallback(
    (nextStatus: 'accepted' | 'rejected') => {
      if (!pendingDiff || diffHunks.length === 0) return;
      const statuses: Record<string, 'pending' | 'accepted' | 'rejected'> = {};
      for (const h of diffHunks) {
        statuses[h.id] = nextStatus;
      }
      setHunkOverrides({ diffId: pendingDiff.id, statuses });
    },
    [pendingDiff, diffHunks]
  );

  const jumpToHunkLine = useCallback(
    (hunkStartLine: number) => {
      const view = viewRef.current;
      if (!view || !pendingDiff) return;
      const doc = view.state.doc;
      const safeOffset = Math.max(0, Math.min(doc.length, pendingDiff.startOffset));
      const baseLine = doc.lineAt(safeOffset).number;
      const targetLineNum = Math.max(
        1,
        Math.min(doc.lines, baseLine + Math.max(0, hunkStartLine - 1))
      );
      const line = doc.line(targetLineNum);
      view.requestMeasure({
        read(v) {
          const scroller = scrollRef.current;
          if (!scroller) return null;
          const coords = v.coordsAtPos(line.from);
          if (!coords) return null;
          const rect = scroller.getBoundingClientRect();
          const relativeTop = coords.top - rect.top + scroller.scrollTop;
          return Math.max(0, relativeTop - scroller.clientHeight * 0.16);
        },
        write(targetTop) {
          if (targetTop != null) animateScrollTo(targetTop);
        },
      });
    },
    [pendingDiff, animateScrollTo]
  );

  const includedHunkCount = useMemo(
    () => diffHunks.filter((h) => h.status !== 'rejected').length,
    [diffHunks]
  );

  const handleCommitDiff = useCallback(() => {
    if (!pendingDiff) return;
    if (diffHunks.length === 0) {
      onAcceptDiff();
      return;
    }

    const allIncluded = diffHunks.every((h) => h.status !== 'rejected');
    const finalizedHunks: DiffHunk[] = diffHunks.map((h) => ({
      ...h,
      status: h.status === 'rejected' ? 'rejected' : 'accepted',
    }));

    if (onAcceptHunks) {
      onAcceptHunks(finalizedHunks);
      return;
    }

    if (allIncluded) {
      onAcceptDiff();
      return;
    }

    // Backwards-compatible partial hunk apply even when App.tsx hasn't wired onAcceptHunks yet
    const mergedSlice = applyDiffHunks(pendingDiff.originalText, finalizedHunks);
    const view = viewRef.current;
    if (view) {
      const docStr = view.state.doc.toString();
      const from = Math.max(0, Math.min(docStr.length, pendingDiff.startOffset));
      const to = Math.max(from, Math.min(docStr.length, pendingDiff.endOffset));
      const nextDoc = docStr.slice(0, from) + mergedSlice + docStr.slice(to);
      onChangeRef.current(nextDoc);
    }
    handleDismissDiff();
  }, [pendingDiff, diffHunks, onAcceptHunks, onAcceptDiff, handleDismissDiff]);

  // Global Cmd/Ctrl+Enter (Accept) & Escape (Discard) while AI Diff overlay is visible
  useEffect(() => {
    if (!pendingDiff) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        if (includedHunkCount > 0 || diffHunks.length === 0) {
          handleCommitDiff();
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleDismissDiff();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingDiff, includedHunkCount, diffHunks.length, handleCommitDiff, handleDismissDiff]);

  // Precompute per-hunk word diffs cleanly
  const hunkWordDiffs = useMemo(() => {
    return diffHunks.map((hunk) => ({
      hunk,
      segments: computeWordDiff(hunk.originalText, hunk.proposedText),
    }));
  }, [diffHunks]);

  // Fallback whole-block diff when diffHunks is empty (e.g. whitespace-only change)
  const fallbackDiffSegments = useMemo(() => {
    if (!pendingDiff || diffHunks.length > 0) return [];
    return computeWordDiff(pendingDiff.originalText, pendingDiff.proposedText);
  }, [pendingDiff, diffHunks.length]);

  // Corner status metrics
  const totalWords = useMemo(() => countWords(content, docKind), [content, docKind]);
  const selectedWords = useMemo(
    () => (selection.text.trim() ? countWords(selection.text, docKind) : 0),
    [selection.text, docKind]
  );
  const sentenceCount = useMemo(() => {
    if (statusMetric !== 'sentences') return 0;
    const clean = stripMarkupForWordCount(content, docKind).trim();
    return clean ? splitSentences(clean).length : 0;
  }, [content, docKind, statusMetric]);

  const effectiveGoalWords = writingGoalWords ?? prefs.writingGoalWords ?? 0;
  const goalProgress =
    effectiveGoalWords > 0 ? Math.min(1, Math.max(0, totalWords / effectiveGoalWords)) : 0;
  const goalCircumference = 2 * Math.PI * 5.5;

  const statusPrimaryLabel = useMemo(() => {
    if (selectedWords > 0) {
      return `${selectedWords} / ${totalWords} words`;
    }
    if (statusMetric === 'chars') {
      return `${content.length.toLocaleString()} chars`;
    }
    if (statusMetric === 'sentences') {
      return `${sentenceCount} ${sentenceCount === 1 ? 'sentence' : 'sentences'}`;
    }
    if (statusMetric === 'time') {
      if (docKind === 'fountain') {
        const estPages = totalWords === 0 ? 0 : Math.max(1, Math.round(totalWords / 180));
        return `~${estPages}p`;
      }
      if (docKind === 'av') {
        const sec =
          totalWords === 0 ? 0 : Math.round((totalWords / Math.max(80, prefs.speakingWpm)) * 60);
        return `~${formatDurationShort(sec)}`;
      }
      const mins = totalWords === 0 ? 0 : Math.max(1, Math.round(totalWords / 225));
      return `${mins} min read`;
    }
    return `${totalWords.toLocaleString()} ${totalWords === 1 ? 'word' : 'words'}`;
  }, [selectedWords, totalWords, statusMetric, content.length, sentenceCount, docKind, prefs.speakingWpm]);

  const cycleStatusMetric = useCallback(() => {
    setStatusMetric((prev) => {
      if (prev === 'words') return 'time';
      if (prev === 'time') return 'chars';
      if (prev === 'chars') return 'sentences';
      return 'words';
    });
  }, []);

  const handleShelfSelection = useCallback(() => {
    const view = viewRef.current;
    if (!view || !onMoveToShelf) return;
    const main = view.state.selection.main;
    if (main.empty) return;
    const text = view.state.doc.sliceString(main.from, main.to);
    if (!text.trim()) return;

    onMoveToShelf(text, main.from, main.to);
    view.dispatch({
      changes: { from: main.from, to: main.to, insert: '' },
      selection: { anchor: main.from },
      userEvent: 'delete.cut',
    });
    view.focus();
    showWhisperToast('Moved to Shelf');
  }, [onMoveToShelf, showWhisperToast]);

  const handleScrollerScroll = useCallback(() => {
    if (suppressScrollEmitRef.current || !onScrollLineRef.current) return;
    if (scrollSyncRafRef.current !== null) return;
    scrollSyncRafRef.current = window.requestAnimationFrame(() => {
      scrollSyncRafRef.current = null;
      const scroller = scrollRef.current;
      const view = viewRef.current;
      const cb = onScrollLineRef.current;
      if (!scroller || !view || !cb) return;
      const block = view.lineBlockAtHeight(scroller.scrollTop);
      const lineNum = view.state.doc.lineAt(block.from).number;
      cb(lineNum);
    });
  }, []);

  const handleDragOver = useCallback(
    (e: React.DragEvent<HTMLElement>) => {
      if (!onDropAsset) return;
      const hasFiles = Array.from(e.dataTransfer.types || []).includes('Files');
      if (!hasFiles) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!isDragOver) setIsDragOver(true);
    },
    [onDropAsset, isDragOver]
  );

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOver(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLElement>) => {
      setIsDragOver(false);
      if (!onDropAsset) return;
      const files = Array.from(e.dataTransfer.files || []).filter(
        (f) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(f.name)
      );
      if (files.length === 0) return;
      e.preventDefault();
      for (const file of files) {
        onDropAsset(file);
      }
      showWhisperToast(files.length === 1 ? 'Inserted image' : `Inserted ${files.length} images`);
    },
    [onDropAsset, showWhisperToast]
  );

  const isLiveFountain = docKind === 'fountain' && Boolean(effectivePrefs.liveFountainLayout);
  const typographyClass = `editor-typography font-${effectivePrefs.font} kind-${docKind}${
    isLiveFountain ? ' is-live-fountain' : ''
  }`;
  const hasSelection = selection.text.trim().length > 0;
  const hasEditorialSelection = selection.text.trim().length > 6;

  // Prevent toolbar clicks from blurring CodeMirror or clearing selection
  const keepEditorFocus = (e: React.MouseEvent) => e.preventDefault();

  const dailyDate = useMemo(() => parseDailyNoteDate(docPath), [docPath]);
  const prevDaily = useMemo(() => (dailyDate ? getAdjacentDailyInfo(docPath, -1) : null), [dailyDate, docPath]);
  const nextDaily = useMemo(() => (dailyDate ? getAdjacentDailyInfo(docPath, 1) : null), [dailyDate, docPath]);

  const resolveWikiTargetDoc = useCallback((target: string): WorkspaceDocument | null => {
    const docs = documentsRef.current;
    if (!docs || docs.length === 0) return null;
    const clean = target.trim().toLowerCase();
    if (!clean) return null;
    return (
      docs.find((d) => d.path.toLowerCase() === clean) ||
      docs.find((d) => {
        const stem = d.name.replace(/\.(av\.md|markdown|mdx|fountain|md|txt)$/i, '').toLowerCase();
        return stem === clean;
      }) ||
      docs.find((d) => {
        const pathStem = d.path.replace(/\.(av\.md|markdown|mdx|fountain|md|txt)$/i, '').toLowerCase();
        return pathStem === clean || pathStem.endsWith(`/${clean}`);
      }) ||
      null
    );
  }, []);

  const scheduleWikiHoverClose = useCallback(() => {
    if (wikiHoverTimerRef.current !== null) {
      window.clearTimeout(wikiHoverTimerRef.current);
      wikiHoverTimerRef.current = null;
    }
    if (wikiLeaveTimerRef.current !== null) window.clearTimeout(wikiLeaveTimerRef.current);
    wikiLeaveTimerRef.current = window.setTimeout(() => {
      wikiLeaveTimerRef.current = null;
      setWikiHover(null);
    }, 180);
  }, []);

  const handleEditorMouseOver = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (effectivePrefs.wikilinkHoverPreview === false) return;
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-wikilink]');
      if (!el) return;
      const target = el.getAttribute('data-wikilink')?.trim();
      if (!target) return;

      if (wikiLeaveTimerRef.current !== null) {
        window.clearTimeout(wikiLeaveTimerRef.current);
        wikiLeaveTimerRef.current = null;
      }
      if (wikiHover?.target === target) return;

      const scroller = scrollRef.current;
      if (!scroller) return;
      const rect = el.getBoundingClientRect();
      const sRect = scroller.getBoundingClientRect();
      const top = rect.bottom - sRect.top + scroller.scrollTop + 6;
      const rawLeft = rect.left - sRect.left + scroller.scrollLeft;
      const maxLeft = Math.max(12, scroller.clientWidth - 332);
      const left = Math.max(12, Math.min(rawLeft, maxLeft));

      if (wikiHoverTimerRef.current !== null) window.clearTimeout(wikiHoverTimerRef.current);
      wikiHoverTimerRef.current = window.setTimeout(() => {
        wikiHoverTimerRef.current = null;
        const found = resolveWikiTargetDoc(target);
        let excerpt = '';
        let words = 0;
        if (found) {
          const fm = parseFrontmatter(found.content);
          const body = (fm ? found.content.slice(fm.endOffset) : found.content).trim();
          const plain = stripMarkupForWordCount(body);
          words = countWords(plain);
          excerpt = body
            .replace(/^#+\s+/gm, '')
            .replace(/\n{2,}/g, '\n')
            .trim()
            .slice(0, 260);
        }
        setWikiHover({ target, top, left, doc: found, excerpt, words });
      }, 260);
    },
    [effectivePrefs.wikilinkHoverPreview, wikiHover?.target, resolveWikiTargetDoc]
  );

  const handleEditorMouseOut = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const fromWiki = (e.target as HTMLElement | null)?.closest('[data-wikilink]');
      if (!fromWiki) return;
      const toEl = e.relatedTarget as HTMLElement | null;
      if (toEl && (toEl.closest('[data-wikilink]') === fromWiki || toEl.closest('.wikilink-hover-card'))) {
        return;
      }
      scheduleWikiHoverClose();
    },
    [scheduleWikiHoverClose]
  );

  const handleInsertInlineTemplate = useCallback(
    (tpl: NoteTemplate) => {
      const view = viewRef.current;
      const titleStem = docPath
        .split('/')
        .pop()
        ?.replace(/\.(av\.md|markdown|mdx|fountain|md|txt)$/i, '');
      const { content: expanded, cursorOffset } = expandTemplate(tpl.body, { title: titleStem });
      if (view && templatePickerLine && templatePickerLine <= view.state.doc.lines) {
        const lineObj = view.state.doc.line(templatePickerLine);
        const anchor = lineObj.from + (cursorOffset ?? expanded.length);
        view.dispatch({
          changes: { from: lineObj.from, to: lineObj.to, insert: expanded },
          selection: { anchor },
          scrollIntoView: true,
          userEvent: 'input',
        });
        view.focus();
      }
      setTemplatePickerLine(null);
      showWhisperToast(`Inserted "${tpl.name}"`);
    },
    [docPath, templatePickerLine, showWhisperToast]
  );

  const paneClasses = [
    'editor-pane',
    isSecondaryPane ? 'is-secondary-pane' : '',
    isSecondaryPane && !isPaneFocused ? 'is-pane-unfocused' : '',
    isDragOver ? 'is-drag-over' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <main
      className={paneClasses}
      aria-label={isSecondaryPane ? 'Secondary Writing Canvas' : 'Writing Canvas'}
      onMouseDown={() => onFocusPane?.()}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {whisperToast && (
        <div
          key={whisperToast.id}
          className="editor-whisper-toast"
          role="status"
          aria-live="polite"
        >
          {whisperToast.label}
        </div>
      )}

      {isDragOver && (
        <div className="editor-drop-overlay" aria-hidden="true">
          <div className="editor-drop-pill">Drop image to insert into document</div>
        </div>
      )}

      <div
        ref={scrollRef}
        className="editor-scroll"
        style={{ ['--editor-font-size' as string]: `${effectivePrefs.fontSize}px` }}
        onScroll={() => {
          if (wikiHover) setWikiHover(null);
          handleScrollerScroll();
        }}
        onWheel={cancelTypewriterSpring}
        onMouseOver={handleEditorMouseOver}
        onMouseOut={handleEditorMouseOut}
        onMouseDown={(e) => {
          cancelTypewriterSpring();
          const target = e.target as HTMLElement | null;
          if (
            viewRef.current &&
            target &&
            !target.closest('.cm-content') &&
            !target.closest('.cm-gutters') &&
            !target.closest('.cm-panels') &&
            !target.closest('.cm-smarttype-menu') &&
            !target.closest('.selection-pill') &&
            !target.closest('.diff-card') &&
            !target.closest('.editor-status-bar') &&
            !target.closest('.frontmatter-bar') &&
            !target.closest('.daily-note-strip') &&
            !target.closest('.wikilink-hover-card') &&
            !target.closest('.template-picker-bar')
          ) {
            e.preventDefault();
            const v = viewRef.current;
            const contentRect = v.contentDOM.getBoundingClientRect();
            let pos: number;
            if (e.clientY < contentRect.top) {
              pos = 0;
            } else if (e.clientY > contentRect.bottom) {
              pos = v.state.doc.length;
            } else {
              // Margin click beside a line places caret on THAT exact line's left or right edge
              const edgeX =
                e.clientX < contentRect.left ? contentRect.left + 8 : contentRect.right - 8;
              const hit = v.posAtCoords({ x: edgeX, y: e.clientY });
              pos = hit !== null ? hit : v.state.doc.length;
            }
            v.dispatch({ selection: { anchor: pos } });
            v.focus();
          }
        }}
      >
        <div className={`editor-measure ${prefs.typewriterScroll ? 'is-typewriter' : ''}`}>
          {/* Contextual Daily Note Strip (only rendered on Daily/YYYY-MM-DD.md files) */}
          {dailyDate && onOpenDailyDate && !isSecondaryPane && (
            <div className="daily-note-strip" role="navigation" aria-label="Daily Note Navigation">
              <div className="daily-note-strip-left">
                {prevDaily && (
                  <button
                    type="button"
                    className="daily-nav-btn"
                    onClick={() => onOpenDailyDate(prevDaily.iso)}
                    title={`Open ${prevDaily.iso}`}
                  >
                    <ChevronLeft size={12} />
                    <span>{prevDaily.label}</span>
                  </button>
                )}
                <span className="daily-nav-current">
                  <Calendar size={11} />
                  <span>{formatLongDate(dailyDate)}</span>
                </span>
                {nextDaily && (
                  <button
                    type="button"
                    className="daily-nav-btn"
                    onClick={() => onOpenDailyDate(nextDaily.iso)}
                    title={`Open ${nextDaily.iso}`}
                  >
                    <span>{nextDaily.label}</span>
                    <ChevronRight size={12} />
                  </button>
                )}
              </div>
              {priorDailyOpenTaskCount > 0 && onCarryOverDailyTasks && (
                <button
                  type="button"
                  className="daily-carryover-btn"
                  onClick={onCarryOverDailyTasks}
                  title="Append unfinished tasks from your previous daily note"
                >
                  Carry over {priorDailyOpenTaskCount} open{' '}
                  {priorDailyOpenTaskCount === 1 ? 'task' : 'tasks'}
                </button>
              )}
            </div>
          )}

          {/* Optional Clean YAML Frontmatter Properties Bar (only rendered when frontmatter exists) */}
          {docKind === 'markdown' && effectivePrefs.showFrontmatterBar !== false && (
            <FrontmatterBar
              content={content}
              onChangeContent={onChange}
              onSelectTag={onSelectTag}
            />
          )}

          <div ref={hostRef} className={`cm-cadence-host ${typographyClass}`} />
        </div>

        {/* Floating [[Wikilink]] Page Preview Card */}
        {wikiHover && (
          <div
            className="wikilink-hover-card"
            style={{ top: `${wikiHover.top}px`, left: `${wikiHover.left}px` }}
            role="dialog"
            aria-label={`Preview of ${wikiHover.target}`}
            onMouseEnter={() => {
              if (wikiLeaveTimerRef.current !== null) {
                window.clearTimeout(wikiLeaveTimerRef.current);
                wikiLeaveTimerRef.current = null;
              }
            }}
            onMouseLeave={scheduleWikiHoverClose}
          >
            <div className="wikilink-hover-header">
              <span className="wikilink-hover-title">
                {wikiHover.doc
                  ? wikiHover.doc.name.replace(/\.(av\.md|markdown|mdx|fountain|md|txt)$/i, '')
                  : wikiHover.target}
              </span>
              {wikiHover.doc && (
                <span className="wikilink-hover-meta">
                  {wikiHover.words} {wikiHover.words === 1 ? 'word' : 'words'}
                </span>
              )}
            </div>
            {wikiHover.doc ? (
              <>
                <div className="wikilink-hover-path">{wikiHover.doc.path}</div>
                <p className="wikilink-hover-excerpt">
                  {wikiHover.excerpt || 'Empty document.'}
                </p>
                <div className="wikilink-hover-actions">
                  <button
                    type="button"
                    className="wikilink-hover-btn is-primary"
                    onClick={() => {
                      const t = wikiHover.target;
                      setWikiHover(null);
                      onOpenWikiLink?.(t);
                    }}
                  >
                    Open
                  </button>
                  {onOpenSplitDoc && (
                    <button
                      type="button"
                      className="wikilink-hover-btn"
                      onClick={() => {
                        const p = wikiHover.doc!.path;
                        setWikiHover(null);
                        onOpenSplitDoc(p);
                      }}
                      title="Open side-by-side in Split View"
                    >
                      <Columns2 size={11} />
                      <span>Split</span>
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <p className="wikilink-hover-excerpt is-missing">
                  This note does not exist yet.
                </p>
                <div className="wikilink-hover-actions">
                  <button
                    type="button"
                    className="wikilink-hover-btn is-primary"
                    onClick={() => {
                      const t = wikiHover.target;
                      setWikiHover(null);
                      onOpenWikiLink?.(t);
                    }}
                  >
                    <FilePlus2 size={11} />
                    <span>Create &amp; Open</span>
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Inline /template Picker */}
        {templatePickerLine !== null && templates && templates.length > 0 && !pendingDiff && (
          <div
            className="template-picker-bar"
            role="dialog"
            aria-label="Insert Smart Template"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setTemplatePickerLine(null);
                viewRef.current?.focus();
              }
            }}
          >
            <div className="template-picker-header">
              <span>Insert Template</span>
              <button
                type="button"
                className="mini-action"
                onClick={() => {
                  setTemplatePickerLine(null);
                  viewRef.current?.focus();
                }}
                aria-label="Close template picker"
              >
                <X size={12} />
              </button>
            </div>
            <div className="template-picker-list">
              {templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="template-picker-item"
                  onClick={() => handleInsertInlineTemplate(tpl)}
                >
                  <span className="template-picker-name">{tpl.name}</span>
                  <span className="template-picker-desc">{tpl.description}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Native macOS NSSpellChecker Inline Autocorrect Pill & Click-to-Fix Popover */}
        {spellPopover &&
          !hasSelection &&
          !pendingDiff &&
          !inlineAiOpen &&
          templatePickerLine === null && (
            <div
              className={`spell-autocorrect-pill is-${spellPopover.mode} ${spellPopover.above ? 'is-above' : 'is-below'}`}
              role="dialog"
              aria-label="Spelling suggestion"
              style={{
                left: `${spellPopover.x}px`,
                top: `${spellPopover.y}px`,
              }}
              onMouseDown={keepEditorFocus}
            >
              {spellPopover.mode === 'autocorrect' && spellPopover.primarySuggestion ? (
                <>
                  <button
                    type="button"
                    className={`spell-pill-accept ${spellPopover.canSpaceAccept ? 'is-confident' : ''}`}
                    onMouseDown={keepEditorFocus}
                    onClick={() => {
                      const view = viewRef.current;
                      if (view && spellPopover.primarySuggestion) {
                        applySpellReplacement(view, spellPopover.issue, spellPopover.primarySuggestion, false);
                        view.focus();
                      }
                    }}
                    title={
                      spellPopover.canSpaceAccept
                        ? 'Accept correction (Space, Tab, or click)'
                        : 'Accept suggestion (Tab or click)'
                    }
                  >
                    {spellPopover.primarySuggestion}
                  </button>
                  <span className="spell-pill-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="spell-pill-dismiss"
                    onMouseDown={keepEditorFocus}
                    onClick={() => {
                      const view = viewRef.current;
                      if (view) {
                        dismissActiveSpellPill(view, spellPopover.issue);
                        view.focus();
                      }
                    }}
                    title="Dismiss suggestion (Esc)"
                    aria-label="Dismiss suggestion"
                  >
                    <X size={11} strokeWidth={2.2} />
                  </button>
                </>
              ) : (
                <>
                  {spellPopover.issue.guesses.length > 0 ? (
                    spellPopover.issue.guesses.slice(0, 3).map((guess, idx) => (
                      <button
                        key={guess}
                        type="button"
                        className={`spell-pill-accept ${idx === 0 ? 'is-primary' : ''}`}
                        onMouseDown={keepEditorFocus}
                        onClick={() => {
                          const view = viewRef.current;
                          if (view) {
                            applySpellReplacement(view, spellPopover.issue, guess, false);
                            view.focus();
                          }
                        }}
                        title={`Replace "${spellPopover.issue.word}" with "${guess}"`}
                      >
                        {guess}
                      </button>
                    ))
                  ) : (
                    <span className="spell-pill-empty">No suggestions</span>
                  )}
                  <span className="spell-pill-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="spell-pill-meta"
                    onMouseDown={keepEditorFocus}
                    onClick={() => {
                      const view = viewRef.current;
                      if (view) {
                        learnAndClearSpellWord(view, spellPopover.issue.word);
                        showWhisperToast(`Learned “${spellPopover.issue.word}”`);
                        view.focus();
                      }
                    }}
                    title={`Add "${spellPopover.issue.word}" to your macOS dictionary`}
                  >
                    Learn
                  </button>
                  <button
                    type="button"
                    className="spell-pill-meta"
                    onMouseDown={keepEditorFocus}
                    onClick={() => {
                      const view = viewRef.current;
                      if (view) {
                        ignoreAndClearSpellWord(view, spellPopover.issue.word);
                        view.focus();
                      }
                    }}
                    title={`Ignore "${spellPopover.issue.word}" in this session`}
                  >
                    Ignore
                  </button>
                </>
              )}
            </div>
          )}

        {/* Rich, Balanced Floating Selection Pill */}
        {hasSelection && !pendingDiff && (
          <div
            ref={pillRef}
            className={`selection-pill ${pillPos ? 'is-anchored' : ''} ${pillPos?.below ? 'is-below' : ''} ${pillPos?.compact ? 'is-compact' : ''}`}
            id={isSecondaryPane ? 'selection-toolbar-secondary' : 'selection-toolbar'}
            role="toolbar"
            aria-label="Selection formatting and editorial actions"
            style={
              pillPos ? { top: `${pillPos.top}px`, left: `${pillPos.left}px` } : undefined
            }
          >
            <div className="pill-format-group">
              {docKind === 'markdown' && (
                <div className="pill-ai-anchor">
                  <button
                    type="button"
                    className={`pill-action ${pillMenu === 'block' ? 'is-open' : ''}`}
                    onMouseDown={keepEditorFocus}
                    onClick={() => setPillMenu((m) => (m === 'block' ? null : 'block'))}
                    title="Turn into heading, list, checklist, quote, or block"
                    aria-label="Block format"
                    aria-expanded={pillMenu === 'block'}
                  >
                    {activeFormats.headingLevel === 1 ? (
                      <Heading1 size={13} strokeWidth={1.8} />
                    ) : activeFormats.headingLevel === 2 ? (
                      <Heading2 size={13} strokeWidth={1.8} />
                    ) : activeFormats.headingLevel === 3 ? (
                      <Heading3 size={13} strokeWidth={1.8} />
                    ) : activeFormats.checklist ? (
                      <CheckSquare size={12.5} strokeWidth={1.8} />
                    ) : activeFormats.bulletList ? (
                      <List size={13} strokeWidth={1.8} />
                    ) : activeFormats.numberedList ? (
                      <ListOrdered size={13} strokeWidth={1.8} />
                    ) : activeFormats.callout ? (
                      <MessageSquareWarning size={12.5} strokeWidth={1.8} />
                    ) : activeFormats.quote ? (
                      <Quote size={12.5} strokeWidth={1.8} />
                    ) : (
                      <Type size={12.5} strokeWidth={1.8} />
                    )}
                    <ChevronDown size={10} />
                  </button>

                  {pillMenu === 'block' && (
                    <div
                      className={`pill-ai-dropdown is-left ${pillPos?.below ? 'is-below' : ''}`}
                      role="menu"
                      onMouseDown={keepEditorFocus}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        className={`pill-ai-menu-item ${activeFormats.headingLevel === 1 ? 'is-active' : ''}`}
                        onClick={() => {
                          setPillMenu(null);
                          runFormat('h1');
                        }}
                      >
                        <Heading1 size={13} />
                        <span>Heading 1</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className={`pill-ai-menu-item ${activeFormats.headingLevel === 2 ? 'is-active' : ''}`}
                        onClick={() => {
                          setPillMenu(null);
                          runFormat('h2');
                        }}
                      >
                        <Heading2 size={13} />
                        <span>Heading 2</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className={`pill-ai-menu-item ${activeFormats.headingLevel === 3 ? 'is-active' : ''}`}
                        onClick={() => {
                          setPillMenu(null);
                          runFormat('h3');
                        }}
                      >
                        <Heading3 size={13} />
                        <span>Heading 3</span>
                      </button>
                      <div className="pill-menu-sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className={`pill-ai-menu-item ${activeFormats.bulletList ? 'is-active' : ''}`}
                        onClick={() => {
                          setPillMenu(null);
                          runFormat('bullet-list');
                        }}
                      >
                        <List size={13} />
                        <span>Bullet List</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className={`pill-ai-menu-item ${activeFormats.numberedList ? 'is-active' : ''}`}
                        onClick={() => {
                          setPillMenu(null);
                          runFormat('numbered-list');
                        }}
                      >
                        <ListOrdered size={13} />
                        <span>Numbered List</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className={`pill-ai-menu-item ${activeFormats.checklist ? 'is-active' : ''}`}
                        onClick={() => {
                          setPillMenu(null);
                          runFormat('checklist');
                        }}
                      >
                        <CheckSquare size={12.5} />
                        <span>Checklist</span>
                      </button>
                      <div className="pill-menu-sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className={`pill-ai-menu-item ${activeFormats.quote ? 'is-active' : ''}`}
                        onClick={() => {
                          setPillMenu(null);
                          runFormat('quote');
                        }}
                      >
                        <Quote size={12.5} />
                        <span>Blockquote</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className={`pill-ai-menu-item ${activeFormats.callout ? 'is-active' : ''}`}
                        onClick={() => {
                          setPillMenu(null);
                          runFormat('callout');
                        }}
                      >
                        <MessageSquareWarning size={12.5} />
                        <span>Callout</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="pill-ai-menu-item"
                        onClick={() => {
                          setPillMenu(null);
                          runFormat('code-block');
                        }}
                      >
                        <Code2 size={12.5} />
                        <span>Code Block</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              <button
                className={`pill-icon-btn ${activeFormats.bold ? 'is-active' : ''}`}
                onMouseDown={keepEditorFocus}
                onClick={() => runFormat('bold')}
                title="Bold (⌘B)"
                aria-label="Bold"
                aria-pressed={activeFormats.bold}
              >
                <Bold size={13} strokeWidth={2} />
              </button>
              <button
                className={`pill-icon-btn ${activeFormats.italic ? 'is-active' : ''}`}
                onMouseDown={keepEditorFocus}
                onClick={() => runFormat('italic')}
                title="Italic (⌘I)"
                aria-label="Italic"
                aria-pressed={activeFormats.italic}
              >
                <Italic size={13} strokeWidth={1.8} />
              </button>
              {docKind !== 'fountain' ? (
                <>
                  <button
                    className={`pill-icon-btn ${activeFormats.underline ? 'is-active' : ''}`}
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('underline')}
                    title="Underline (⌘U)"
                    aria-label="Underline"
                    aria-pressed={activeFormats.underline}
                  >
                    <Underline size={13} strokeWidth={1.8} />
                  </button>
                  <button
                    className={`pill-icon-btn ${activeFormats.strike ? 'is-active' : ''}`}
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('strike')}
                    title="Strikethrough (⇧⌘X)"
                    aria-label="Strikethrough"
                    aria-pressed={activeFormats.strike}
                  >
                    <Strikethrough size={13} strokeWidth={1.7} />
                  </button>
                  <button
                    className={`pill-icon-btn ${activeFormats.highlight ? 'is-active' : ''}`}
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('highlight')}
                    title="Highlight (==text==)"
                    aria-label="Highlight"
                    aria-pressed={activeFormats.highlight}
                  >
                    <Highlighter size={12.5} strokeWidth={1.8} />
                  </button>
                  <button
                    className={`pill-icon-btn ${activeFormats.code ? 'is-active' : ''}`}
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('code')}
                    title="Inline Code (⇧⌘E)"
                    aria-label="Inline Code"
                    aria-pressed={activeFormats.code}
                  >
                    <Code size={13} strokeWidth={1.7} />
                  </button>
                  <button
                    className="pill-icon-btn"
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('link')}
                    title="Link (⌘K)"
                    aria-label="Insert Link"
                  >
                    <Link2 size={13} strokeWidth={1.7} />
                  </button>

                  {docKind === 'markdown' && (
                    <div className="pill-ai-anchor">
                      <button
                        type="button"
                        className={`pill-icon-btn ${activeFormats.align !== 'left' || pillMenu === 'align' ? 'is-active' : ''}`}
                        onMouseDown={keepEditorFocus}
                        onClick={() => setPillMenu((m) => (m === 'align' ? null : 'align'))}
                        title="Text alignment & clear formatting"
                        aria-label="Alignment"
                        aria-expanded={pillMenu === 'align'}
                      >
                        {activeFormats.align === 'center' ? (
                          <AlignCenter size={13} strokeWidth={1.7} />
                        ) : activeFormats.align === 'right' ? (
                          <AlignRight size={13} strokeWidth={1.7} />
                        ) : (
                          <AlignLeft size={13} strokeWidth={1.7} />
                        )}
                      </button>

                      {pillMenu === 'align' && (
                        <div
                          className={`pill-ai-dropdown ${pillPos?.below ? 'is-below' : ''}`}
                          role="menu"
                          onMouseDown={keepEditorFocus}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            className={`pill-ai-menu-item ${activeFormats.align === 'left' ? 'is-active' : ''}`}
                            onClick={() => {
                              setPillMenu(null);
                              runFormat('align-left');
                            }}
                          >
                            <AlignLeft size={12.5} />
                            <span>Align Left</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className={`pill-ai-menu-item ${activeFormats.align === 'center' ? 'is-active' : ''}`}
                            onClick={() => {
                              setPillMenu(null);
                              runFormat('align-center');
                            }}
                          >
                            <AlignCenter size={12.5} />
                            <span>Align Center</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className={`pill-ai-menu-item ${activeFormats.align === 'right' ? 'is-active' : ''}`}
                            onClick={() => {
                              setPillMenu(null);
                              runFormat('align-right');
                            }}
                          >
                            <AlignRight size={12.5} />
                            <span>Align Right</span>
                          </button>
                          <div className="pill-menu-sep" />
                          <button
                            type="button"
                            role="menuitem"
                            className="pill-ai-menu-item"
                            onClick={() => {
                              setPillMenu(null);
                              runFormat('clear-format');
                            }}
                          >
                            <RemoveFormatting size={12.5} />
                            <span>Clear Formatting</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <button
                    className="pill-action"
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('ft-scene')}
                    title="Scene Heading (⌘1)"
                    aria-label="Scene Heading"
                  >
                    <span>INT.</span>
                  </button>
                  <button
                    className="pill-action"
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('ft-character')}
                    title="Character Cue (⌘2)"
                    aria-label="Character Cue"
                  >
                    <span>CHAR</span>
                  </button>
                </>
              )}
            </div>

            {onMoveToShelf && (
              <>
                <span className="pill-divider" />
                <button
                  className="pill-action pill-shelf-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={handleShelfSelection}
                  title="Cut selection to Cuttings Shelf"
                  aria-label="Move selection to Shelf"
                >
                  <Archive size={12} />
                  {!pillPos?.compact && <span>Shelf</span>}
                </button>
              </>
            )}

            {hasEditorialSelection && (
              <>
                <span className="pill-divider" />
                <div className="pill-ai-anchor">
                  <button
                    type="button"
                    className={`pill-action is-primary ${pillMenu === 'ai' ? 'is-open' : ''}`}
                    disabled={aiBusy}
                    onMouseDown={keepEditorFocus}
                    onClick={() => setPillMenu((m) => (m === 'ai' ? null : 'ai'))}
                    title="Co-Editor actions for selection"
                    aria-expanded={pillMenu === 'ai'}
                  >
                    <Sparkles size={12} />
                    <span>Co-Editor</span>
                    <ChevronDown size={11} />
                  </button>

                  {pillMenu === 'ai' && (
                    <div
                      className={`pill-ai-dropdown ${pillPos?.below ? 'is-below' : ''}`}
                      role="menu"
                      onMouseDown={keepEditorFocus}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        className="pill-ai-menu-item"
                        onClick={() => {
                          setPillMenu(null);
                          onTriggerEditorial('critique');
                        }}
                      >
                        <MessageSquareText size={12} />
                        <span>Critique</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="pill-ai-menu-item"
                        onClick={() => {
                          setPillMenu(null);
                          onTriggerEditorial('match-voice');
                        }}
                      >
                        <Sparkles size={12} />
                        <span>Match Voice</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="pill-ai-menu-item"
                        onClick={() => {
                          setPillMenu(null);
                          onTriggerEditorial('tighten');
                        }}
                      >
                        <Scissors size={12} />
                        <span>Tighten</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="pill-ai-menu-item"
                        onClick={() => {
                          setPillMenu(null);
                          onTriggerEditorial(docKind === 'av' ? 'spoken-flow' : 'punch-dialogue');
                        }}
                      >
                        <Volume2 size={12} />
                        <span>{docKind === 'av' ? 'Spoken Flow' : 'Punch Up'}</span>
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Viewport-Docked Per-Hunk AI Diff Review Overlay (Always visible without scrolling) */}
      {pendingDiff && (
        <div className="diff-overlay" role="region" aria-label="AI Edit Proposal">
          <div
            className={`diff-card is-docked ${diffExpanded ? 'is-expanded' : ''}`}
            id="inline-diff-card"
          >
            <div className="diff-header">
              <div className="diff-header-meta">
                <span className="diff-badge">{pendingDiff.label}</span>
                <span className="diff-provider-meta" title={`${pendingDiff.provider} · ${pendingDiff.model}`}>
                  {pendingDiff.model.includes('/')
                    ? pendingDiff.model.split('/').pop()
                    : pendingDiff.model}
                </span>
                {diffHunks.length > 0 && (
                  <span className="diff-hunk-summary">
                    {includedHunkCount}/{diffHunks.length}{' '}
                    {diffHunks.length === 1 ? 'change' : 'changes'}
                  </span>
                )}
                {pendingDiff.usage &&
                  (pendingDiff.usage.inputTokens != null ||
                    pendingDiff.usage.outputTokens != null) && (
                    <span className="diff-usage-badge" title="Model token usage">
                      {pendingDiff.usage.inputTokens ?? 0}→{pendingDiff.usage.outputTokens ?? 0} tok
                    </span>
                  )}
              </div>
              <div className="diff-header-actions">
                {diffHunks.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="diff-bulk-btn"
                      onClick={() => setAllHunksStatus('accepted')}
                      title="Keep every change"
                    >
                      Keep all
                    </button>
                    <button
                      type="button"
                      className="diff-bulk-btn"
                      onClick={() => setAllHunksStatus('rejected')}
                      title="Skip every change"
                    >
                      Skip all
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="mini-action"
                  onClick={() => setDiffExpanded((v) => !v)}
                  aria-label={diffExpanded ? 'Compact diff view' : 'Expand diff view'}
                  title={diffExpanded ? 'Compact height' : 'Expand height'}
                >
                  {diffExpanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                </button>
                <button
                  type="button"
                  className="mini-action"
                  onClick={handleDismissDiff}
                  aria-label="Dismiss proposal"
                  title="Discard (Esc)"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            <div className="diff-body diff-hunks-list">
              {hunkWordDiffs.length > 0 ? (
                hunkWordDiffs.map(({ hunk, segments }, idx) => {
                  const isRejected = hunk.status === 'rejected';
                  const isIncluded = !isRejected;
                  const lineLabel =
                    hunk.endLine > hunk.startLine
                      ? `Lines ${hunk.startLine}–${hunk.endLine}`
                      : `Line ${hunk.startLine}`;
                  return (
                    <div
                      key={hunk.id}
                      className={`diff-hunk ${isIncluded ? 'is-accepted' : ''} ${isRejected ? 'is-rejected' : ''}`}
                    >
                      <div className="diff-hunk-header">
                        <button
                          type="button"
                          className="diff-hunk-loc"
                          onClick={() => jumpToHunkLine(hunk.startLine)}
                          title="Scroll draft to this line"
                        >
                          #{idx + 1} · {lineLabel}
                        </button>
                        <div className="diff-hunk-controls">
                          <button
                            type="button"
                            className={`diff-hunk-btn is-accept ${isIncluded ? 'is-active' : ''}`}
                            onClick={() => toggleHunkStatus(hunk.id, 'accepted')}
                            aria-label={`Keep change ${idx + 1}`}
                            aria-pressed={isIncluded}
                            title="Keep this change"
                          >
                            <Check size={11.5} />
                            <span>Keep</span>
                          </button>
                          <button
                            type="button"
                            className={`diff-hunk-btn is-reject ${isRejected ? 'is-active' : ''}`}
                            onClick={() => toggleHunkStatus(hunk.id, 'rejected')}
                            aria-label={`Skip change ${idx + 1}`}
                            aria-pressed={isRejected}
                            title="Skip this change"
                          >
                            <X size={11.5} />
                            <span>Skip</span>
                          </button>
                        </div>
                      </div>
                      <div className="diff-hunk-content">
                        {segments.map((seg, si) => {
                          if (seg.type === 'del') {
                            return (
                              <span key={si} className="diff-seg-del">
                                {seg.text}
                              </span>
                            );
                          }
                          if (seg.type === 'add') {
                            return (
                              <span key={si} className="diff-seg-add">
                                {seg.text}
                              </span>
                            );
                          }
                          return <span key={si}>{seg.text}</span>;
                        })}
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="diff-hunk-content">
                  {fallbackDiffSegments.map((seg, i) => {
                    if (seg.type === 'del') {
                      return (
                        <span key={i} className="diff-seg-del">
                          {seg.text}
                        </span>
                      );
                    }
                    if (seg.type === 'add') {
                      return (
                        <span key={i} className="diff-seg-add">
                          {seg.text}
                        </span>
                      );
                    }
                    return <span key={i}>{seg.text}</span>;
                  })}
                </div>
              )}
            </div>

            {pendingDiff.rationale && (
              <div className="diff-rationale">Editor’s note: {pendingDiff.rationale}</div>
            )}

            <div className="diff-footer">
              <span className="diff-footer-note">⌘↵ accept · Esc discard</span>
              <div className="diff-actions">
                <button id="btn-reject-diff" className="secondary-btn" onClick={handleDismissDiff}>
                  <X size={13} />
                  <span>Discard</span>
                </button>
                <button
                  id="btn-accept-diff"
                  className="primary-btn"
                  disabled={diffHunks.length > 0 && includedHunkCount === 0}
                  onClick={handleCommitDiff}
                >
                  <Check size={13} />
                  <span>
                    {diffHunks.length > 1 && includedHunkCount < diffHunks.length
                      ? `Apply ${includedHunkCount}/${diffHunks.length}`
                      : 'Accept Edit'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Visual Keyboard-Navigable Pipe Table Toolbar */}
      {activeTable && !pendingDiff && !isSecondaryPane && (
        <div
          className={`table-action-bar ${showFormatBar ? 'with-format-bar' : ''}`}
          role="toolbar"
          aria-label="Markdown table editor"
          onMouseDown={(e) => e.preventDefault()}
        >
          <span className="table-bar-badge">
            <Table2 size={11} />
            <span>
              {activeTable.rows.length}×{activeTable.colCount}
            </span>
          </span>
          <button
            type="button"
            className="table-bar-btn"
            onClick={() => {
              const view = viewRef.current;
              if (!view) return;
              const res = applyPipeTableAction(activeTable, 'add-row-below');
              if (!res) return;
              const startPos = view.state.doc.line(res.startLine).from;
              const endPos = view.state.doc.line(res.endLine).to;
              view.dispatch({
                changes: { from: startPos, to: endPos, insert: res.replacementText },
                userEvent: 'input',
              });
              const targetLine = view.state.doc.line(Math.min(res.selectLine, view.state.doc.lines));
              view.dispatch({
                selection: {
                  anchor: targetLine.from + res.selectFromCol,
                  head: targetLine.from + res.selectToCol,
                },
                scrollIntoView: true,
              });
              view.focus();
            }}
            title="Insert row below (or press Tab in last cell)"
          >
            <Plus size={11} />
            <span>Row</span>
          </button>
          <button
            type="button"
            className="table-bar-btn"
            onClick={() => {
              const view = viewRef.current;
              if (!view) return;
              const res = applyPipeTableAction(activeTable, 'add-col-right');
              if (!res) return;
              const startPos = view.state.doc.line(res.startLine).from;
              const endPos = view.state.doc.line(res.endLine).to;
              view.dispatch({
                changes: { from: startPos, to: endPos, insert: res.replacementText },
                userEvent: 'input',
              });
              const targetLine = view.state.doc.line(Math.min(res.selectLine, view.state.doc.lines));
              view.dispatch({
                selection: {
                  anchor: targetLine.from + res.selectFromCol,
                  head: targetLine.from + res.selectToCol,
                },
                scrollIntoView: true,
              });
              view.focus();
            }}
            title="Insert column right"
          >
            <Plus size={11} />
            <span>Col</span>
          </button>
          <span className="table-bar-sep" />
          {(
            [
              { act: 'align-left' as TableActionKind, align: 'left', icon: <AlignLeft size={11} />, label: 'Align left' },
              { act: 'align-center' as TableActionKind, align: 'center', icon: <AlignCenter size={11} />, label: 'Align center' },
              { act: 'align-right' as TableActionKind, align: 'right', icon: <AlignRight size={11} />, label: 'Align right' },
            ]
          ).map((item) => (
            <button
              key={item.act}
              type="button"
              className={`table-bar-btn icon-only ${activeTable.alignments[activeTable.cursorColIndex] === item.align ? 'is-active' : ''}`}
              title={item.label}
              aria-label={item.label}
              onClick={() => {
                const view = viewRef.current;
                if (!view) return;
                const res = applyPipeTableAction(activeTable, item.act);
                if (!res) return;
                const startPos = view.state.doc.line(res.startLine).from;
                const endPos = view.state.doc.line(res.endLine).to;
                view.dispatch({
                  changes: { from: startPos, to: endPos, insert: res.replacementText },
                  userEvent: 'input',
                });
                view.focus();
              }}
            >
              {item.icon}
            </button>
          ))}
          <span className="table-bar-sep" />
          <button
            type="button"
            className="table-bar-btn"
            onClick={() => {
              const view = viewRef.current;
              if (!view) return;
              const res = applyPipeTableAction(activeTable, 'format');
              if (!res) return;
              const startPos = view.state.doc.line(res.startLine).from;
              const endPos = view.state.doc.line(res.endLine).to;
              view.dispatch({
                changes: { from: startPos, to: endPos, insert: res.replacementText },
                userEvent: 'input',
              });
              view.focus();
            }}
            title="Auto-align pipe widths"
          >
            Format
          </button>
          {activeTable.cursorRowKind === 'body' && (
            <button
              type="button"
              className="table-bar-btn is-danger"
              onClick={() => {
                const view = viewRef.current;
                if (!view) return;
                const res = applyPipeTableAction(activeTable, 'delete-row');
                if (!res) return;
                const startPos = view.state.doc.line(res.startLine).from;
                const endPos = view.state.doc.line(res.endLine).to;
                view.dispatch({
                  changes: { from: startPos, to: endPos, insert: res.replacementText },
                  userEvent: 'input',
                });
                view.focus();
              }}
              title="Delete current row"
            >
              <Trash2 size={11} />
              <span>Row</span>
            </button>
          )}
          {activeTable.colCount > 1 && (
            <button
              type="button"
              className="table-bar-btn is-danger"
              onClick={() => {
                const view = viewRef.current;
                if (!view) return;
                const res = applyPipeTableAction(activeTable, 'delete-col');
                if (!res) return;
                const startPos = view.state.doc.line(res.startLine).from;
                const endPos = view.state.doc.line(res.endLine).to;
                view.dispatch({
                  changes: { from: startPos, to: endPos, insert: res.replacementText },
                  userEvent: 'input',
                });
                view.focus();
              }}
              title="Delete current column"
            >
              <Trash2 size={11} />
              <span>Col</span>
            </button>
          )}
        </div>
      )}

      {/* Optional Inline Canvas AI Trigger (/ai or +++) */}
      {inlineAiOpen && !pendingDiff && !isSecondaryPane && onInlineAiPrompt && (
        <form
          className="inline-ai-bar"
          role="dialog"
          aria-label="Inline AI Co-Editor"
          onSubmit={(e) => {
            e.preventDefault();
            const prompt = inlineAiPrompt.trim();
            const view = viewRef.current;
            if (view && inlineAiLine && inlineAiLine <= view.state.doc.lines) {
              const lineObj = view.state.doc.line(inlineAiLine);
              if (lineObj.text.trim() === '/ai' || lineObj.text.trim() === '+++') {
                view.dispatch({
                  changes: { from: lineObj.from, to: lineObj.to, insert: '' },
                  userEvent: 'input',
                });
              }
            }
            setInlineAiOpen(false);
            setInlineAiLine(null);
            setInlineAiPrompt('');
            if (prompt) {
              onInlineAiPrompt(prompt);
            } else {
              viewRef.current?.focus();
            }
          }}
        >
          <Sparkles size={13} className="inline-ai-icon" />
          <input
            autoFocus
            type="text"
            className="inline-ai-input"
            value={inlineAiPrompt}
            onChange={(e) => setInlineAiPrompt(e.target.value)}
            placeholder="Ask Co-Editor to draft, continue, or tighten here… (Enter)"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setInlineAiOpen(false);
                setInlineAiLine(null);
                setInlineAiPrompt('');
                viewRef.current?.focus();
              }
            }}
          />
          <button
            type="submit"
            className="btn btn-primary"
            style={{ height: 26, padding: '0 10px', fontSize: 11.5 }}
            disabled={!inlineAiPrompt.trim() || aiBusy}
          >
            Run
          </button>
          <button
            type="button"
            className="mini-action"
            onClick={() => {
              setInlineAiOpen(false);
              setInlineAiLine(null);
              setInlineAiPrompt('');
              viewRef.current?.focus();
            }}
            aria-label="Cancel inline AI"
          >
            <X size={12} />
          </button>
        </form>
      )}

      {/* Whisper-quiet Corner Status Pill (hidden in secondary split pane) */}
      {!isSecondaryPane && !pendingDiff && (
        <div className="editor-status-bar chrome-fade">
          <button
            type="button"
            className="editor-status-pill"
            onClick={cycleStatusMetric}
            onDoubleClick={onOpenCraft}
            title={
              onOpenCraft
                ? 'Click to cycle word, time, character, and sentence counts · Double-click to open Craft & Cadence'
                : 'Click to cycle word, time, character, and sentence counts'
            }
            aria-label={`Document metrics: ${statusPrimaryLabel}. Click to cycle metric.`}
          >
            {effectiveGoalWords > 0 && (
              <svg
                className={`editor-goal-ring ${goalProgress >= 1 ? 'is-complete' : ''}`}
                width="14"
                height="14"
                viewBox="0 0 14 14"
                aria-label={`Writing goal: ${Math.round(goalProgress * 100)}% of ${effectiveGoalWords} words`}
              >
                <circle
                  className="editor-goal-ring-track"
                  cx="7"
                  cy="7"
                  r="5.5"
                  fill="none"
                  strokeWidth="1.5"
                />
                <circle
                  className="editor-goal-ring-fill"
                  cx="7"
                  cy="7"
                  r="5.5"
                  fill="none"
                  strokeWidth="1.5"
                  strokeDasharray={goalCircumference}
                  strokeDashoffset={goalCircumference * (1 - goalProgress)}
                  transform="rotate(-90 7 7)"
                />
              </svg>
            )}
            <span className="editor-status-primary">{statusPrimaryLabel}</span>
            {sessionDeltaWords !== undefined && sessionDeltaWords > 0 && (
              <span className="editor-status-delta" title="Words added this session">
                +{sessionDeltaWords.toLocaleString()} today
              </span>
            )}
            {prefs.showAuthorship && authorshipSpans.length > 0 && (
              <span
                className="authorship-swatch"
                title={`${authorshipSpans.length} AI/paste-tracked span${authorshipSpans.length === 1 ? '' : 's'}`}
              />
            )}
            {changedLines && changedLines.size > 0 && (
              <span
                className="editor-status-changed"
                title={`${changedLines.size} lines changed since baseline`}
              >
                *{changedLines.size}
              </span>
            )}
          </button>
        </div>
      )}

      {/* Optional Mode-Aware Bottom BIU Formatting Strip (Hidden in secondary split pane) */}
      {showFormatBar && !pendingDiff && !isSecondaryPane && (
        <div
          className="format-strip chrome-fade"
          id="format-strip"
          role="toolbar"
          aria-label="Text formatting"
        >
          <div className="format-strip-scroll">
            {docKind === 'markdown' && (
              <>
                <button
                  className={`fmt-btn ${activeFormats.headingLevel === 1 ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('h1')}
                  title="Heading 1 (⌘1)"
                  aria-label="Heading 1"
                  aria-pressed={activeFormats.headingLevel === 1}
                >
                  <Heading1 size={13.5} strokeWidth={1.7} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.headingLevel === 2 ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('h2')}
                  title="Heading 2 (⌘2)"
                  aria-label="Heading 2"
                  aria-pressed={activeFormats.headingLevel === 2}
                >
                  <Heading2 size={13.5} strokeWidth={1.7} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.headingLevel === 3 ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('h3')}
                  title="Heading 3 (⌘3)"
                  aria-label="Heading 3"
                  aria-pressed={activeFormats.headingLevel === 3}
                >
                  <Heading3 size={13.5} strokeWidth={1.7} />
                </button>

                <span className="fmt-sep" />

                <button
                  className={`fmt-btn ${activeFormats.bold ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('bold')}
                  title="Bold (⌘B)"
                  aria-label="Bold"
                  aria-pressed={activeFormats.bold}
                >
                  <Bold size={13} strokeWidth={2} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.italic ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('italic')}
                  title="Italic (⌘I)"
                  aria-label="Italic"
                  aria-pressed={activeFormats.italic}
                >
                  <Italic size={13} strokeWidth={1.8} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.underline ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('underline')}
                  title="Underline (⌘U)"
                  aria-label="Underline"
                  aria-pressed={activeFormats.underline}
                >
                  <Underline size={13} strokeWidth={1.8} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.strike ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('strike')}
                  title="Strikethrough (⇧⌘X)"
                  aria-label="Strikethrough"
                  aria-pressed={activeFormats.strike}
                >
                  <Strikethrough size={13} strokeWidth={1.7} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.highlight ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('highlight')}
                  title="Highlight (==text==)"
                  aria-label="Highlight"
                  aria-pressed={activeFormats.highlight}
                >
                  <Highlighter size={13} strokeWidth={1.7} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.code ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('code')}
                  title="Inline Code (⇧⌘E)"
                  aria-label="Inline Code"
                  aria-pressed={activeFormats.code}
                >
                  <Code size={13} strokeWidth={1.7} />
                </button>
                <button
                  className="fmt-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('link')}
                  title="Link (⌘K on selection or ⇧⌘K)"
                  aria-label="Insert Link"
                  aria-pressed={false}
                >
                  <Link2 size={13} strokeWidth={1.7} />
                </button>

                <span className="fmt-sep" />

                <button
                  className={`fmt-btn ${activeFormats.bulletList ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('bullet-list')}
                  title="Bullet List (⇧⌘8)"
                  aria-label="Bullet List"
                  aria-pressed={activeFormats.bulletList}
                >
                  <List size={13.5} strokeWidth={1.7} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.numberedList ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('numbered-list')}
                  title="Numbered List (⇧⌘7)"
                  aria-label="Numbered List"
                  aria-pressed={activeFormats.numberedList}
                >
                  <ListOrdered size={13.5} strokeWidth={1.7} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.checklist ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('checklist')}
                  title="Checklist (- [ ])"
                  aria-label="Checklist"
                  aria-pressed={activeFormats.checklist}
                >
                  <CheckSquare size={13} strokeWidth={1.7} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.quote ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('quote')}
                  title="Blockquote (⇧⌘.)"
                  aria-label="Blockquote"
                  aria-pressed={activeFormats.quote}
                >
                  <Quote size={12.5} strokeWidth={1.7} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.callout ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('callout')}
                  title="Callout (> [!NOTE])"
                  aria-label="Callout"
                  aria-pressed={activeFormats.callout}
                >
                  <MessageSquareWarning size={13} strokeWidth={1.7} />
                </button>
                <button
                  className="fmt-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('code-block')}
                  title="Fenced Code Block"
                  aria-label="Code Block"
                  aria-pressed={false}
                >
                  <Code2 size={13} strokeWidth={1.7} />
                </button>
                <button
                  className="fmt-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('table')}
                  title="Insert Table"
                  aria-label="Insert Table"
                  aria-pressed={false}
                >
                  <Table2 size={13} strokeWidth={1.7} />
                </button>
                <button
                  className="fmt-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('divider')}
                  title="Horizontal Rule"
                  aria-label="Horizontal Rule"
                  aria-pressed={false}
                >
                  <Minus size={13} strokeWidth={1.7} />
                </button>

                <span className="fmt-sep" />

                <button
                  className={`fmt-btn ${activeFormats.align === 'left' ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('align-left')}
                  title="Align Left"
                  aria-label="Align Left"
                  aria-pressed={activeFormats.align === 'left'}
                >
                  <AlignLeft size={13} strokeWidth={1.7} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.align === 'center' ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('align-center')}
                  title="Align Center"
                  aria-label="Align Center"
                  aria-pressed={activeFormats.align === 'center'}
                >
                  <AlignCenter size={13} strokeWidth={1.7} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.align === 'right' ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('align-right')}
                  title="Align Right"
                  aria-label="Align Right"
                  aria-pressed={activeFormats.align === 'right'}
                >
                  <AlignRight size={13} strokeWidth={1.7} />
                </button>
                <button
                  className="fmt-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('clear-format')}
                  title="Clear Formatting"
                  aria-label="Clear Formatting"
                  aria-pressed={false}
                >
                  <RemoveFormatting size={13} strokeWidth={1.7} />
                </button>
              </>
            )}

            {docKind === 'fountain' && (
              <>
                <button
                  className="fmt-btn fmt-text-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('ft-scene')}
                  title="Scene Heading (⌘1)"
                  aria-label="Insert Scene Heading"
                  aria-pressed={false}
                >
                  INT./EXT.
                </button>
                <button
                  className="fmt-btn fmt-text-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('ft-character')}
                  title="Character Cue (⌘2)"
                  aria-label="Insert Character Cue"
                  aria-pressed={false}
                >
                  Character
                </button>
                <button
                  className="fmt-btn fmt-text-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('ft-parenthetical')}
                  title="Parenthetical (⌘3)"
                  aria-label="Insert Parenthetical"
                  aria-pressed={false}
                >
                  (Paren)
                </button>
                <button
                  className="fmt-btn fmt-text-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('ft-transition')}
                  title="Transition"
                  aria-label="Insert Transition"
                  aria-pressed={false}
                >
                  CUT TO:
                </button>
                <button
                  className="fmt-btn fmt-text-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('ft-note')}
                  title="Script Note [[...]]"
                  aria-label="Insert Script Note"
                  aria-pressed={false}
                >
                  [[Note]]
                </button>

                <span className="fmt-sep" />

                <button
                  className={`fmt-btn ${activeFormats.bold ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('bold')}
                  title="Bold (⌘B)"
                  aria-label="Bold"
                  aria-pressed={activeFormats.bold}
                >
                  <Bold size={13} strokeWidth={2} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.italic ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('italic')}
                  title="Italic (⌘I)"
                  aria-label="Italic"
                  aria-pressed={activeFormats.italic}
                >
                  <Italic size={13} strokeWidth={1.8} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.underline ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('underline')}
                  title="Underline (⌘U)"
                  aria-label="Underline"
                  aria-pressed={activeFormats.underline}
                >
                  <Underline size={13} strokeWidth={1.8} />
                </button>
              </>
            )}

            {docKind === 'av' && (
              <>
                <button
                  className="fmt-btn fmt-text-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('av-beat')}
                  title="New Beat Section"
                  aria-label="Insert Beat Section"
                  aria-pressed={false}
                >
                  ## Beat
                </button>
                <button
                  className="fmt-btn fmt-text-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('av-visual')}
                  title="Insert Visual Cue"
                  aria-label="Insert Visual Cue"
                  aria-pressed={false}
                >
                  [VISUAL]
                </button>
                <button
                  className="fmt-btn fmt-text-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('av-broll')}
                  title="Insert B-Roll Cue"
                  aria-label="Insert B-Roll Cue"
                  aria-pressed={false}
                >
                  [B-ROLL]
                </button>
                <button
                  className="fmt-btn fmt-text-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('av-sfx')}
                  title="Insert Sound Effect Cue"
                  aria-label="Insert Sound Effect Cue"
                  aria-pressed={false}
                >
                  [SFX]
                </button>
                <button
                  className="fmt-btn fmt-text-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('av-gfx')}
                  title="Insert Graphic Cue"
                  aria-label="Insert Graphic Cue"
                  aria-pressed={false}
                >
                  [GFX]
                </button>

                <span className="fmt-sep" />

                <button
                  className={`fmt-btn ${activeFormats.bold ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('bold')}
                  title="Bold (⌘B)"
                  aria-label="Bold"
                  aria-pressed={activeFormats.bold}
                >
                  <Bold size={13} strokeWidth={2} />
                </button>
                <button
                  className={`fmt-btn ${activeFormats.italic ? 'is-active' : ''}`}
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('italic')}
                  title="Italic (⌘I)"
                  aria-label="Italic"
                  aria-pressed={activeFormats.italic}
                >
                  <Italic size={13} strokeWidth={1.8} />
                </button>
                <button
                  className="fmt-btn"
                  onMouseDown={keepEditorFocus}
                  onClick={() => runFormat('bullet-list')}
                  title="Bullet List (⇧⌘8)"
                  aria-label="Bullet List"
                  aria-pressed={false}
                >
                  <List size={13.5} strokeWidth={1.7} />
                </button>
              </>
            )}
          </div>

          <button
            className="fmt-close-btn"
            onMouseDown={keepEditorFocus}
            onClick={onCloseFormatBar}
            title="Hide Formatting Bar"
            aria-label="Hide Formatting Bar"
          >
            <X size={12.5} />
          </button>
        </div>
      )}
    </main>
  );
}

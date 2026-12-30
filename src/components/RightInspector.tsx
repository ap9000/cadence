import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  Copy,
  CornerDownRight,
  Edit3,
  Film,
  GripVertical,
  Link2,
  ListChecks,
  ListTree,
  MessageSquareText,
  Pin,
  Plus,
  RotateCcw,
  Scissors,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  Target,
  Trash2,
  Users,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AIProviderSettings,
  AiUsage,
  AppPreferences,
  CadenceStats,
  CustomCheck,
  DocKind,
  DocMeta,
  EditorialActionId,
  MarginComment,
  MarginNote,
  OutlineItem,
  PosToggles,
  ShelfItem,
  StyleIssue,
  StyleIssueCategory,
  VoiceProfile,
  WorkspaceDocument,
} from '../types';
import {
  isAIProviderReady,
  PROVIDER_CATALOG,
  type FeedbackRevisionResult,
  type RevisionScope,
} from '../services/aiClient';
import { computeWordDiff } from '../services/diffEngine';
import type { UnlinkedMentionItem } from '../services/pkmEngine';
import {
  analyzeAvPacing,
  extractAvAssets,
  formatAvAssetsCsv,
  formatAvAssetsMarkdown,
  formatDuration,
  getAvCueSpec,
  parseAvScript,
} from '../services/avScript';
import {
  analyzeFountainScript,
  parseFountain,
  type CharacterGender,
} from '../services/fountain';
import { DEFAULT_POS_TOGGLES, type PosCategory } from '../services/posTagger';

export type InspectorTab = 'ai' | 'outline' | 'craft';

export interface BacklinkItem {
  path: string;
  title: string;
  excerpt: string;
}

export interface RightInspectorProps {
  docKind: DocKind;
  outline: OutlineItem[];
  stats: CadenceStats;
  styleIssues: StyleIssue[];
  voices: VoiceProfile[];
  activeVoiceId?: string;
  pinnedContextDocs: WorkspaceDocument[];
  aiSettings: AIProviderSettings;
  hasSelection: boolean;
  aiBusy: boolean;
  aiError: string | null;
  marginNotes: MarginNote[];
  onSelectVoice: (voiceId: string) => void;
  onOpenVoiceStudio: () => void;
  onOpenSettings: () => void;
  onRunEditorial: (action: EditorialActionId, customPrompt?: string) => void;
  onJumpToLine: (line: number) => void;
  onUnpinContext: (path: string) => void;
  // Upgraded optional props (100% backwards-compatible)
  activeTab?: InspectorTab;
  onTabChange?: (tab: InspectorTab) => void;
  content?: string;
  prefs?: AppPreferences;
  onUpdatePrefs?: (patch: Partial<AppPreferences>) => void;
  docMeta?: DocMeta;
  onUpdateDocMeta?: (patch: Partial<DocMeta>) => void;
  isRemoteMode?: boolean;
  streamingPreview?: string;
  onCancelAi?: () => void;
  lastAiUsage?: AiUsage | null;
  customChecks?: CustomCheck[];
  onRunCustomCheck?: (check: CustomCheck) => void;
  onSaveCustomCheck?: (check: CustomCheck) => void;
  onDeleteCustomCheck?: (checkId: string) => void;
  marginComments?: MarginComment[];
  onJumpToQuote?: (quote: string, lineHint?: number) => void;
  onReplyMarginComment?: (commentId: string, body: string) => void;
  onResolveMarginComment?: (commentId: string) => void;
  activeLine?: number;
  onReorderSection?: (fromLine: number, toLine: number) => void;
  shelfItems?: ShelfItem[];
  onInsertShelfItem?: (item: ShelfItem) => void;
  onRemoveShelfItem?: (itemId: string) => void;
  backlinks?: BacklinkItem[];
  unlinkedMentions?: UnlinkedMentionItem[];
  onLinkUnlinkedMention?: (mention: UnlinkedMentionItem) => void;
  onSelectDoc?: (path: string) => void;
  spotlightCharacter?: string | null;
  onSpotlightCharacter?: (character: string | null) => void;
  onGlobalRenameCharacter?: (
    oldName: string,
    newName: string,
    includeActionMentions: boolean
  ) => void;
  onToggleAssetCheck?: (assetId: string) => void;
  onDismissMarginNote?: (noteId: string) => void;
  onReviseFromFeedback?: (params: {
    quote: string;
    noteBody: string;
    scope: RevisionScope;
    steer?: string;
    lineHint?: number;
  }) => Promise<FeedbackRevisionResult>;
  onApplyFeedbackRevision?: (
    revision: FeedbackRevisionResult,
    dismissTarget?: { kind: 'note' | 'comment'; id: string }
  ) => void;
}

const INSPECTOR_WIDTH_KEY = 'cadence.v1.inspectorWidth';
const DEFAULT_INSPECTOR_WIDTH = 340;
const MIN_INSPECTOR_WIDTH = 280;
const MAX_INSPECTOR_WIDTH = 560;

function loadInspectorWidth(): number {
  try {
    const raw = Number(window.localStorage.getItem(INSPECTOR_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= MIN_INSPECTOR_WIDTH && raw <= MAX_INSPECTOR_WIDTH) {
      return raw;
    }
  } catch {
    // ignore storage failures
  }
  return DEFAULT_INSPECTOR_WIDTH;
}

const REVISION_SCOPES: { id: RevisionScope; label: string }[] = [
  { id: 'phrase', label: 'Phrase' },
  { id: 'sentence', label: 'Sentence' },
  { id: 'paragraph', label: 'Paragraph' },
];

const DEFAULT_CUSTOM_CHECKS: CustomCheck[] = [
  {
    id: 'builtin-cliches',
    name: 'Clichés & Filler',
    instruction:
      'Flag clichés, hedge phrases, throat-clearing openings, and weak intensifiers. Quote the exact line and suggest a sharper cut.',
    builtIn: true,
  },
  {
    id: 'builtin-brevity',
    name: 'Brevity & Rhythm',
    instruction:
      'Identify bloated passages, repetitive sentence cadences, and lines that can say more in fewer words without losing voice.',
    builtIn: true,
  },
  {
    id: 'builtin-logic',
    name: 'Logical Gaps',
    instruction:
      'Check for unsupported leaps, missing transitions, contradictions, or unclear motivation across the draft.',
    builtIn: true,
  },
];

const POS_CHIPS: { key: PosCategory; label: string; className: string }[] = [
  { key: 'noun', label: 'Nouns', className: 'syn-noun' },
  { key: 'verb', label: 'Verbs', className: 'syn-verb' },
  { key: 'adj', label: 'Adj', className: 'syn-adj' },
  { key: 'adv', label: 'Adv', className: 'syn-adv' },
  { key: 'conj', label: 'Conj', className: 'syn-conj' },
  { key: 'prep', label: 'Prep', className: 'syn-prep' },
];

const ISSUE_CATEGORY_LABELS: Record<StyleIssueCategory, string> = {
  filler: 'Filler',
  cliche: 'Cliché',
  adverb: 'Adverb',
  passive: 'Passive',
  'long-sentence': 'Long',
  repetition: 'Repetition',
  breath: 'Breath',
  'visual-drought': 'Drought',
  'hook-length': 'Hook',
};

const GENDER_CYCLE: CharacterGender[] = ['U', 'F', 'M', 'NB'];

function formatTokens(n?: number): string {
  if (!n || n <= 0) return '0';
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function parseRuntimeInput(raw: string): number {
  const s = raw.trim().toLowerCase();
  if (!s) return 0;
  const colonMatch = s.match(/^(\d+):(\d{1,2})$/);
  if (colonMatch) {
    return parseInt(colonMatch[1], 10) * 60 + parseInt(colonMatch[2], 10);
  }
  const secMatch = s.match(/^(\d+)\s*s(?:ec)?$/);
  if (secMatch) return parseInt(secMatch[1], 10);
  const minMatch = s.match(/^(\d+(?:\.\d+)?)\s*m(?:in)?$/);
  if (minMatch) return Math.round(parseFloat(minMatch[1]) * 60);
  const num = parseFloat(s);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return num <= 90 ? Math.round(num * 60) : Math.round(num);
}

interface RibbonSegment {
  id: string;
  label: string;
  line: number;
  weight: number;
  pct: number;
  metaText: string;
}

export function RightInspector({
  docKind,
  outline,
  stats,
  styleIssues,
  voices,
  activeVoiceId,
  pinnedContextDocs,
  aiSettings,
  hasSelection,
  aiBusy,
  aiError,
  marginNotes,
  onSelectVoice,
  onOpenVoiceStudio,
  onOpenSettings,
  onRunEditorial,
  onJumpToLine,
  onUnpinContext,
  activeTab,
  onTabChange,
  content = '',
  prefs,
  onUpdatePrefs,
  docMeta,
  onUpdateDocMeta,
  isRemoteMode = false,
  onCancelAi,
  lastAiUsage,
  customChecks,
  onRunCustomCheck,
  onSaveCustomCheck,
  onDeleteCustomCheck,
  marginComments,
  onJumpToQuote,
  onReplyMarginComment,
  onResolveMarginComment,
  activeLine,
  onReorderSection,
  shelfItems,
  onInsertShelfItem,
  onRemoveShelfItem,
  backlinks,
  unlinkedMentions,
  onLinkUnlinkedMention,
  onSelectDoc,
  spotlightCharacter = null,
  onSpotlightCharacter,
  onGlobalRenameCharacter,
  onToggleAssetCheck,
  onDismissMarginNote,
  onReviseFromFeedback,
  onApplyFeedbackRevision,
}: RightInspectorProps) {
  const [localTab, setLocalTab] = useState<InspectorTab>('ai');
  const tab = activeTab ?? localTab;
  const selectTab = (next: InspectorTab) => {
    setLocalTab(next);
    onTabChange?.(next);
  };

  // Resizable inspector rail (280px–560px, persisted)
  const [panelWidth, setPanelWidth] = useState<number>(() => loadInspectorWidth());
  const [isResizing, setIsResizing] = useState(false);
  const resizeStartRef = useRef<{ x: number; width: number } | null>(null);

  useEffect(() => {
    if (!isResizing) return;
    const onMove = (e: MouseEvent) => {
      const start = resizeStartRef.current;
      if (!start) return;
      const delta = start.x - e.clientX;
      const next = Math.max(
        MIN_INSPECTOR_WIDTH,
        Math.min(MAX_INSPECTOR_WIDTH, Math.round(start.width + delta))
      );
      setPanelWidth(next);
    };
    const onUp = () => {
      setIsResizing(false);
      resizeStartRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizing]);

  useEffect(() => {
    if (isResizing) return;
    try {
      window.localStorage.setItem(INSPECTOR_WIDTH_KEY, String(panelWidth));
    } catch {
      // ignore storage failures
    }
  }, [panelWidth, isResizing]);

  // Co-Editor state
  const [customInstruction, setCustomInstruction] = useState('');
  const [showChecksMenu, setShowChecksMenu] = useState(false);
  const [localChecks, setLocalChecks] = useState<CustomCheck[]>([]);
  const [creatingCheck, setCreatingCheck] = useState(false);
  const [newCheckName, setNewCheckName] = useState('');
  const [newCheckInstruction, setNewCheckInstruction] = useState('');
  const [replyingId, setReplyingId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [showResolvedComments, setShowResolvedComments] = useState(false);

  // Per-feedback-card targeted revision state (Phrase | Sentence | Paragraph + optional steer)
  const [cardScopes, setCardScopes] = useState<Record<string, RevisionScope>>({});
  const [cardSteerOpen, setCardSteerOpen] = useState<Record<string, boolean>>({});
  const [cardSteerDrafts, setCardSteerDrafts] = useState<Record<string, string>>({});
  const [cardRevisingId, setCardRevisingId] = useState<string | null>(null);
  const [cardRevisions, setCardRevisions] = useState<Record<string, FeedbackRevisionResult>>({});
  const [cardRevisionErrors, setCardRevisionErrors] = useState<Record<string, string>>({});
  const [dismissedLocalNotes, setDismissedLocalNotes] = useState<Record<string, boolean>>({});

  // Outline & Shelf state
  const [dragFromLine, setDragFromLine] = useState<number | null>(null);
  const [dragOverLine, setDragOverLine] = useState<number | null>(null);
  const [shelfOpen, setShelfOpen] = useState(true);
  const [copiedShelfId, setCopiedShelfId] = useState<string | null>(null);

  // Craft state
  const [issueCategoryFilter, setIssueCategoryFilter] = useState<StyleIssueCategory | 'all'>('all');
  const [showAllIssues, setShowAllIssues] = useState(false);
  const [goalEditing, setGoalEditing] = useState(false);
  const [goalDraft, setGoalDraft] = useState('');

  // Fountain character rename state
  const [renamingChar, setRenamingChar] = useState<string | null>(null);
  const [renameCharTo, setRenameCharTo] = useState('');
  const [renameIncludeMentions, setRenameIncludeMentions] = useState(true);

  // AV script runtime budget & copy state
  const [runtimeEditing, setRuntimeEditing] = useState(false);
  const [runtimeDraft, setRuntimeDraft] = useState('');
  const [copiedAssetFormat, setCopiedAssetFormat] = useState<'md' | 'csv' | null>(null);
  const [localCheckedAssets, setLocalCheckedAssets] = useState<Record<string, boolean>>({});

  const activeVoice = voices.find((v) => v.id === activeVoiceId) || voices[0];
  const provider = aiSettings.activeProvider;
  const providerReady = isAIProviderReady(aiSettings);

  const effectiveChecks = useMemo(() => {
    if (customChecks && customChecks.length > 0) return customChecks;
    return [...DEFAULT_CUSTOM_CHECKS, ...localChecks];
  }, [customChecks, localChecks]);

  const effectiveComments = useMemo(
    () => marginComments ?? docMeta?.marginComments ?? [],
    [marginComments, docMeta?.marginComments]
  );
  const unresolvedComments = useMemo(
    () => effectiveComments.filter((c) => !c.resolved),
    [effectiveComments]
  );
  const resolvedComments = useMemo(
    () => effectiveComments.filter((c) => Boolean(c.resolved)),
    [effectiveComments]
  );

  const effectiveShelf = shelfItems ?? docMeta?.shelf ?? [];

  // Fountain & AV analytics (memoized only when active kind & content provided)
  const fountainAnalytics = useMemo(() => {
    if (docKind !== 'fountain' || !content) return null;
    const parsed = parseFountain(content);
    return analyzeFountainScript(parsed, docMeta?.characterGenders);
  }, [docKind, content, docMeta?.characterGenders]);

  const targetRuntimeSec = docMeta?.targetRuntimeSec ?? prefs?.targetRuntimeSec ?? 0;

  const avBundle = useMemo(() => {
    if (docKind !== 'av' || !content) return null;
    const wpm = prefs?.speakingWpm ?? 145;
    const parsed = parseAvScript(content, wpm);
    const pacing = analyzeAvPacing(parsed, wpm, targetRuntimeSec > 0 ? targetRuntimeSec : undefined);
    const assets = extractAvAssets(parsed);
    return { parsed, pacing, assets };
  }, [docKind, content, prefs?.speakingWpm, targetRuntimeSec]);

  // Checked AV assets set
  const checkedAssetSet = useMemo(() => {
    const set = new Set<string>(docMeta?.checkedAssets || []);
    for (const [id, val] of Object.entries(localCheckedAssets)) {
      if (val) set.add(id);
      else set.delete(id);
    }
    return set;
  }, [docMeta?.checkedAssets, localCheckedAssets]);

  // Active outline item based on cursor line
  const activeOutlineId = useMemo(() => {
    if (!activeLine || outline.length === 0) return null;
    let found: OutlineItem | null = null;
    for (const item of outline) {
      if (item.line <= activeLine) {
        found = item;
      } else {
        break;
      }
    }
    return found?.id ?? null;
  }, [activeLine, outline]);

  // Proportional Timeline Ribbon segments
  const ribbonSegments = useMemo<RibbonSegment[]>(() => {
    if (docKind === 'av' && avBundle && avBundle.pacing.beatProportions.length > 0) {
      return avBundle.pacing.beatProportions.map((b) => ({
        id: b.beatId,
        label: b.cleanLabel || b.label,
        line: b.line,
        weight: Math.max(1, b.durationSec || b.wordCount),
        pct: Math.round(b.proportionPct),
        metaText: `${formatDuration(b.durationSec)} (${Math.round(b.proportionPct)}%)`,
      }));
    }

    if (docKind === 'fountain' && fountainAnalytics && fountainAnalytics.scenes.length > 0) {
      return fountainAnalytics.scenes.map((sc) => ({
        id: `scene-${sc.index}-${sc.line}`,
        label: sc.heading,
        line: sc.line,
        weight: Math.max(1, sc.estimatedLines),
        pct: Math.round(sc.proportionPct),
        metaText: `${sc.estimatedPages}p (${Math.round(sc.proportionPct)}%)`,
      }));
    }

    if (outline.length === 0) return [];
    const lines = content ? content.split('\n') : [];
    const rawSegments = outline.map((item, idx) => {
      const startIdx = Math.max(0, item.line - 1);
      const endIdx = idx + 1 < outline.length ? Math.max(startIdx + 1, outline[idx + 1].line - 1) : lines.length;
      let words = 0;
      if (lines.length > 0) {
        const slice = lines.slice(startIdx, endIdx).join(' ').trim();
        words = slice ? slice.split(/\s+/).filter(Boolean).length : 0;
      }
      return { item, weight: Math.max(1, words || endIdx - startIdx), words };
    });

    const totalWeight = rawSegments.reduce((s, r) => s + r.weight, 0) || 1;
    return rawSegments.map((r) => {
      const pct = Math.round((r.weight / totalWeight) * 100);
      return {
        id: r.item.id,
        label: r.item.label,
        line: r.item.line,
        weight: r.weight,
        pct,
        metaText: r.words > 0 ? `${r.words}w (${pct}%)` : `${pct}%`,
      };
    });
  }, [docKind, avBundle, fountainAnalytics, outline, content]);

  // Style flags category counts & filtering
  const styleCheckEnabled = prefs ? prefs.styleCheck : true;
  const syntaxHighlightEnabled = prefs ? prefs.syntaxHighlight : false;
  const posToggles: PosToggles = prefs?.posToggles ?? DEFAULT_POS_TOGGLES;

  const issueCategoryCounts = useMemo(() => {
    const map = new Map<StyleIssueCategory, number>();
    for (const iss of styleIssues) {
      map.set(iss.category, (map.get(iss.category) || 0) + 1);
    }
    return map;
  }, [styleIssues]);

  const filteredIssues = useMemo(() => {
    if (issueCategoryFilter === 'all') return styleIssues;
    return styleIssues.filter((i) => i.category === issueCategoryFilter);
  }, [styleIssues, issueCategoryFilter]);

  const visibleIssues = showAllIssues ? filteredIssues : filteredIssues.slice(0, 30);

  // Writing goal calculation
  const goalWords = docMeta?.goalWords ?? prefs?.writingGoalWords ?? 0;
  const goalPct = goalWords > 0 ? Math.min(100, Math.round((stats.words / goalWords) * 100)) : 0;

  // Handlers
  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customInstruction.trim() || aiBusy) return;
    onRunEditorial('custom', customInstruction.trim());
    setCustomInstruction('');
  };

  const handleCreateCheck = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newCheckName.trim();
    const instruction = newCheckInstruction.trim();
    if (!name || !instruction) return;
    const check: CustomCheck = {
      id: `check-${Date.now()}`,
      name,
      instruction,
      builtIn: false,
    };
    if (onSaveCustomCheck) {
      onSaveCustomCheck(check);
    } else {
      setLocalChecks((prev) => [...prev, check]);
    }
    setNewCheckName('');
    setNewCheckInstruction('');
    setCreatingCheck(false);
  };

  const handleRunCheck = (check: CustomCheck) => {
    if (aiBusy) return;
    if (onRunCustomCheck) {
      onRunCustomCheck(check);
    } else {
      onRunEditorial('critique', check.instruction);
    }
  };

  const handleJumpComment = (quote: string, lineHint?: number) => {
    if (onJumpToQuote) {
      onJumpToQuote(quote, lineHint);
    } else if (lineHint) {
      onJumpToLine(lineHint);
    }
  };

  const handleSubmitReply = (commentId: string, e: React.FormEvent) => {
    e.preventDefault();
    const body = replyDraft.trim();
    if (!body) return;
    onReplyMarginComment?.(commentId, body);
    setReplyDraft('');
    setReplyingId(null);
  };

  const handleCopyShelf = async (item: ShelfItem) => {
    try {
      await navigator.clipboard.writeText(item.text);
      setCopiedShelfId(item.id);
      setTimeout(() => setCopiedShelfId((cur) => (cur === item.id ? null : cur)), 1400);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleRemoveShelf = (itemId: string) => {
    if (onRemoveShelfItem) {
      onRemoveShelfItem(itemId);
    } else if (onUpdateDocMeta && docMeta?.shelf) {
      onUpdateDocMeta({ shelf: docMeta.shelf.filter((i) => i.id !== itemId) });
    }
  };

  const handleTogglePos = (key: PosCategory) => {
    if (!onUpdatePrefs) return;
    const nextVal = !posToggles[key];
    const nextToggles: PosToggles = { ...posToggles, [key]: nextVal };
    const patch: Partial<AppPreferences> = { posToggles: nextToggles };
    if (nextVal && !syntaxHighlightEnabled) {
      patch.syntaxHighlight = true;
    }
    onUpdatePrefs(patch);
  };

  const handleGoalSave = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Math.max(0, Math.round(Number(goalDraft.replace(/[^0-9]/g, '')) || 0));
    if (onUpdateDocMeta) {
      onUpdateDocMeta({ goalWords: parsed || undefined });
    } else if (onUpdatePrefs) {
      onUpdatePrefs({ writingGoalWords: parsed || undefined });
    }
    setGoalEditing(false);
  };

  const handleCycleCharacterGender = (charName: string, current: CharacterGender) => {
    if (!onUpdateDocMeta) return;
    const idx = GENDER_CYCLE.indexOf(current);
    const next = GENDER_CYCLE[(idx + 1) % GENDER_CYCLE.length];
    const nextMap: Record<string, CharacterGender> = { ...(docMeta?.characterGenders || {}) };
    if (next === 'U') {
      delete nextMap[charName];
    } else {
      nextMap[charName] = next;
    }
    onUpdateDocMeta({ characterGenders: nextMap });
  };

  const handleApplyCharRename = (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingChar || !renameCharTo.trim()) return;
    onGlobalRenameCharacter?.(renamingChar, renameCharTo.trim(), renameIncludeMentions);
    setRenamingChar(null);
    setRenameCharTo('');
  };

  const handleRuntimeSave = (e: React.FormEvent) => {
    e.preventDefault();
    const sec = parseRuntimeInput(runtimeDraft);
    if (onUpdateDocMeta) {
      onUpdateDocMeta({ targetRuntimeSec: sec || undefined });
    } else if (onUpdatePrefs) {
      onUpdatePrefs({ targetRuntimeSec: sec || undefined });
    }
    setRuntimeEditing(false);
  };

  const handleToggleAsset = (assetId: string) => {
    if (onToggleAssetCheck) {
      onToggleAssetCheck(assetId);
      return;
    }
    const nextChecked = !checkedAssetSet.has(assetId);
    if (onUpdateDocMeta) {
      const nextList = new Set(docMeta?.checkedAssets || []);
      if (nextChecked) nextList.add(assetId);
      else nextList.delete(assetId);
      onUpdateDocMeta({ checkedAssets: Array.from(nextList) });
    } else {
      setLocalCheckedAssets((prev) => ({ ...prev, [assetId]: nextChecked }));
    }
  };

  const handleCopyAssets = async (format: 'md' | 'csv') => {
    if (!avBundle) return;
    const payload =
      format === 'md'
        ? formatAvAssetsMarkdown(avBundle.assets, checkedAssetSet)
        : formatAvAssetsCsv(avBundle.assets);
    try {
      await navigator.clipboard.writeText(payload);
      setCopiedAssetFormat(format);
      setTimeout(() => setCopiedAssetFormat((cur) => (cur === format ? null : cur)), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  const visibleMarginNotes = useMemo(
    () => marginNotes.filter((n) => !dismissedLocalNotes[n.id]),
    [marginNotes, dismissedLocalNotes]
  );

  const handleRequestCardRevision = async (
    cardId: string,
    quote: string,
    noteBody: string,
    lineHint?: number,
    overrideScope?: RevisionScope
  ) => {
    if (!onReviseFromFeedback || cardRevisingId) return;
    const scope = overrideScope ?? cardScopes[cardId] ?? 'sentence';
    if (overrideScope) {
      setCardScopes((prev) => ({ ...prev, [cardId]: overrideScope }));
    }
    setCardRevisingId(cardId);
    setCardRevisionErrors((prev) => {
      const next = { ...prev };
      delete next[cardId];
      return next;
    });
    try {
      const result = await onReviseFromFeedback({
        quote,
        noteBody,
        scope,
        steer: cardSteerDrafts[cardId]?.trim() || undefined,
        lineHint,
      });
      setCardRevisions((prev) => ({ ...prev, [cardId]: result }));
    } catch (err) {
      setCardRevisionErrors((prev) => ({
        ...prev,
        [cardId]: err instanceof Error ? err.message : 'Could not generate revision.',
      }));
    } finally {
      setCardRevisingId((cur) => (cur === cardId ? null : cur));
    }
  };

  const handleApplyCardRevision = (
    cardId: string,
    kind: 'note' | 'comment'
  ) => {
    const rev = cardRevisions[cardId];
    if (!rev || !onApplyFeedbackRevision) return;
    onApplyFeedbackRevision(rev, { kind, id: cardId });
    setCardRevisions((prev) => {
      const next = { ...prev };
      delete next[cardId];
      return next;
    });
    setCardSteerOpen((prev) => {
      const next = { ...prev };
      delete next[cardId];
      return next;
    });
    if (kind === 'note' && !onDismissMarginNote) {
      setDismissedLocalNotes((prev) => ({ ...prev, [cardId]: true }));
    }
  };

  const handleDismissCardNote = (noteId: string) => {
    if (onDismissMarginNote) {
      onDismissMarginNote(noteId);
    } else {
      setDismissedLocalNotes((prev) => ({ ...prev, [noteId]: true }));
    }
  };

  const renderCardRevisionBox = (
    cardId: string,
    kind: 'note' | 'comment',
    quote: string,
    noteBody: string,
    lineHint?: number
  ) => {
    if (!onReviseFromFeedback || !quote.trim()) return null;
    const activeScope = cardScopes[cardId] ?? 'sentence';
    const revision = cardRevisions[cardId];
    const isRevisingThis = cardRevisingId === cardId;
    const revError = cardRevisionErrors[cardId];
    const steerVisible = Boolean(cardSteerOpen[cardId]);
    const steerText = cardSteerDrafts[cardId] || '';

    return (
      <div className="note-revise-zone">
        <div className="note-revise-bar">
          <div className="note-scope-group" role="group" aria-label="Revision scope">
            {REVISION_SCOPES.map((sc) => (
              <button
                key={sc.id}
                type="button"
                className={`note-scope-pill ${activeScope === sc.id ? 'is-active' : ''}`}
                disabled={isRevisingThis}
                onClick={() => {
                  setCardScopes((prev) => ({ ...prev, [cardId]: sc.id }));
                  if (revision && revision.scope !== sc.id) {
                    void handleRequestCardRevision(cardId, quote, noteBody, lineHint, sc.id);
                  }
                }}
                title={`Revise the ${sc.label.toLowerCase()}`}
              >
                {sc.label}
              </button>
            ))}
          </div>

          <div className="note-revise-btns">
            <button
              type="button"
              className={`note-icon-pill ${steerVisible ? 'is-active' : ''}`}
              onClick={() =>
                setCardSteerOpen((prev) => ({ ...prev, [cardId]: !prev[cardId] }))
              }
              title="Add direction before revising"
              aria-label="Steer revision"
            >
              <SlidersHorizontal size={11} strokeWidth={1.6} />
            </button>
            <button
              type="button"
              className="note-revise-btn"
              disabled={isRevisingThis || (aiBusy && !isRevisingThis)}
              onClick={() => void handleRequestCardRevision(cardId, quote, noteBody, lineHint)}
            >
              <Wand2 size={11} strokeWidth={1.7} />
              <span>
                {isRevisingThis ? 'Drafting…' : revision ? 'Retry' : 'Revise'}
              </span>
            </button>
          </div>
        </div>

        {steerVisible && (
          <form
            className="note-steer-form"
            onSubmit={(e) => {
              e.preventDefault();
              void handleRequestCardRevision(cardId, quote, noteBody, lineHint);
            }}
          >
            <input
              type="text"
              className="studio-input note-steer-input"
              placeholder="Steer… (e.g. keep 'operator', make punchier)"
              value={steerText}
              onChange={(e) =>
                setCardSteerDrafts((prev) => ({ ...prev, [cardId]: e.target.value }))
              }
              disabled={isRevisingThis}
            />
          </form>
        )}

        {revError && <div className="note-revise-error">{revError}</div>}

        {revision && (
          <div className="note-revision-preview">
            <div className="note-revision-header">
              <span className="note-revision-label">
                Suggested {revision.scope}
              </span>
            </div>
            <div className="note-revision-diff">
              {computeWordDiff(revision.originalSlice, revision.proposedSlice).map(
                (seg, idx) => (
                  <span
                    key={idx}
                    className={
                      seg.type === 'add'
                        ? 'diff-ins'
                        : seg.type === 'del'
                          ? 'diff-del'
                          : undefined
                    }
                  >
                    {seg.text}
                  </span>
                )
              )}
            </div>
            <div className="note-revision-actions">
              <button
                type="button"
                className="primary-btn note-apply-btn"
                onClick={() => handleApplyCardRevision(cardId, kind)}
              >
                <Check size={12} strokeWidth={2} />
                <span>Apply</span>
              </button>
              <button
                type="button"
                className="secondary-btn note-secondary-btn"
                disabled={isRevisingThis}
                onClick={() => void handleRequestCardRevision(cardId, quote, noteBody, lineHint)}
                title="Generate another option"
              >
                <RotateCcw size={11} />
                <span>Retry</span>
              </button>
              <button
                type="button"
                className="text-link-btn"
                onClick={() =>
                  setCardRevisions((prev) => {
                    const next = { ...prev };
                    delete next[cardId];
                    return next;
                  })
                }
              >
                Discard
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const craftTabBadge =
    styleCheckEnabled && styleIssues.length > 0 ? ` · ${styleIssues.length}` : '';

  const totalActiveFeedback = unresolvedComments.length + visibleMarginNotes.length;
  const aiTabBadge = totalActiveFeedback > 0 ? ` · ${totalActiveFeedback}` : '';

  const hasGenderTags = Boolean(
    fountainAnalytics &&
      (fountainAnalytics.genderBreakdown.F.characters > 0 ||
        fountainAnalytics.genderBreakdown.M.characters > 0 ||
        fountainAnalytics.genderBreakdown.NB.characters > 0)
  );

  return (
    <aside
      className={`inspector ${isResizing ? 'is-resizing' : ''}`}
      style={{ width: panelWidth }}
      aria-label="Studio Inspector"
    >
      <div
        className="inspector-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Studio Inspector"
        title="Drag to resize · Double-click to reset"
        onMouseDown={(e) => {
          e.preventDefault();
          resizeStartRef.current = { x: e.clientX, width: panelWidth };
          setIsResizing(true);
        }}
        onDoubleClick={() => setPanelWidth(DEFAULT_INSPECTOR_WIDTH)}
      />

      <div className="inspector-tabs">
        <button
          id="tab-inspector-ai"
          className={`inspector-tab ${tab === 'ai' ? 'is-active' : ''}`}
          onClick={() => selectTab('ai')}
        >
          <Sparkles size={12} strokeWidth={1.6} />
          <span>Co-Editor{aiTabBadge}</span>
        </button>
        <button
          id="tab-inspector-outline"
          className={`inspector-tab ${tab === 'outline' ? 'is-active' : ''}`}
          onClick={() => selectTab('outline')}
        >
          <ListTree size={12} strokeWidth={1.6} />
          <span>Outline</span>
        </button>
        <button
          id="tab-inspector-craft"
          className={`inspector-tab ${tab === 'craft' ? 'is-active' : ''}`}
          onClick={() => selectTab('craft')}
        >
          <Activity size={12} strokeWidth={1.6} />
          <span>Craft{craftTabBadge}</span>
        </button>
      </div>

      <div className="inspector-scroll">
        {/* ================= AI CO-EDITOR TAB ================= */}
        {tab === 'ai' && (
          <>
            {!providerReady && !isRemoteMode && (
              <button className="quiet-key-strip" onClick={onOpenSettings}>
                <span>Connect local CLI, OpenRouter, or API key</span>
                <span className="quiet-key-arrow">Settings →</span>
              </button>
            )}

            {/* Calm, compact Co-Editor command deck */}
            <div className="coeditor-deck">
              <div className="coeditor-voice-bar">
                <select
                  id="select-voice-profile"
                  className="studio-select coeditor-voice-select"
                  value={activeVoice?.id || ''}
                  onChange={(e) => onSelectVoice(e.target.value)}
                  aria-label="Voice profile"
                  title={activeVoice ? `${activeVoice.name} — ${activeVoice.tagline}` : 'Select Voice Profile'}
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
                <button
                  id="btn-manage-voices"
                  className="text-link-btn"
                  onClick={onOpenVoiceStudio}
                  title="Edit or extract Voice Profile"
                >
                  Voices
                </button>
                <span className="ai-provider-pill" title={aiSettings.models[provider] || provider}>
                  {PROVIDER_CATALOG[provider]?.shortLabel || provider}
                </span>
              </div>

              {pinnedContextDocs.length > 0 && (
                <div className="context-chips">
                  {pinnedContextDocs.map((doc) => (
                    <span key={doc.path} className="context-chip">
                      <Pin size={10} strokeWidth={1.6} />
                      <span>{doc.name.replace(/\.[^.]+$/, '')}</span>
                      <button
                        onClick={() => onUnpinContext(doc.path)}
                        title="Unpin context"
                        style={{ color: 'var(--ink-muted)', padding: 0 }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <form onSubmit={handleCustomSubmit} className="coeditor-ask-form">
                <input
                  id="input-custom-editorial"
                  className="studio-input"
                  placeholder={
                    hasSelection
                      ? 'Ask Co-Editor about selection…'
                      : 'Ask Co-Editor… (e.g. tighten opening)'
                  }
                  value={customInstruction}
                  onChange={(e) => setCustomInstruction(e.target.value)}
                  disabled={aiBusy}
                />
                <button
                  className="primary-btn"
                  type="submit"
                  disabled={aiBusy || !customInstruction.trim()}
                  title={`Run on ${hasSelection ? 'selection' : 'whole draft'}`}
                  style={{ padding: '0 10px', flexShrink: 0 }}
                >
                  <Send size={12.5} />
                </button>
              </form>

              {/* Single calm action pill row */}
              <div className="coeditor-pill-row">
                <button
                  id="btn-ai-critique"
                  className="coeditor-pill is-primary"
                  disabled={aiBusy}
                  onClick={() => onRunEditorial('critique')}
                  title="Leave actionable margin notes without rewriting"
                >
                  <MessageSquareText size={12} strokeWidth={1.6} />
                  <span>Critique</span>
                </button>
                <button
                  id="btn-ai-match-voice"
                  className="coeditor-pill"
                  disabled={aiBusy}
                  onClick={() => onRunEditorial('match-voice')}
                  title="Align cadence & diction to active Voice"
                >
                  <Sparkles size={12} strokeWidth={1.6} />
                  <span>Voice</span>
                </button>
                <button
                  id="btn-ai-tighten"
                  className="coeditor-pill"
                  disabled={aiBusy}
                  onClick={() => onRunEditorial('tighten')}
                  title="Cut 20% clutter cleanly"
                >
                  <Scissors size={12} strokeWidth={1.6} />
                  <span>Tighten</span>
                </button>
                <button
                  id="btn-ai-dialogue"
                  className="coeditor-pill"
                  disabled={aiBusy}
                  onClick={() =>
                    onRunEditorial(docKind === 'av' ? 'spoken-flow' : 'punch-dialogue')
                  }
                  title={
                    docKind === 'av'
                      ? 'Read-aloud rhythm & natural breath'
                      : 'Sharpen subtext & beats'
                  }
                >
                  <Volume2 size={12} strokeWidth={1.6} />
                  <span>{docKind === 'av' ? 'Spoken' : 'Punch Up'}</span>
                </button>
                <button
                  id="btn-toggle-checks"
                  className={`coeditor-pill ${showChecksMenu ? 'is-active' : ''}`}
                  onClick={() => setShowChecksMenu((v) => !v)}
                  aria-expanded={showChecksMenu}
                  title="Focused editorial checks"
                >
                  <ListChecks size={12} strokeWidth={1.6} />
                  <span>Checks</span>
                </button>
              </div>

              {/* Collapsible Checks drawer (only shown when requested) */}
              {showChecksMenu && (
                <div className="coeditor-checks-drawer">
                  <div className="panel-label-row">
                    <span className="panel-label">Focused Checks</span>
                    <button
                      className="text-link-btn"
                      onClick={() => setCreatingCheck((v) => !v)}
                    >
                      {creatingCheck ? 'Cancel' : '+ Custom'}
                    </button>
                  </div>
                  <div className="custom-checks-grid">
                    {effectiveChecks.map((check) => (
                      <div key={check.id} className="custom-check-chip-wrap">
                        <button
                          className="custom-check-chip"
                          disabled={aiBusy}
                          onClick={() => {
                            setShowChecksMenu(false);
                            handleRunCheck(check);
                          }}
                          title={check.instruction}
                        >
                          <span>{check.name}</span>
                        </button>
                        {!check.builtIn &&
                          (onDeleteCustomCheck || localChecks.some((c) => c.id === check.id)) && (
                            <button
                              className="custom-check-del"
                              onClick={() => {
                                if (onDeleteCustomCheck) onDeleteCustomCheck(check.id);
                                else
                                  setLocalChecks((prev) => prev.filter((c) => c.id !== check.id));
                              }}
                              title={`Delete ${check.name}`}
                              aria-label={`Delete ${check.name}`}
                            >
                              <X size={10} />
                            </button>
                          )}
                      </div>
                    ))}
                  </div>

                  {creatingCheck && (
                    <form className="custom-check-form" onSubmit={handleCreateCheck}>
                      <input
                        className="studio-input"
                        placeholder="Check name (e.g. Subtext)"
                        value={newCheckName}
                        onChange={(e) => setNewCheckName(e.target.value)}
                        autoFocus
                      />
                      <textarea
                        className="studio-textarea"
                        rows={2}
                        placeholder="What should the Co-Editor flag without rewriting?"
                        value={newCheckInstruction}
                        onChange={(e) => setNewCheckInstruction(e.target.value)}
                      />
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                        <button
                          type="button"
                          className="secondary-btn"
                          style={{ height: 26, fontSize: 11.5 }}
                          onClick={() => setCreatingCheck(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="primary-btn"
                          style={{ height: 26, fontSize: 11.5 }}
                          disabled={!newCheckName.trim() || !newCheckInstruction.trim()}
                        >
                          Save Check
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {/* Calm reviewing status + Cancel button (no noisy raw token scroll) */}
              {aiBusy && (() => {
                const rawModel = aiSettings.models[provider] || provider;
                const displayModel = rawModel.includes('/') ? rawModel.split('/').pop() || rawModel : rawModel;
                return (
                  <div className="ai-stream-card" role="status" aria-live="polite">
                    <div className="ai-stream-header">
                      <span className="ai-stream-status" title={rawModel}>
                        <span className="ai-stream-dot" aria-hidden="true" />
                        <span className="ai-stream-label">Reviewing with {displayModel}…</span>
                      </span>
                      {onCancelAi && (
                        <button
                          type="button"
                          className="ai-cancel-btn"
                          onClick={onCancelAi}
                          title="Cancel current AI pass"
                        >
                          <Square size={9} fill="currentColor" strokeWidth={1.5} />
                          <span>Cancel</span>
                        </button>
                      )}
                    </div>
                    <div className="ai-stream-track" aria-hidden="true">
                      <div className="ai-stream-bar" />
                    </div>
                  </div>
                );
              })()}

              {!aiBusy &&
                lastAiUsage &&
                (Boolean(lastAiUsage.inputTokens) || Boolean(lastAiUsage.outputTokens)) && (
                  <div className="ai-usage-whisper">
                    <span>
                      {hasSelection ? 'Selection' : 'Draft'} · {formatTokens(lastAiUsage.inputTokens)} in ·{' '}
                      {formatTokens(lastAiUsage.outputTokens)} out
                    </span>
                  </div>
                )}

              {aiError && <div className="ai-error">{aiError}</div>}
            </div>

            {/* Actionable Margin Notes (Critique results with Phrase/Sentence/Paragraph Revise + Apply) */}
            {visibleMarginNotes.length > 0 && (
              <div className="panel-block coeditor-feedback-section">
                <div className="panel-label-row">
                  <span className="panel-label">
                    Feedback ({visibleMarginNotes.length})
                  </span>
                </div>
                {visibleMarginNotes.map((note) => (
                  <div key={note.id} className="margin-note-card">
                    <div className="panel-label-row">
                      <span className={`diff-badge is-sev-${note.severity}`}>{note.severity}</span>
                      <button
                        type="button"
                        className="note-dismiss-btn"
                        onClick={() => handleDismissCardNote(note.id)}
                        title="Dismiss note"
                        aria-label="Dismiss note"
                      >
                        <X size={12} />
                      </button>
                    </div>
                    {note.quote && (
                      <button
                        className="margin-comment-quote"
                        onClick={() => handleJumpComment(note.quote)}
                        title="Click to jump to passage"
                      >
                        “{note.quote}”
                      </button>
                    )}
                    <div className="margin-note-body">{note.note}</div>
                    {renderCardRevisionBox(note.id, 'note', note.quote, note.note)}
                  </div>
                ))}
              </div>
            )}

            {/* Anchored Margin Comment Threads (from Checks, also with Phrase/Sentence/Paragraph Revise + Apply) */}
            {(unresolvedComments.length > 0 || resolvedComments.length > 0) && (
              <div className="panel-block coeditor-feedback-section">
                <div className="panel-label-row">
                  <span className="panel-label">
                    Threads ({unresolvedComments.length})
                  </span>
                  {resolvedComments.length > 0 && (
                    <button
                      className="text-link-btn"
                      onClick={() => setShowResolvedComments((v) => !v)}
                    >
                      {showResolvedComments
                        ? 'Hide resolved'
                        : `${resolvedComments.length} resolved`}
                    </button>
                  )}
                </div>

                {(showResolvedComments
                  ? [...unresolvedComments, ...resolvedComments]
                  : unresolvedComments
                ).map((comment) => (
                  <div
                    key={comment.id}
                    className={`margin-comment-card ${comment.resolved ? 'is-resolved' : ''}`}
                  >
                    <div className="panel-label-row">
                      <span className="diff-badge">
                        {comment.checkName || (comment.author === 'ai' ? 'Co-Editor' : 'Note')}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {comment.lineHint && (
                          <button
                            className="outline-detail"
                            onClick={() => handleJumpComment(comment.quote, comment.lineHint)}
                            title="Jump to passage"
                          >
                            L{comment.lineHint}
                          </button>
                        )}
                        {!comment.resolved && onResolveMarginComment && (
                          <button
                            type="button"
                            className="note-dismiss-btn"
                            onClick={() => onResolveMarginComment(comment.id)}
                            title="Resolve thread"
                            aria-label="Resolve thread"
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    </div>

                    {comment.quote && (
                      <button
                        className="margin-comment-quote"
                        onClick={() => handleJumpComment(comment.quote, comment.lineHint)}
                        title="Click to jump & highlight in editor"
                      >
                        “{comment.quote}”
                      </button>
                    )}

                    <div className="margin-note-body">{comment.body}</div>

                    {!comment.resolved &&
                      renderCardRevisionBox(
                        comment.id,
                        'comment',
                        comment.quote,
                        comment.body,
                        comment.lineHint
                      )}

                    {comment.replies && comment.replies.length > 0 && (
                      <div className="margin-comment-replies">
                        {comment.replies.map((rep, rIdx) => (
                          <div key={`${comment.id}-r-${rIdx}`} className="margin-comment-reply">
                            <span className="margin-reply-author">
                              {rep.author === 'ai' ? 'Co-Editor' : 'You'}
                            </span>
                            <span className="margin-reply-body">{rep.body}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {!comment.resolved && onReplyMarginComment && (
                      <div className="margin-comment-actions">
                        <button
                          className="text-link-btn"
                          onClick={() =>
                            setReplyingId((cur) => (cur === comment.id ? null : comment.id))
                          }
                        >
                          {replyingId === comment.id ? 'Close reply' : 'Reply'}
                        </button>
                      </div>
                    )}

                    {replyingId === comment.id && onReplyMarginComment && (
                      <form
                        className="margin-reply-form"
                        onSubmit={(e) => handleSubmitReply(comment.id, e)}
                      >
                        <input
                          autoFocus
                          className="studio-input"
                          placeholder="Reply or ask follow-up…"
                          value={replyDraft}
                          onChange={(e) => setReplyDraft(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="primary-btn"
                          style={{ height: 28, padding: '0 8px' }}
                          disabled={!replyDraft.trim()}
                          aria-label="Send reply"
                        >
                          <CornerDownRight size={12} />
                        </button>
                      </form>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Quiet empty state when no feedback is loaded yet */}
            {visibleMarginNotes.length === 0 &&
              unresolvedComments.length === 0 &&
              !aiBusy && (
                <div className="coeditor-empty-hint">
                  Click <strong>Critique</strong> for margin feedback with 1-click Phrase, Sentence,
                  or Paragraph revisions — or ask anything above.
                </div>
              )}
          </>
        )}

        {/* ================= OUTLINE, RIBBON, SHELF & BACKLINKS TAB ================= */}
        {tab === 'outline' && (
          <>
            {/* Slugline-style Proportional Timeline Ribbon */}
            {ribbonSegments.length > 1 && (
              <div className="panel-block">
                <div className="panel-label-row">
                  <span className="panel-label">Structure Ribbon</span>
                  <span className="outline-detail">{ribbonSegments.length} segments</span>
                </div>
                <div className="timeline-ribbon" role="navigation" aria-label="Proportional Document Timeline">
                  {ribbonSegments.map((seg, idx) => {
                    const isActive =
                      activeLine !== undefined &&
                      seg.line <= activeLine &&
                      (idx + 1 >= ribbonSegments.length || ribbonSegments[idx + 1].line > activeLine);
                    return (
                      <button
                        key={seg.id}
                        className={`timeline-ribbon-seg ${idx % 2 === 1 ? 'is-alt' : ''} ${isActive ? 'is-active' : ''}`}
                        style={{ flexGrow: seg.weight }}
                        onClick={() => onJumpToLine(seg.line)}
                        title={`${seg.label} · ${seg.metaText}`}
                        aria-label={`Jump to ${seg.label} (${seg.metaText})`}
                      />
                    );
                  })}
                </div>
              </div>
            )}

            <div className="panel-block">
              <div className="panel-label-row">
                <span className="panel-label">
                  {docKind === 'fountain'
                    ? `Scenes & Beats (${outline.length})`
                    : docKind === 'av'
                      ? `Script Beats & Timing (${outline.length})`
                      : `Headings (${outline.length})`}
                </span>
                {onReorderSection && outline.length > 1 && (
                  <span className="outline-detail">Drag to reorder</span>
                )}
              </div>

              {outline.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                  {docKind === 'fountain'
                    ? 'Add scene headings starting with INT. or EXT. to populate your scene list.'
                    : 'Add Markdown headings (# or ##) to navigate your draft structure.'}
                </div>
              ) : (
                <div className="outline-list">
                  {outline.map((item) => {
                    const isActive = activeOutlineId === item.id;
                    const isDragOver = dragOverLine === item.line && dragFromLine !== item.line;
                    return (
                      <button
                        key={item.id}
                        className={`outline-item ${isActive ? 'is-active' : ''} ${isDragOver ? 'is-drag-over' : ''} ${dragFromLine === item.line ? 'is-dragging' : ''}`}
                        style={{ paddingLeft: 8 + (item.level - 1) * 12 }}
                        draggable={Boolean(onReorderSection)}
                        onDragStart={(e) => {
                          if (!onReorderSection) return;
                          setDragFromLine(item.line);
                          e.dataTransfer.setData('text/plain', String(item.line));
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        onDragOver={(e) => {
                          if (!onReorderSection || dragFromLine === null) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (dragOverLine !== item.line) setDragOverLine(item.line);
                        }}
                        onDragLeave={() => {
                          if (dragOverLine === item.line) setDragOverLine(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const from = dragFromLine ?? Number(e.dataTransfer.getData('text/plain'));
                          setDragFromLine(null);
                          setDragOverLine(null);
                          if (onReorderSection && from && from !== item.line) {
                            onReorderSection(from, item.line);
                          }
                        }}
                        onDragEnd={() => {
                          setDragFromLine(null);
                          setDragOverLine(null);
                        }}
                        onClick={() => onJumpToLine(item.line)}
                      >
                        <span className="outline-item-left">
                          {onReorderSection && (
                            <GripVertical size={11} strokeWidth={1.5} className="outline-drag-grip" />
                          )}
                          <span className="outline-item-label">{item.label}</span>
                        </span>
                        <span className="outline-detail">{item.detail || `L${item.line}`}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* The Shelf (Lossless Cut-Line Scratchpad — hidden when empty) */}
            {effectiveShelf.length > 0 && (
              <div className="panel-block shelf-panel">
                <button
                  className="panel-label-row shelf-toggle-btn"
                  onClick={() => setShelfOpen((v) => !v)}
                  aria-expanded={shelfOpen}
                >
                  <span className="panel-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    {shelfOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    <Bookmark size={11} strokeWidth={1.6} />
                    <span>The Shelf ({effectiveShelf.length})</span>
                  </span>
                </button>

                {shelfOpen && (
                  <div className="shelf-list">
                    {effectiveShelf.map((item) => (
                      <div key={item.id} className="shelf-card">
                        <div className="shelf-card-top">
                          <span className="shelf-card-title">{item.title || 'Cut snippet'}</span>
                          {item.sourceHeading && (
                            <span className="outline-detail">{item.sourceHeading}</span>
                          )}
                        </div>
                        <div className="shelf-card-text">{item.text}</div>
                        <div className="shelf-card-actions">
                          {onInsertShelfItem && (
                            <button
                              className="shelf-action-btn"
                              onClick={() => onInsertShelfItem(item)}
                              title="Insert at cursor"
                            >
                              <Plus size={11} />
                              <span>Insert</span>
                            </button>
                          )}
                          <button
                            className="shelf-action-btn"
                            onClick={() => handleCopyShelf(item)}
                            title="Copy snippet"
                          >
                            {copiedShelfId === item.id ? (
                              <>
                                <Check size={11} />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy size={11} />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                          <button
                            className="shelf-action-btn is-muted"
                            onClick={() => handleRemoveShelf(item.id)}
                            title="Remove from Shelf"
                            aria-label="Remove from Shelf"
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Backlinks Footer */}
            {backlinks && backlinks.length > 0 && (
              <div className="panel-block backlinks-panel">
                <div className="panel-label-row">
                  <span className="panel-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Link2 size={11} strokeWidth={1.6} />
                    <span>Backlinks ({backlinks.length})</span>
                  </span>
                </div>
                <div className="backlinks-list">
                  {backlinks.map((bl) => (
                    <button
                      key={bl.path}
                      className="backlink-row"
                      onClick={() => onSelectDoc?.(bl.path)}
                      title={`Open ${bl.path}`}
                    >
                      <span className="backlink-title">{bl.title}</span>
                      {bl.excerpt && <span className="backlink-excerpt">{bl.excerpt}</span>}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Unlinked Mentions */}
            {unlinkedMentions && unlinkedMentions.length > 0 && (
              <div className="panel-block backlinks-panel unlinked-mentions-panel">
                <div className="panel-label-row">
                  <span className="panel-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Link2 size={11} strokeWidth={1.6} style={{ opacity: 0.6 }} />
                    <span>Unlinked Mentions ({unlinkedMentions.length})</span>
                  </span>
                </div>
                <div className="backlinks-list">
                  {unlinkedMentions.map((m) => (
                    <div key={`${m.docPath}:${m.lineNumber}`} className="unlinked-mention-row">
                      <button
                        type="button"
                        className="unlinked-mention-main"
                        onClick={() => onSelectDoc?.(m.docPath)}
                        title={`Open ${m.docPath}:${m.lineNumber}`}
                      >
                        <span className="backlink-title">{m.docTitle}</span>
                        <span className="backlink-excerpt">{m.excerpt}</span>
                      </button>
                      {onLinkUnlinkedMention && (
                        <button
                          type="button"
                          className="unlinked-link-btn"
                          onClick={() => onLinkUnlinkedMention(m)}
                          title={`Turn "${m.matchedText}" in ${m.docTitle} into a [[wikilink]]`}
                        >
                          Link
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* ================= CRAFT, GOALS, SCRIPT & AV TELEMETRY TAB ================= */}
        {tab === 'craft' && (
          <>
            <div className="panel-block">
              <div className="panel-label">Cadence Telemetry</div>
              <div className="metrics-grid">
                <div className="metric-box">
                  <div className="metric-val">{stats.words.toLocaleString()}</div>
                  <div className="metric-key">
                    {docKind === 'av' ? `Total (${stats.spokenWords} spoken)` : 'Words'}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-val">
                    {docKind === 'fountain'
                      ? `${stats.scriptPages}p`
                      : docKind === 'av'
                        ? formatDuration(stats.spokenDurationSec)
                        : `${stats.readingMinutes} min`}
                  </div>
                  <div className="metric-key">
                    {docKind === 'fountain'
                      ? 'Est. script pages'
                      : docKind === 'av'
                        ? 'Spoken runtime'
                        : 'Reading time'}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-val">{stats.avgSentenceLength}</div>
                  <div className="metric-key">Avg words / sentence</div>
                </div>
                <div className="metric-box">
                  <div className="metric-val" style={{ textTransform: 'capitalize' }}>
                    {stats.sentenceLengthVariance}
                  </div>
                  <div className="metric-key">Sentence rhythm</div>
                </div>
              </div>
            </div>

            {/* Writing Goal Widget */}
            <div className="panel-block goal-widget">
              <div className="panel-label-row">
                <span className="panel-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Target size={11} strokeWidth={1.6} />
                  <span>Writing Goal</span>
                </span>
                {!goalEditing ? (
                  <button
                    className="text-link-btn"
                    onClick={() => {
                      setGoalDraft(goalWords > 0 ? String(goalWords) : '1000');
                      setGoalEditing(true);
                    }}
                  >
                    {goalWords > 0 ? 'Edit target' : 'Set target'}
                  </button>
                ) : (
                  <button className="text-link-btn" onClick={() => setGoalEditing(false)}>
                    Cancel
                  </button>
                )}
              </div>

              {goalEditing ? (
                <form className="goal-edit-form" onSubmit={handleGoalSave}>
                  <input
                    autoFocus
                    className="studio-input"
                    type="number"
                    min={0}
                    step={50}
                    placeholder="Target words (e.g. 1000)"
                    value={goalDraft}
                    onChange={(e) => setGoalDraft(e.target.value)}
                  />
                  <button type="submit" className="primary-btn" style={{ height: 30, fontSize: 11.5 }}>
                    Save
                  </button>
                </form>
              ) : goalWords > 0 ? (
                <div className="goal-progress-block">
                  <div className="goal-progress-meta">
                    <span>
                      {stats.words.toLocaleString()} / {goalWords.toLocaleString()} words
                    </span>
                    <span className="outline-detail">
                      {stats.words >= goalWords ? 'Reached' : `${goalPct}%`}
                    </span>
                  </div>
                  <div className="whisper-progress-track">
                    <div
                      className={`whisper-progress-fill ${stats.words >= goalWords ? 'is-complete' : ''}`}
                      style={{ width: `${goalPct}%` }}
                    />
                  </div>
                </div>
              ) : (
                <div className="craft-muted-note">
                  Set an optional word count target for this draft.
                </div>
              )}
            </div>

            {/* Fountain Mode Extras: Character Spotlight, Gender Balance & Global Rename */}
            {docKind === 'fountain' && fountainAnalytics && (
              <div className="panel-block fountain-analytics-panel">
                <div className="panel-label-row">
                  <span className="panel-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Users size={11} strokeWidth={1.6} />
                    <span>Script Analytics</span>
                  </span>
                  <span className="outline-detail">
                    {fountainAnalytics.sceneCount} sc · {fountainAnalytics.dialoguePct}% dial
                  </span>
                </div>

                {/* Dialogue-to-Action Ratio Bar */}
                <div className="fountain-ratio-block">
                  <div className="fountain-ratio-bar" aria-label="Dialogue to Action ratio">
                    <div
                      className="fountain-ratio-dialogue"
                      style={{ width: `${fountainAnalytics.dialoguePct}%` }}
                      title={`Dialogue: ${fountainAnalytics.dialogueWords}w (${fountainAnalytics.dialoguePct}%)`}
                    />
                    <div
                      className="fountain-ratio-action"
                      style={{ width: `${fountainAnalytics.actionPct}%` }}
                      title={`Action: ${fountainAnalytics.actionWords}w (${fountainAnalytics.actionPct}%)`}
                    />
                  </div>
                  <div className="fountain-ratio-legend">
                    <span>Dialogue {fountainAnalytics.dialoguePct}%</span>
                    <span>Action {fountainAnalytics.actionPct}%</span>
                  </div>
                </div>

                {/* Highland-style Gender Balance (shown when any character is tagged) */}
                {hasGenderTags && (
                  <div className="fountain-gender-summary">
                    {(['F', 'M', 'NB'] as CharacterGender[]).map((g) => {
                      const b = fountainAnalytics.genderBreakdown[g];
                      if (b.characters === 0) return null;
                      return (
                        <span key={g} className="fountain-gender-stat">
                          <strong>{g}</strong> {b.wordSharePct}% ({b.characters})
                        </span>
                      );
                    })}
                  </div>
                )}

                {/* Character Spotlight List */}
                {fountainAnalytics.characters.length > 0 && (
                  <div className="fountain-char-list">
                    <div className="panel-label-row">
                      <span className="craft-sub-label">Character Spotlight</span>
                      {spotlightCharacter && (
                        <button
                          className="text-link-btn"
                          onClick={() => onSpotlightCharacter?.(null)}
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    {fountainAnalytics.characters.map((ch) => {
                      const isSpotlit =
                        spotlightCharacter?.toUpperCase() === ch.name.toUpperCase();
                      const isRenamingThis = renamingChar === ch.name;
                      return (
                        <div key={ch.name} className="fountain-char-item">
                          <div className={`fountain-char-row ${isSpotlit ? 'is-spotlight' : ''}`}>
                            <button
                              className="fountain-char-main"
                              onClick={() =>
                                onSpotlightCharacter?.(isSpotlit ? null : ch.name)
                              }
                              title={`Spotlight ${ch.name}'s dialogue in Editor & Preview`}
                            >
                              <span className="fountain-char-name">{ch.name}</span>
                              <span className="fountain-char-meta">
                                {ch.dialogueBlocks}L · {ch.wordCount}w ({ch.wordSharePct}%)
                              </span>
                            </button>

                            <div className="fountain-char-controls">
                              {onUpdateDocMeta && (
                                <button
                                  className={`fountain-gender-pill ${ch.gender !== 'U' ? 'is-tagged' : ''}`}
                                  onClick={() => handleCycleCharacterGender(ch.name, ch.gender)}
                                  title="Cycle gender tag for balance analysis (F / M / NB / Unset)"
                                >
                                  {ch.gender === 'U' ? '—' : ch.gender}
                                </button>
                              )}
                              {onGlobalRenameCharacter && (
                                <button
                                  className="mini-action"
                                  onClick={() => {
                                    if (isRenamingThis) {
                                      setRenamingChar(null);
                                    } else {
                                      setRenamingChar(ch.name);
                                      setRenameCharTo(ch.name);
                                      setRenameIncludeMentions(true);
                                    }
                                  }}
                                  title={`Globally rename ${ch.name}`}
                                  aria-label={`Rename ${ch.name}`}
                                >
                                  <Edit3 size={11} strokeWidth={1.6} />
                                </button>
                              )}
                            </div>
                          </div>

                          {isRenamingThis && onGlobalRenameCharacter && (
                            <form
                              className="fountain-rename-popover"
                              onSubmit={handleApplyCharRename}
                            >
                              <input
                                autoFocus
                                className="studio-input"
                                value={renameCharTo}
                                onChange={(e) => setRenameCharTo(e.target.value)}
                                placeholder="New character name…"
                              />
                              <label className="craft-toggle-row" style={{ fontSize: 11 }}>
                                <span>Also rename mentions in action &amp; dialogue</span>
                                <input
                                  type="checkbox"
                                  checked={renameIncludeMentions}
                                  onChange={(e) => setRenameIncludeMentions(e.target.checked)}
                                />
                              </label>
                              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                                <button
                                  type="button"
                                  className="secondary-btn"
                                  style={{ height: 24, fontSize: 11, padding: '0 8px' }}
                                  onClick={() => setRenamingChar(null)}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="submit"
                                  className="primary-btn"
                                  style={{ height: 24, fontSize: 11, padding: '0 8px' }}
                                  disabled={
                                    !renameCharTo.trim() ||
                                    renameCharTo.trim().toUpperCase() === ch.name.toUpperCase()
                                  }
                                >
                                  Rename All
                                </button>
                              </div>
                            </form>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* AV Script Mode Extras: Hook Clock, Runtime Budget, Visual Droughts & Asset Checklist */}
            {docKind === 'av' && avBundle && (
              <div className="panel-block av-telemetry-panel">
                <div className="panel-label-row">
                  <span className="panel-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Film size={11} strokeWidth={1.6} />
                    <span>AV Pacing &amp; Production</span>
                  </span>
                </div>

                {/* Hook Clock Badge */}
                {avBundle.pacing.hook && (
                  <button
                    className={`av-hook-badge is-${avBundle.pacing.hook.status}`}
                    onClick={() => onJumpToLine(avBundle.pacing.hook!.line)}
                    title={avBundle.pacing.hook.message}
                  >
                    <Clock size={12} strokeWidth={1.6} />
                    <span className="av-hook-text">
                      0:00–{formatDuration(avBundle.pacing.hook.durationSec)} ·{' '}
                      {avBundle.pacing.hook.status === 'great'
                        ? 'Strong hook'
                        : avBundle.pacing.hook.status === 'ok'
                          ? 'Solid hook'
                          : 'Trim hook (>30s)'}
                    </span>
                  </button>
                )}

                {/* Target Runtime Budget */}
                <div className="av-budget-block">
                  <div className="panel-label-row">
                    <span className="craft-sub-label">Target Runtime Budget</span>
                    <button
                      className="text-link-btn"
                      onClick={() => {
                        setRuntimeDraft(
                          targetRuntimeSec > 0 ? formatDuration(targetRuntimeSec) : '8:00'
                        );
                        setRuntimeEditing((v) => !v);
                      }}
                    >
                      {runtimeEditing ? 'Cancel' : targetRuntimeSec > 0 ? 'Edit' : 'Set target'}
                    </button>
                  </div>

                  {runtimeEditing ? (
                    <form className="goal-edit-form" onSubmit={handleRuntimeSave}>
                      <input
                        autoFocus
                        className="studio-input"
                        placeholder="e.g. 8:00 or 10m"
                        value={runtimeDraft}
                        onChange={(e) => setRuntimeDraft(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="primary-btn"
                        style={{ height: 30, fontSize: 11.5 }}
                      >
                        Save
                      </button>
                    </form>
                  ) : targetRuntimeSec > 0 ? (
                    <div className="goal-progress-block">
                      <div className="goal-progress-meta">
                        <span>
                          {formatDuration(avBundle.pacing.totalDurationSec)} /{' '}
                          {formatDuration(targetRuntimeSec)}
                        </span>
                        <span
                          className={`outline-detail av-budget-status is-${avBundle.pacing.runtimeBudgetStatus || 'on-target'}`}
                        >
                          {avBundle.pacing.runtimeBudgetDeltaSec !== undefined &&
                          avBundle.pacing.runtimeBudgetDeltaSec > 0
                            ? `+${formatDuration(avBundle.pacing.runtimeBudgetDeltaSec)} over`
                            : avBundle.pacing.runtimeBudgetDeltaSec !== undefined &&
                                avBundle.pacing.runtimeBudgetDeltaSec < 0
                              ? `-${formatDuration(Math.abs(avBundle.pacing.runtimeBudgetDeltaSec))} under`
                              : 'On target'}
                        </span>
                      </div>
                      <div className="whisper-progress-track">
                        <div
                          className={`whisper-progress-fill ${avBundle.pacing.runtimeBudgetStatus === 'over' ? 'is-over' : ''}`}
                          style={{
                            width: `${Math.min(100, Math.round((avBundle.pacing.runtimeBudgetRatio || 0) * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Visual Drought Clickable Alerts (>12s talking head) */}
                {avBundle.pacing.visualDroughts.length > 0 && (
                  <div className="av-drought-list">
                    <div className="craft-sub-label">
                      Visual Droughts ({avBundle.pacing.visualDroughts.length})
                    </div>
                    {avBundle.pacing.visualDroughts.map((d) => (
                      <button
                        key={d.id}
                        className="av-drought-row"
                        onClick={() => onJumpToLine(d.startLine)}
                        title={d.message}
                      >
                        <AlertTriangle size={12} strokeWidth={1.6} />
                        <div className="av-drought-body">
                          <div className="av-drought-top">
                            <span>{Math.round(d.durationSec)}s talking head</span>
                            <span className="outline-detail">L{d.startLine}</span>
                          </div>
                          <div className="av-drought-sub">{d.beatLabel}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {/* Interactive Shot / B-Roll / GFX / SFX Asset Checklist */}
                <div className="av-assets-block">
                  <div className="panel-label-row">
                    <span className="craft-sub-label">
                      Shot Checklist ({checkedAssetSet.size}/{avBundle.assets.length})
                    </span>
                    {avBundle.assets.length > 0 && (
                      <div className="av-asset-copy-btns">
                        <button
                          className="text-link-btn"
                          onClick={() => handleCopyAssets('md')}
                          title="Copy Markdown checklist"
                        >
                          {copiedAssetFormat === 'md' ? 'Copied MD' : 'Copy MD'}
                        </button>
                        <button
                          className="text-link-btn"
                          onClick={() => handleCopyAssets('csv')}
                          title="Copy CSV shot list"
                        >
                          {copiedAssetFormat === 'csv' ? 'Copied CSV' : 'Copy CSV'}
                        </button>
                      </div>
                    )}
                  </div>

                  {avBundle.assets.length === 0 ? (
                    <div className="craft-muted-note">
                      Add cues like <code>[B-ROLL: ...]</code>, <code>[GFX: ...]</code>, or{' '}
                      <code>[SFX: ...]</code> to build a shot checklist.
                    </div>
                  ) : (
                    <div className="av-asset-list">
                      {avBundle.assets.map((asset) => {
                        const isChecked = checkedAssetSet.has(asset.id);
                        const spec = getAvCueSpec(asset.cueType);
                        return (
                          <div
                            key={asset.id}
                            className={`av-asset-row ${isChecked ? 'is-checked' : ''}`}
                          >
                            <button
                              className="av-asset-check-btn"
                              onClick={() => handleToggleAsset(asset.id)}
                              aria-label={`${isChecked ? 'Uncheck' : 'Check'} ${asset.cueType}: ${asset.description}`}
                            >
                              {isChecked ? (
                                <CheckCircle2 size={13} strokeWidth={1.7} />
                              ) : (
                                <Circle size={13} strokeWidth={1.6} />
                              )}
                            </button>
                            <button
                              className="av-asset-main"
                              onClick={() => onJumpToLine(asset.line)}
                              title={`Jump to line ${asset.line} (${asset.beatLabel})`}
                            >
                              <div className="av-asset-top">
                                <span
                                  className="av-asset-type"
                                  style={
                                    spec
                                      ? { color: spec.color, background: spec.bgColor }
                                      : undefined
                                  }
                                >
                                  {asset.cueType}
                                </span>
                                <span className="outline-detail">
                                  {formatDuration(asset.timestampSec)} · L{asset.line}
                                </span>
                              </div>
                              <div className="av-asset-desc">{asset.description}</div>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Inline Craft Toggles & Per-POS Category Chips */}
            <div className="panel-block">
              <div className="panel-label">Local Craft Controls</div>

              {onUpdatePrefs && (
                <div className="craft-inline-toggles">
                  <label className="craft-toggle-row">
                    <span>Style Check</span>
                    <input
                      type="checkbox"
                      checked={styleCheckEnabled}
                      onChange={(e) => onUpdatePrefs({ styleCheck: e.target.checked })}
                    />
                  </label>
                  <label className="craft-toggle-row">
                    <span>Syntax Highlighting</span>
                    <input
                      type="checkbox"
                      checked={syntaxHighlightEnabled}
                      onChange={(e) => onUpdatePrefs({ syntaxHighlight: e.target.checked })}
                    />
                  </label>
                </div>
              )}

              <div className="pos-chip-grid" role="group" aria-label="Parts of Speech Highlighting">
                {POS_CHIPS.map((chip) => {
                  const active = syntaxHighlightEnabled && Boolean(posToggles[chip.key]);
                  return (
                    <button
                      key={chip.key}
                      className={`pos-chip ${chip.className} ${active ? 'is-active' : ''}`}
                      onClick={() => handleTogglePos(chip.key)}
                      disabled={!onUpdatePrefs}
                      aria-pressed={active}
                      title={`Toggle ${chip.label} highlighting`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Style Flags with honest paused state, category filters & Show All */}
            <div className="panel-block">
              <div className="panel-label-row">
                <span className="panel-label">
                  Style Flags {styleCheckEnabled ? `(${styleIssues.length})` : ''}
                </span>
                {styleCheckEnabled && filteredIssues.length > 30 && (
                  <button
                    className="text-link-btn"
                    onClick={() => setShowAllIssues((v) => !v)}
                  >
                    {showAllIssues ? 'Show fewer' : `Show all (${filteredIssues.length})`}
                  </button>
                )}
              </div>

              {!styleCheckEnabled ? (
                <div className="style-paused-card">
                  <span>Style Check is paused.</span>
                  {onUpdatePrefs && (
                    <button
                      className="secondary-btn"
                      style={{ height: 26, fontSize: 11.5, padding: '0 10px' }}
                      onClick={() => onUpdatePrefs({ styleCheck: true })}
                    >
                      Enable Style Check
                    </button>
                  )}
                </div>
              ) : styleIssues.length === 0 ? (
                <div className="voice-summary-card">
                  Clean draft — no clichés, filler words, or overlong sentences detected.
                </div>
              ) : (
                <>
                  {issueCategoryCounts.size > 1 && (
                    <div className="style-filter-pills">
                      <button
                        className={`smart-view-pill ${issueCategoryFilter === 'all' ? 'is-active' : ''}`}
                        onClick={() => setIssueCategoryFilter('all')}
                      >
                        All ({styleIssues.length})
                      </button>
                      {Array.from(issueCategoryCounts.entries()).map(([cat, count]) => (
                        <button
                          key={cat}
                          className={`smart-view-pill ${issueCategoryFilter === cat ? 'is-active' : ''}`}
                          onClick={() =>
                            setIssueCategoryFilter((cur) => (cur === cat ? 'all' : cat))
                          }
                        >
                          {ISSUE_CATEGORY_LABELS[cat] || cat} ({count})
                        </button>
                      ))}
                    </div>
                  )}

                  {visibleIssues.map((iss) => (
                    <button
                      key={iss.id}
                      className="style-issue-row"
                      onClick={() => onJumpToLine(iss.line)}
                    >
                      <div className="style-issue-top">
                        <span>“{iss.match}”</span>
                        <span className="outline-detail">L{iss.line}</span>
                      </div>
                      <div className="style-issue-sub">
                        {iss.message}
                        {iss.suggestion ? ` — ${iss.suggestion}` : ''}
                      </div>
                    </button>
                  ))}

                  {filteredIssues.length > 30 && !showAllIssues && (
                    <button
                      className="secondary-btn style-show-all-btn"
                      onClick={() => setShowAllIssues(true)}
                    >
                      Show all {filteredIssues.length} flags
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

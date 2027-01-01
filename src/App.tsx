import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  ArrowLeftRight,
  Clapperboard,
  FilePlus2,
  FileUp,
  FolderOpen,
  LogOut,
  RotateCcw,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import type {
  AIProviderId,
  AIProviderSettings,
  AiUsage,
  AppPreferences,
  AuthorshipSpan,
  BackupConfig,
  ConnectionsState,
  CustomCheck,
  DiffHunk,
  DiffProposal,
  DocKind,
  DocMeta,
  EditorialActionId,
  ExportFormat,
  FocusMode,
  GitRepoStatus,
  MarginComment,
  MarginNote,
  PublicationRecord,
  RemoteServerConfig,
  ShelfItem,
  SidecarMetadata,
  StyleIssue,
  TeleprompterState,
  VoiceProfile,
  WorkspaceDocument,
} from './types';
import { THEME_CATALOG, applyThemeToDocument } from './services/themeEngine';
import {
  SHORTCUT_DEFINITIONS,
  formatActionShortcut,
  getShortcutBinding,
  matchesShortcutEvent,
  type ShortcutActionId,
} from './services/shortcuts';
import {
  createDocumentOnDisk,
  createFolderOnDisk,
  duplicateDocument,
  getGitWorkspaceStatus,
  gitCommitWorkspace,
  isTauriRuntime,
  listTrash,
  loadAISettings,
  loadPreferences,
  loadWorkspace,
  pickLocalFolder,
  renameDocumentOnDisk,
  renameFolderOnDisk,
  restoreTrashedEntry,
  revealInFileManager,
  saveAISettings,
  saveDocumentContent,
  savePreferences,
  saveSidecarMeta,
  saveWorkspaceAsset,
  trashDocument,
  trashFolderOnDisk,
} from './services/storage';
import { loadConnections, saveConnections } from './services/publishing';
import {
  createSnapshot,
  listSnapshots,
  loadBackupConfig,
  onBackupStorageWarning,
  runDriveBackup,
  runGithubBackup,
  saveBackupConfig,
  startWorkspaceWatcher,
} from './services/backup';
import {
  RemoteConflictError,
  broadcastDesktopTeleprompterState,
  checkRemoteSession,
  connectRemoteWebSocket,
  detectRemoteCompanionMode,
  flushOfflineQueue,
  loadOfflineQueue,
  loadRemoteConfig,
  logoutRemoteDevice,
  remoteQuickCapture,
  remoteWriteDoc,
  saveRemoteConfig,
  startRemoteServer,
  subscribeTeleprompterSync,
  syncDesktopAiBridge,
  type TrashedEntry,
} from './services/remoteClient';
import {
  applyDiffHunks,
  computeDiffHunks,
  computeLineDiffSet,
  fnv1aHash,
  remapAuthorshipSpans,
} from './services/diffEngine';
import {
  compileFolderDocuments,
  extractMarkdownOutline,
  extractWikiLinks,
  reorderMarkdownSection,
  resolveContentBlocks,
} from './services/markdown';
import {
  checkSignedUpdate,
  installSignedUpdateAndRestart,
  loadMcpPreferences,
  startMcpServer,
  subscribeMcpEvents,
  syncMcpActiveContext,
  type SignedUpdateStatus,
  type UpdateProgressEvent,
} from './services/mcpClient';
import {
  globalRenameCharacter,
  parseFountain,
  reorderFountainScene,
} from './services/fountain';
import { parseAvScript, reorderAvBeat } from './services/avScript';
import { analyzeStyle, computeCadenceStats, countWords } from './services/styleEngine';
import {
  detectLocalTools,
  isAIProviderReady,
  replyToMarginComment,
  reviseFromFeedback,
  runCustomCheck,
  runEditorialPassStream,
  runMarginCritique,
  type FeedbackRevisionResult,
  type RevisionScope,
} from './services/aiClient';
import { exportDocument, importFdxFile } from './services/exporter';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { EditorCanvas } from './components/EditorCanvas';
import { PreviewPane } from './components/PreviewPane';
import {
  RightInspector,
  type BacklinkItem,
  type InspectorTab,
} from './components/RightInspector';
import { VoiceProfilesModal } from './components/VoiceProfilesModal';
import { SettingsModal, type SettingsTabId } from './components/SettingsModal';
import {
  QuickSwitcher,
  type QuickSwitcherCommand,
} from './components/QuickSwitcher';
import { PublishModal } from './components/PublishModal';
import { DraftHistoryDrawer } from './components/DraftHistoryDrawer';
import { RemotePairGate } from './components/RemotePairGate';
import { TeleprompterModal } from './components/TeleprompterModal';
import { QuickCaptureModal, type QuickCapturePayload } from './components/QuickCaptureModal';
import { VaultTasksModal } from './components/VaultTasksModal';
import { ScratchpadDrawer } from './components/ScratchpadDrawer';
import {
  buildDailyNoteContent,
  expandTemplate,
  extractUnfinishedTasks,
  findMostRecentPriorDailyDoc,
  formatIsoDate,
  getDailyNotePath,
  linkUnlinkedMentionInContent,
  listWorkspaceTemplates,
  parseDailyNoteDate,
  parseFrontmatter,
  scanUnlinkedMentions,
  setNativeGlobalQuickCaptureHotkey,
  setNativeMenubarTray,
  syncRecentDocumentsToNative,
  toggleTaskAtLine,
  updateFrontmatterEntries,
  type UnlinkedMentionItem,
} from './services/pkmEngine';

const EMPTY_STYLE_ISSUES: StyleIssue[] = [];
const EMPTY_AUTHORSHIP_SPANS: AuthorshipSpan[] = [];
const EMPTY_MARGIN_COMMENTS: MarginComment[] = [];
const EMPTY_SHELF_ITEMS: ShelfItem[] = [];

const FOCUS_CYCLE: FocusMode[] = ['off', 'sentence', 'paragraph'];

interface ConflictNotice {
  path: string;
  message: string;
  serverContent: string;
  serverRev: string;
  localContent: string;
}

interface ToastState {
  id: number;
  message: string;
  tone?: 'info' | 'warning';
  undoLabel?: string;
  onUndo?: () => void;
}

function offsetToLine(text: string, offset: number): number {
  let line = 1;
  const max = Math.min(offset, text.length);
  for (let i = 0; i < max; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

function isNarrowScreen(): boolean {
  return typeof window !== 'undefined' && window.innerWidth <= 820;
}

function isMacDesktopApp(): boolean {
  if (!isTauriRuntime()) return false;
  return /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

function stripDocExtension(name: string): string {
  return name.replace(/\.(av\.md|fountain|md|txt)$/i, '');
}

function getFolderFromPath(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? '' : relPath.slice(0, idx);
}

function getTodayKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function authorshipSpansEqual(a: AuthorshipSpan[], b: AuthorshipSpan[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].startLine !== b[i].startLine ||
      a[i].endLine !== b[i].endLine ||
      a[i].source !== b[i].source ||
      a[i].lineHash !== b[i].lineHash
    ) {
      return false;
    }
  }
  return true;
}

function readInitialRouteMode(): 'teleprompter' | 'capture' | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const modeParam = params.get('mode')?.toLowerCase();
  const pathname = window.location.pathname.toLowerCase();
  if (modeParam === 'teleprompter' || pathname === '/teleprompter' || pathname.endsWith('/teleprompter')) {
    return 'teleprompter';
  }
  if (modeParam === 'capture' || pathname === '/capture' || pathname.endsWith('/capture')) {
    return 'capture';
  }
  return null;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read dropped file.'));
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function sanitizeAssetFilename(name: string): string {
  const dot = name.lastIndexOf('.');
  const rawStem = dot > 0 ? name.slice(0, dot) : name;
  const rawExt = dot > 0 ? name.slice(dot).toLowerCase() : '.png';
  const cleanStem = rawStem
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'asset';
  const cleanExt = /^\.[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : '.png';
  const stamp = Date.now().toString(36).slice(-5);
  return `${cleanStem}-${stamp}${cleanExt}`;
}

function findQuoteLine(content: string, quote: string, lineHint?: number): number {
  const trimmed = quote.trim();
  if (trimmed) {
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes(trimmed)) return i + 1;
    }
    const lowerQuote = trimmed.toLowerCase();
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(lowerQuote)) return i + 1;
    }
    const idx = content.toLowerCase().indexOf(lowerQuote);
    if (idx !== -1) {
      return offsetToLine(content, idx);
    }
    const words = lowerQuote.split(/\s+/).filter((w) => w.length > 2).slice(0, 4);
    if (words.length >= 2) {
      const phrase = words.join(' ');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(phrase)) return i + 1;
      }
    }
  }
  return Math.max(1, lineHint ?? 1);
}

function migrateMetaDocKey(
  prev: SidecarMetadata,
  oldPath: string,
  newPath: string
): SidecarMetadata {
  if (oldPath === newPath || !prev.docs[oldPath]) return prev;
  const nextDocs = { ...prev.docs };
  nextDocs[newPath] = nextDocs[oldPath];
  delete nextDocs[oldPath];
  return { ...prev, docs: nextDocs };
}

export default function App() {
  const isMacDesktop = useMemo(() => isMacDesktopApp(), []);
  const isMac = useMemo(() => isMacPlatform(), []);
  const modSymbol = isMac ? '⌘' : 'Ctrl+';

  const [rootPath, setRootPath] = useState('');
  const rootPathRef = useRef('');
  const [runtimeMode, setRuntimeMode] = useState<'tauri' | 'remote' | 'browser'>('browser');
  const [needsPairing, setNeedsPairing] = useState(false);
  const [remoteWsConnected, setRemoteWsConnected] = useState(false);
  const [offlineQueuedCount, setOfflineQueuedCount] = useState(() => loadOfflineQueue().length);

  const [folders, setFolders] = useState<string[]>([]);
  const [documents, setDocuments] = useState<WorkspaceDocument[]>([]);
  const documentsRef = useRef<WorkspaceDocument[]>([]);
  const [meta, setMeta] = useState<SidecarMetadata>({ version: 1, docs: {}, voices: [] });
  const metaRef = useRef<SidecarMetadata>(meta);

  const [activePath, setActivePath] = useState('');
  const activePathRef = useRef('');
  const [splitDocPath, setSplitDocPath] = useState<string | null>(null);
  const [focusedPane, setFocusedPane] = useState<'primary' | 'secondary'>('primary');

  const [loading, setLoading] = useState(true);
  const [isSaved, setIsSaved] = useState(true);
  const [lastSavedAt, setLastSavedAt] = useState<string | undefined>(undefined);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [manualSavePulse, setManualSavePulse] = useState(0);
  const [isBackingUpRemote, setIsBackingUpRemote] = useState(false);
  const [remoteBackupError, setRemoteBackupError] = useState<string | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<SignedUpdateStatus | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null);

  const [prefs, setPrefs] = useState<AppPreferences>(() => loadPreferences());
  const prefsRef = useRef<AppPreferences>(prefs);
  const [aiSettings, setAiSettings] = useState<AIProviderSettings>(() => loadAISettings());
  const [connections, setConnections] = useState<ConnectionsState>(() => loadConnections());
  const [backupConfig, setBackupConfig] = useState<BackupConfig>(() => loadBackupConfig());
  const backupConfigRef = useRef<BackupConfig>(backupConfig);
  const [remoteConfig, setRemoteConfig] = useState<RemoteServerConfig>(() => loadRemoteConfig());

  // Layout & Modal states
  const [showSidebar, setShowSidebar] = useState(() => !isNarrowScreen());
  const [showPreview, setShowPreview] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('ai');
  const [showFormatBar, setShowFormatBar] = useState(() => isNarrowScreen());
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('general');
  const [showVoiceModal, setShowVoiceModal] = useState(false);
  const [showQuickSwitcher, setShowQuickSwitcher] = useState(false);
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [showTeleprompter, setShowTeleprompter] = useState(false);
  const [showQuickCapture, setShowQuickCapture] = useState(false);
  const [showVaultTasks, setShowVaultTasks] = useState(false);
  const [showScratchpad, setShowScratchpad] = useState(false);
  const [scratchpadText, setScratchpadText] = useState<string>(() => {
    try {
      return localStorage.getItem('cadence.v1.scratchpad') || '';
    } catch {
      return '';
    }
  });
  const recentPathsRef = useRef<string[]>(
    (() => {
      try {
        const raw = localStorage.getItem('cadence.v1.recentDocs');
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : [];
      } catch {
        return [];
      }
    })()
  );
  const [unlinkedMentionsState, setUnlinkedMentionsState] = useState<{
    forPath: string;
    items: UnlinkedMentionItem[];
  }>({ forPath: '', items: [] });
  const [externalTagFilter, setExternalTagFilter] = useState<{ tag: string; seq: number } | null>(
    null
  );
  const [showTrashModal, setShowTrashModal] = useState(false);
  const [trashEntries, setTrashEntries] = useState<TrashedEntry[]>([]);
  const [gitStatus, setGitStatus] = useState<GitRepoStatus | null>(null);

  // Notices, Conflict Recovery & Undo Toast
  const [externalNotice, setExternalNotice] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState<ConflictNotice | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Typing flow auto-fade state & native fullscreen tracking
  const [isTyping, setIsTyping] = useState(false);
  const lastMousePosRef = useRef<{ x: number; y: number } | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Per-Document Save Queue & Local Echo Tracking (P0 zero data-loss architecture)
  const pendingSavesRef = useRef<Map<string, { timer: number; content: string }>>(new Map());
  const recentLocalSavesRef = useRef<Map<string, { hash: string; savedAt: number }>>(new Map());
  const metaDebounceTimerRef = useRef<number | null>(null);
  const gitRefreshTimerRef = useRef<number | null>(null);
  const backupRunningRef = useRef(false);
  const lastSnapshotHashRef = useRef<Map<string, string>>(new Map());
  const initialRouteHandledRef = useRef(false);

  // Selection, Sync-Scroll & Editorial state
  const [selection, setSelection] = useState({ start: 0, end: 0, text: '' });
  const [pendingDiff, setPendingDiff] = useState<DiffProposal | null>(null);
  const [marginNotes, setMarginNotes] = useState<MarginNote[]>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [streamingPreview, setStreamingPreview] = useState('');
  const [lastAiUsage, setLastAiUsage] = useState<AiUsage | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);

  const [jumpRequest, setJumpRequest] = useState<{ line: number; seq: number } | null>(null);
  const [syncScrollLine, setSyncScrollLine] = useState<number | null>(null);
  const [scrollToLine, setScrollToLine] = useState<{ line: number; nonce: number } | null>(null);
  const [spotlightCharacter, setSpotlightCharacter] = useState<string | null>(null);

  // Retroactive Revision Stars baseline cache (keyed to avoid synchronous setState in effects)
  const [revisionBaseline, setRevisionBaseline] = useState<{
    docPath: string;
    baselineId: string;
    content: string;
  } | null>(null);

  // Teleprompter remote sync state
  const [remoteTeleprompterState, setRemoteTeleprompterState] = useState<TeleprompterState | null>(
    null
  );

  // Hidden .fdx file input for 1-click import from Empty Studio / Cmd+K
  const fdxInputRef = useRef<HTMLInputElement | null>(null);

  // Keep synchronous refs always aligned
  useEffect(() => {
    rootPathRef.current = rootPath;
  }, [rootPath]);
  useEffect(() => {
    documentsRef.current = documents;
  }, [documents]);
  useEffect(() => {
    metaRef.current = meta;
  }, [meta]);
  useEffect(() => {
    activePathRef.current = activePath;
  }, [activePath]);
  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);
  useEffect(() => {
    backupConfigRef.current = backupConfig;
  }, [backupConfig]);

  // Toast helper
  const showToast = useCallback(
    (
      message: string,
      options?: { tone?: 'info' | 'warning'; durationMs?: number; undoLabel?: string; onUndo?: () => void }
    ) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      const duration = options?.durationMs ?? (options?.onUndo ? 8000 : 3800);
      setToast({
        id: Date.now(),
        message,
        tone: options?.tone ?? 'info',
        undoLabel: options?.undoLabel,
        onUndo: options?.onUndo,
      });
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setToast(null);
      }, duration);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (metaDebounceTimerRef.current !== null) window.clearTimeout(metaDebounceTimerRef.current);
      if (gitRefreshTimerRef.current !== null) window.clearTimeout(gitRefreshTimerRef.current);
    };
  }, []);

  // Track native macOS / desktop full-screen state so traffic-light inset collapses cleanly
  useEffect(() => {
    let active = true;
    let unlistenResize: (() => void) | null = null;

    const syncBrowserFullscreen = () => {
      if (!active) return;
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    if (isTauriRuntime()) {
      void (async () => {
        try {
          const { getCurrentWindow } = await import('@tauri-apps/api/window');
          const win = getCurrentWindow();
          const check = async () => {
            try {
              const fs = await win.isFullscreen();
              if (active) setIsFullscreen(fs);
            } catch {
              // ignore transient window query errors
            }
          };
          await check();
          unlistenResize = await win.onResized(() => {
            void check();
          });
        } catch {
          syncBrowserFullscreen();
        }
      })();
    } else {
      syncBrowserFullscreen();
      document.addEventListener('fullscreenchange', syncBrowserFullscreen);
    }

    return () => {
      active = false;
      if (unlistenResize) unlistenResize();
      document.removeEventListener('fullscreenchange', syncBrowserFullscreen);
    };
  }, []);

  // Subscribe to browser backup storage quota warnings
  useEffect(() => {
    return onBackupStorageWarning((msg) => {
      showToast(msg, { tone: 'warning', durationMs: 6500 });
    });
  }, [showToast]);

  // Sync theme, custom overrides, page width, and line spacing to <html>
  useEffect(() => {
    applyThemeToDocument(prefs);
  }, [prefs.theme, prefs.customTheme, prefs.pageWidth, prefs.lineSpacing]);

  // Refresh Git status helper (quiet, non-blocking)
  const refreshGitStatus = useCallback(async (targetRoot?: string) => {
    const r = targetRoot ?? rootPathRef.current;
    try {
      const status = await getGitWorkspaceStatus(r);
      setGitStatus(status.isRepo ? status : null);
    } catch {
      setGitStatus(null);
    }
  }, []);

  const scheduleGitRefresh = useCallback(() => {
    if (gitRefreshTimerRef.current !== null) {
      window.clearTimeout(gitRefreshTimerRef.current);
    }
    gitRefreshTimerRef.current = window.setTimeout(() => {
      gitRefreshTimerRef.current = null;
      void refreshGitStatus();
    }, 1500);
  }, [refreshGitStatus]);

  const refreshTrash = useCallback(async (targetRoot?: string) => {
    const r = targetRoot ?? rootPathRef.current;
    try {
      const entries = await listTrash(r);
      setTrashEntries(entries);
    } catch {
      setTrashEntries([]);
    }
  }, []);

  // Local save echo tracker (per-path + FNV-1a hash)
  const recordLocalSave = useCallback((docPath: string, content: string) => {
    const now = Date.now();
    recentLocalSavesRef.current.set(docPath, { hash: fnv1aHash(content), savedAt: now });
    // Prune entries older than 12s
    for (const [k, v] of recentLocalSavesRef.current.entries()) {
      if (now - v.savedAt > 12_000) recentLocalSavesRef.current.delete(k);
    }
  }, []);

  const isRecentLocalSave = useCallback((docPath: string, freshContent?: string): boolean => {
    const rec = recentLocalSavesRef.current.get(docPath);
    if (!rec) return false;
    const age = Date.now() - rec.savedAt;
    if (freshContent !== undefined) {
      return age < 10_000 && rec.hash === fnv1aHash(freshContent);
    }
    return age < 1800;
  }, []);

  // Execute an immediate save for one document path
  const executeSave = useCallback(
    async (docPath: string, content: string) => {
      recordLocalSave(docPath, content);
      try {
        const res = await saveDocumentContent(
          rootPathRef.current,
          docPath,
          content,
          documentsRef.current
        );
        if (pendingSavesRef.current.size === 0) {
          setIsSaved(true);
        }
        setLastSavedAt(new Date().toISOString());
        setSaveError(null);
        if (res?.queuedOffline) {
          setOfflineQueuedCount(loadOfflineQueue().length);
        }
        scheduleGitRefresh();
      } catch (err) {
        if (err instanceof RemoteConflictError) {
          setConflictNotice({
            path: docPath,
            message: err.message || `"${docPath}" changed on desktop.`,
            serverContent: err.serverContent,
            serverRev: err.serverRev,
            localContent: content,
          });
        } else {
          setSaveError(err instanceof Error ? err.message : 'Failed to save to disk');
        }
      }
    },
    [recordLocalSave, scheduleGitRefresh]
  );

  // Flush a specific document's pending save or all pending saves
  const flushPendingSave = useCallback(
    async (docPath?: string) => {
      if (docPath) {
        const pending = pendingSavesRef.current.get(docPath);
        if (!pending) return;
        window.clearTimeout(pending.timer);
        pendingSavesRef.current.delete(docPath);
        await executeSave(docPath, pending.content);
        return;
      }

      const entries = Array.from(pendingSavesRef.current.entries());
      if (entries.length === 0) return;
      pendingSavesRef.current.clear();
      await Promise.all(
        entries.map(([path, entry]) => {
          window.clearTimeout(entry.timer);
          return executeSave(path, entry.content);
        })
      );
    },
    [executeSave]
  );

  const flushAllPendingSaves = useCallback(() => flushPendingSave(undefined), [flushPendingSave]);

  // Flush all pending saves on beforeunload and visibilitychange (hidden)
  useEffect(() => {
    const onBeforeUnload = () => {
      if (pendingSavesRef.current.size > 0) {
        void flushAllPendingSaves();
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && pendingSavesRef.current.size > 0) {
        void flushAllPendingSaves();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [flushAllPendingSaves]);

  // Schedule debounced save for a specific document OUTSIDE React setState updaters
  const scheduleDocumentSave = useCallback(
    (docPath: string, nextContent: string) => {
      const existing = pendingSavesRef.current.get(docPath);
      if (existing) {
        window.clearTimeout(existing.timer);
      }
      const timer = window.setTimeout(() => {
        pendingSavesRef.current.delete(docPath);
        void executeSave(docPath, nextContent);
      }, 320);
      pendingSavesRef.current.set(docPath, { timer, content: nextContent });
    },
    [executeSave]
  );

  // Explicit save (Cmd+S or "Save now"): flushes active draft immediately and triggers a brief quiet confirmation
  const handleSaveNow = useCallback(async () => {
    const path = activePathRef.current;
    if (!path) return;
    if (pendingSavesRef.current.has(path)) {
      await flushPendingSave(path);
    } else {
      const doc = documentsRef.current.find((d) => d.path === path);
      if (doc) {
        await executeSave(path, doc.content);
      }
    }
    setManualSavePulse((n) => n + 1);
  }, [executeSave, flushPendingSave]);

  // Silent 1-shot signed update check shortly after desktop startup (zero UI noise unless an update is ready)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void checkSignedUpdate()
        .then((status) => {
          if (!cancelled && status.available && status.signedReady) {
            setAvailableUpdate(status);
          }
        })
        .catch(() => {
          // Silent background check
        });
    }, 4500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const handleInstallAvailableUpdate = useCallback(async () => {
    if (installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateProgress({ phase: 'downloading', downloaded: 0, total: null, percent: 0 });
    try {
      await flushAllPendingSaves();
      await installSignedUpdateAndRestart((ev) => {
        setUpdateProgress(ev);
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not install update.', {
        tone: 'warning',
      });
      setInstallingUpdate(false);
      setUpdateProgress(null);
    }
  }, [flushAllPendingSaves, installingUpdate, showToast]);

  // Clean meta persistence OUTSIDE React setState updaters
  const persistMeta = useCallback(
    (updater: (prev: SidecarMetadata) => SidecarMetadata, options?: { debounceMs?: number }) => {
      const next = updater(metaRef.current);
      metaRef.current = next;
      setMeta(next);
      if (options?.debounceMs && options.debounceMs > 0) {
        if (metaDebounceTimerRef.current !== null) {
          window.clearTimeout(metaDebounceTimerRef.current);
        }
        metaDebounceTimerRef.current = window.setTimeout(() => {
          metaDebounceTimerRef.current = null;
          void saveSidecarMeta(rootPathRef.current, metaRef.current).catch(() => {});
        }, options.debounceMs);
      } else {
        if (metaDebounceTimerRef.current !== null) {
          window.clearTimeout(metaDebounceTimerRef.current);
          metaDebounceTimerRef.current = null;
        }
        void saveSidecarMeta(rootPathRef.current, next).catch(() => {});
      }
    },
    []
  );

  const updatePrefs = useCallback((patch: Partial<AppPreferences>) => {
    const next = { ...prefsRef.current, ...patch };
    prefsRef.current = next;
    setPrefs(next);
    savePreferences(next);
  }, []);

  const handleUpdateConnections = useCallback((next: ConnectionsState) => {
    setConnections(next);
    saveConnections(next);
  }, []);

  const handleUpdateBackupConfig = useCallback((next: BackupConfig) => {
    backupConfigRef.current = next;
    setBackupConfig(next);
    saveBackupConfig(next);
  }, []);

  const patchBackupConfig = useCallback((patch: Partial<BackupConfig>) => {
    const next = { ...backupConfigRef.current, ...patch };
    backupConfigRef.current = next;
    setBackupConfig(next);
    saveBackupConfig(next);
  }, []);

  const handleUpdateRemoteConfig = useCallback((next: RemoteServerConfig) => {
    setRemoteConfig(next);
    saveRemoteConfig(next);
  }, []);

  // Initial local/remote workspace boot (flushes pending saves first!)
  const hydrateWorkspace = useCallback(
    async (explicitRoot?: string) => {
      await flushAllPendingSaves();
      setLoading(true);
      try {
        const isRemote = await detectRemoteCompanionMode();
        if (isRemote) {
          const session = await checkRemoteSession();
          if (!session.authenticated) {
            setNeedsPairing(true);
            setRuntimeMode('remote');
            return;
          }
          setNeedsPairing(false);
        }
        const ws = await loadWorkspace(explicitRoot);
        rootPathRef.current = ws.rootPath;
        documentsRef.current = ws.documents;
        metaRef.current = ws.meta;

        setRootPath(ws.rootPath);
        setRuntimeMode(ws.mode);
        setFolders(ws.folders);
        setDocuments(ws.documents);
        setMeta(ws.meta);

        // Seed initial snapshot hashes so auto-idle snapshots only fire on actual edits
        for (const doc of ws.documents) {
          if (!lastSnapshotHashRef.current.has(doc.path)) {
            lastSnapshotHashRef.current.set(doc.path, fnv1aHash(doc.content));
          }
        }

        const nextActive = ws.documents.some((d) => d.path === activePathRef.current)
          ? activePathRef.current
          : ws.documents[0]?.path || '';
        activePathRef.current = nextActive;
        setActivePath(nextActive);
        setSplitDocPath((prev) =>
          prev && ws.documents.some((d) => d.path === prev) ? prev : null
        );
        setIsSaved(true);

        if (!initialRouteHandledRef.current) {
          initialRouteHandledRef.current = true;
          const mode = readInitialRouteMode();
          if (mode === 'teleprompter' && ws.documents.length > 0) {
            setShowTeleprompter(true);
          } else if (mode === 'capture') {
            setShowQuickCapture(true);
          }
        }

        void refreshTrash(ws.rootPath);
        void refreshGitStatus(ws.rootPath);
      } catch (err) {
        if (err instanceof Error && err.message === 'UNAUTHORIZED') {
          setNeedsPairing(true);
        }
      } finally {
        setLoading(false);
      }
    },
    [flushAllPendingSaves, refreshGitStatus, refreshTrash]
  );

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void hydrateWorkspace();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [hydrateWorkspace]);

  // Desktop mode: sync AI bridge & auto-start Companion Server if enabled
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void syncDesktopAiBridge(aiSettings);
  }, [aiSettings]);

  // Desktop mode: silently auto-select a ready local CLI, Ollama, or OpenRouter OAuth if unconfigured
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const initial = loadAISettings();
    if (isAIProviderReady(initial)) return;
    let cancelled = false;
    void (async () => {
      try {
        const report = await detectLocalTools(
          initial.localEndpoints?.ollama,
          initial.localEndpoints?.lmstudio
        );
        if (cancelled) return;
        if (report.openrouterConnected) {
          const next: AIProviderSettings = {
            ...initial,
            activeProvider: 'openrouter',
            openrouterConnected: true,
            openrouterLabel: report.openrouterLabel || undefined,
          };
          saveAISettings(next);
          setAiSettings(next);
          return;
        }
        const preferredOrder: AIProviderId[] = [
          'agy-cli',
          'claude-cli',
          'codex-cli',
          'gemini-cli',
          'ollama',
          'lmstudio',
        ];
        const readyTool = preferredOrder
          .map((id) => report.tools.find((t) => t.id === id && t.ready))
          .find(Boolean);
        if (readyTool) {
          const id = readyTool.id as AIProviderId;
          const nextModels = { ...initial.models };
          if (readyTool.models.length > 0 && (id === 'ollama' || id === 'lmstudio')) {
            nextModels[id] = readyTool.models[0];
          }
          const next: AIProviderSettings = {
            ...initial,
            activeProvider: id,
            models: nextModels,
          };
          saveAISettings(next);
          setAiSettings(next);
        }
      } catch {
        // Silent best-effort auto-detection
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime() || !rootPath || !remoteConfig.enabled) return;
    void startRemoteServer(rootPath, remoteConfig.bindMode, remoteConfig.port).catch(() => {});
  }, [rootPath, remoteConfig.enabled, remoteConfig.bindMode, remoteConfig.port]);

  // Desktop mode: watch local disk folder (per-path hash suppression!) AND remote phone edits
  useEffect(() => {
    if (!rootPath || runtimeMode !== 'tauri') return;
    let active = true;
    let cleanupWorkspace: (() => void) | null = null;
    let cleanupRemote: (() => void) | null = null;

    startWorkspaceWatcher(rootPath, (evt) => {
      if (!active) return;
      const relPath = evt.path;
      if (evt.kind === 'doc' && isRecentLocalSave(relPath)) {
        return;
      }
      scheduleGitRefresh();

      if (relPath !== activePathRef.current) {
        // Silently sync non-active files in the background without interrupting flow
        loadWorkspace(rootPath)
          .then((ws) => {
            if (!active) return;
            setFolders(ws.folders);
            const mergedDocs = ws.documents.map((fresh) => {
              if (
                fresh.path === activePathRef.current ||
                pendingSavesRef.current.has(fresh.path)
              ) {
                return documentsRef.current.find((p) => p.path === fresh.path) || fresh;
              }
              return fresh;
            });
            documentsRef.current = mergedDocs;
            setDocuments(mergedDocs);
          })
          .catch(() => {});
        return;
      }

      // Active doc changed on disk: ignore identical content, auto-reload cleanly when idle,
      // and only show a conflict banner if the user has unsaved local edits in flight.
      loadWorkspace(rootPath)
        .then((ws) => {
          if (!active) return;
          const freshActive = ws.documents.find((d) => d.path === relPath);
          if (!freshActive) return;
          if (isRecentLocalSave(relPath, freshActive.content)) {
            return;
          }
          const currentActive = documentsRef.current.find((d) => d.path === relPath);
          if (currentActive && currentActive.content === freshActive.content) {
            return;
          }
          if (!pendingSavesRef.current.has(relPath)) {
            // No unsaved local typing in flight — silently reload in place like Obsidian / VS Code
            setFolders(ws.folders);
            const mergedDocs = ws.documents.map((fresh) => {
              if (fresh.path === relPath) return freshActive;
              if (pendingSavesRef.current.has(fresh.path)) {
                return documentsRef.current.find((p) => p.path === fresh.path) || fresh;
              }
              return fresh;
            });
            documentsRef.current = mergedDocs;
            setDocuments(mergedDocs);
            setExternalNotice(null);
            return;
          }
          setExternalNotice(`"${relPath}" changed on disk while you have unsaved edits.`);
        })
        .catch(() => {});
    })
      .then((unlisten) => {
        if (active) cleanupWorkspace = unlisten;
        else unlisten();
      })
      .catch(() => {});

    import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ path?: string; source?: string }>('cadence://remote-change', (ev) => {
          if (!active) return;
          const who = ev.payload?.source || 'Remote device';
          const p = ev.payload?.path || 'workspace';
          if (p !== activePathRef.current) {
            void loadWorkspace(rootPath)
              .then((ws) => {
                if (!active) return;
                setFolders(ws.folders);
                const merged = ws.documents.map((fresh) =>
                  fresh.path === activePathRef.current || pendingSavesRef.current.has(fresh.path)
                    ? documentsRef.current.find((d) => d.path === fresh.path) || fresh
                    : fresh
                );
                documentsRef.current = merged;
                setDocuments(merged);
              })
              .catch(() => {});
            showToast(`${who} updated "${p}".`);
            return;
          }
          setExternalNotice(`${who} updated "${p}".`);
        })
      )
      .then((unlisten) => {
        if (active) cleanupRemote = unlisten;
        else unlisten();
      })
      .catch(() => {});

    return () => {
      active = false;
      cleanupWorkspace?.();
      cleanupRemote?.();
    };
  }, [rootPath, runtimeMode, isRecentLocalSave, scheduleGitRefresh, showToast]);

  // Remote Companion Mode: WebSocket live sync + offline queue flushing with 409 conflict surfacing
  useEffect(() => {
    if (runtimeMode !== 'remote' || needsPairing) return;

    const flush = () => {
      flushOfflineQueue()
        .then(({ remaining, conflicts }) => {
          setOfflineQueuedCount(remaining);
          if (conflicts.length > 0) {
            const first = conflicts[0];
            setConflictNotice({
              path: first.path,
              message: `Offline edits to "${first.path}" conflicted with a newer version on desktop.`,
              serverContent: first.serverContent,
              serverRev: first.serverRev,
              localContent: first.localContent,
            });
          }
        })
        .catch(() => {});
    };

    const disconnect = connectRemoteWebSocket(
      (evt) => {
        if (evt.type === 'doc-updated' && evt.path) {
          if (isRecentLocalSave(evt.path)) return;
          setExternalNotice(`${evt.source || 'Desktop'} updated "${evt.path}".`);
        } else if (evt.type === 'workspace-changed' || evt.type === 'meta-updated') {
          setExternalNotice('Workspace updated on desktop.');
        }
      },
      (connected) => {
        setRemoteWsConnected(connected);
        if (connected) flush();
      }
    );

    window.addEventListener('online', flush);
    return () => {
      disconnect();
      window.removeEventListener('online', flush);
    };
  }, [runtimeMode, needsPairing, isRecentLocalSave]);

  // Subscribe to Phone-as-Prompter / Desktop-as-Remote Teleprompter WS Sync
  useEffect(() => {
    if (needsPairing) return;
    return subscribeTeleprompterSync((incoming) => {
      setRemoteTeleprompterState(incoming);
      if (
        incoming.docPath &&
        incoming.docPath !== activePathRef.current &&
        documentsRef.current.some((d) => d.path === incoming.docPath)
      ) {
        activePathRef.current = incoming.docPath;
        setActivePath(incoming.docPath);
      }
    });
  }, [needsPairing]);

  // Periodic background cloud backup in Tauri desktop mode
  // FIXED: depends ONLY on schedule/config flags (NOT lastLocalSnapshotAt or full backupConfig) + concurrency mutex!
  const githubAutoEnabled = backupConfig.githubAutoBackup;
  const driveAutoEnabled = backupConfig.driveAutoBackup;
  const backupIntervalMinutes = backupConfig.intervalMinutes;
  const githubBackupRepo = backupConfig.githubBackupRepo;
  const driveBackupFolder = backupConfig.driveBackupFolder;
  const githubConnected = connections.github.connected;
  const googleConnected = connections.google.connected;

  const handleRunRemoteBackupNow = useCallback(async () => {
    if (!rootPath || !isTauriRuntime()) return;
    if (!githubAutoEnabled && !driveAutoEnabled) return;
    if (backupRunningRef.current) return;
    backupRunningRef.current = true;
    setIsBackingUpRemote(true);
    setRemoteBackupError(null);
    try {
      await flushAllPendingSaves();
      const errors: string[] = [];
      if (githubAutoEnabled && githubConnected) {
        const res = await runGithubBackup(rootPath, githubBackupRepo);
        if (res.ok) {
          patchBackupConfig({ lastGithubBackupAt: res.timestamp });
        } else {
          errors.push(`GitHub: ${res.detail || 'backup failed'}`);
        }
      }
      if (driveAutoEnabled && googleConnected) {
        const res = await runDriveBackup(rootPath, driveBackupFolder);
        if (res.ok) {
          patchBackupConfig({ lastDriveBackupAt: res.timestamp });
        } else {
          errors.push(`Drive: ${res.detail || 'backup failed'}`);
        }
      }
      if (errors.length > 0) {
        setRemoteBackupError(errors.join(' · '));
      }
    } catch (err) {
      setRemoteBackupError(err instanceof Error ? err.message : 'Remote backup failed');
    } finally {
      backupRunningRef.current = false;
      setIsBackingUpRemote(false);
    }
  }, [
    rootPath,
    githubAutoEnabled,
    driveAutoEnabled,
    githubBackupRepo,
    driveBackupFolder,
    githubConnected,
    googleConnected,
    flushAllPendingSaves,
    patchBackupConfig,
  ]);

  useEffect(() => {
    if (!rootPath || !isTauriRuntime()) return;
    if (!githubAutoEnabled && !driveAutoEnabled) return;
    const ms = Math.max(5, backupIntervalMinutes || 10) * 60 * 1000;
    const timer = window.setInterval(() => {
      void handleRunRemoteBackupNow();
    }, ms);
    return () => window.clearInterval(timer);
  }, [
    rootPath,
    githubAutoEnabled,
    driveAutoEnabled,
    backupIntervalMinutes,
    handleRunRemoteBackupNow,
  ]);

  // Auto-Idle Local Snapshot every 5 minutes if active doc changed since last snapshot
  const localAutoSnapshotEnabled = backupConfig.localAutoSnapshot;
  useEffect(() => {
    if (!localAutoSnapshotEnabled) return;
    const timer = window.setInterval(() => {
      const currentPath = activePathRef.current;
      if (!currentPath) return;
      const doc = documentsRef.current.find((d) => d.path === currentPath);
      if (!doc || !doc.content.trim()) return;
      const hash = fnv1aHash(doc.content);
      const prevHash = lastSnapshotHashRef.current.get(doc.path);
      if (prevHash === hash) return;
      lastSnapshotHashRef.current.set(doc.path, hash);
      void createSnapshot(rootPathRef.current, doc.path, 'Auto Snapshot', doc.content)
        .then((snap) => {
          patchBackupConfig({ lastLocalSnapshotAt: snap.createdAt });
        })
        .catch(() => {});
    }, 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [localAutoSnapshotEnabled, patchBackupConfig]);

  const activeDoc = useMemo(
    () => documents.find((d) => d.path === activePath) || documents[0] || null,
    [documents, activePath]
  );

  const splitDoc = useMemo(
    () => (splitDocPath ? documents.find((d) => d.path === splitDocPath) || null : null),
    [documents, splitDocPath]
  );

  const activeDocMeta: DocMeta = useMemo(
    () => (activeDoc ? meta.docs[activeDoc.path] || {} : {}),
    [activeDoc, meta.docs]
  );

  const activeDocPath = activeDoc?.path ?? '';

  // Record daily session word baseline for active doc when first opened today
  useEffect(() => {
    if (!activeDocPath) return;
    const doc = documentsRef.current.find((d) => d.path === activeDocPath);
    if (!doc) return;
    const baselineKey = `${getTodayKey()}:${doc.path}`;
    if (metaRef.current.sessionWordBaseline?.[baselineKey] === undefined) {
      const initialWords = countWords(doc.content, doc.kind);
      persistMeta(
        (prev) => ({
          ...prev,
          sessionWordBaseline: {
            ...(prev.sessionWordBaseline || {}),
            [baselineKey]: initialWords,
          },
          docs: {
            ...prev.docs,
            [doc.path]: {
              ...prev.docs[doc.path],
              lastOpenedAt: Date.now(),
            },
          },
        }),
        { debounceMs: 1200 }
      );
    }
  }, [activeDocPath, persistMeta]);

  // Load revision baseline snapshot content for Retroactive Revision Stars (`*`)
  const activeRevisionBaselineId = activeDocMeta.revisionBaselineId;
  useEffect(() => {
    if (!activeDocPath || !activeRevisionBaselineId) return;
    let cancelled = false;
    void listSnapshots(rootPath, activeDocPath)
      .then((snaps) => {
        if (cancelled) return;
        const found = snaps.find((s) => s.id === activeRevisionBaselineId);
        setRevisionBaseline(
          found
            ? {
                docPath: activeDocPath,
                baselineId: activeRevisionBaselineId,
                content: found.content,
              }
            : null
        );
      })
      .catch(() => {
        if (!cancelled) setRevisionBaseline(null);
      });
    return () => {
      cancelled = true;
    };
  }, [rootPath, activeDocPath, activeRevisionBaselineId]);

  // Flush pending save & clear transient editorial state when switching documents
  const handleSelectDoc = useCallback(
    (path: string) => {
      if (activePathRef.current && activePathRef.current !== path) {
        void flushPendingSave(activePathRef.current);
      }
      if (aiAbortRef.current) {
        aiAbortRef.current.abort();
        aiAbortRef.current = null;
        setAiBusy(false);
        setStreamingPreview('');
      }
      activePathRef.current = path;
      setActivePath(path);
      setFocusedPane('primary');
      setPendingDiff(null);
      setMarginNotes([]);
      setAiError(null);
      setSpotlightCharacter(null);
      setSyncScrollLine(null);
      if (isNarrowScreen()) {
        setShowSidebar(false);
      }
    },
    [flushPendingSave]
  );

  // Per-document edit handler: remaps authorship spans cleanly + schedules per-doc save OUTSIDE setState
  const handleDocContentChange = useCallback(
    (targetPath: string, nextContent: string) => {
      const prevDoc = documentsRef.current.find((d) => d.path === targetPath);
      if (!prevDoc || prevDoc.content === nextContent) return;

      const prevContent = prevDoc.content;
      const nowIso = new Date().toISOString();
      const updatedDocs = documentsRef.current.map((d) =>
        d.path === targetPath ? { ...d, content: nextContent, updatedAt: nowIso } : d
      );

      documentsRef.current = updatedDocs;
      setDocuments(updatedDocs);
      setIsSaved(false);
      scheduleDocumentSave(targetPath, nextContent);

      // Drift-proof authorship remapping (AI + Paste spans fade cleanly when human rewrites)
      const existingSpans = metaRef.current.docs[targetPath]?.authorship;
      if (existingSpans && existingSpans.length > 0) {
        const remapped = remapAuthorshipSpans(prevContent, nextContent, existingSpans);
        if (!authorshipSpansEqual(existingSpans, remapped)) {
          persistMeta(
            (prev) => ({
              ...prev,
              docs: {
                ...prev.docs,
                [targetPath]: {
                  ...prev.docs[targetPath],
                  authorship: remapped,
                },
              },
            }),
            { debounceMs: 700 }
          );
        }
      }
    },
    [persistMeta, scheduleDocumentSave]
  );

  const handlePrimaryContentChange = useCallback(
    (nextContent: string) => {
      if (!activePathRef.current) return;
      handleDocContentChange(activePathRef.current, nextContent);
    },
    [handleDocContentChange]
  );

  const handleExternalPaste = useCallback(
    (
      targetPath: string,
      span: { startLine: number; endLine: number; lineHash: string; snippet: string }
    ) => {
      persistMeta(
        (prev) => {
          const existing = prev.docs[targetPath] || {};
          const nextSpan: AuthorshipSpan = {
            startLine: span.startLine,
            endLine: span.endLine,
            source: 'paste',
            lineHash: span.lineHash,
            snippet: span.snippet,
            timestamp: new Date().toISOString(),
          };
          return {
            ...prev,
            docs: {
              ...prev.docs,
              [targetPath]: {
                ...existing,
                authorship: [...(existing.authorship || []), nextSpan],
              },
            },
          };
        },
        { debounceMs: 500 }
      );
    },
    [persistMeta]
  );

  const handleTypingActivity = useCallback(() => {
    if (!prefsRef.current.autoFadeChrome) return;
    lastMousePosRef.current = null;
    setIsTyping((prev) => (prev ? prev : true));
  }, []);

  // Defer derived telemetry so keystrokes always render at 120Hz before outline/stats/style recalculations
  const deferredContent = useDeferredValue(activeDoc?.content ?? '');
  const activeKind = activeDoc?.kind ?? 'markdown';

  const outline = useMemo(() => {
    if (!activeDoc) return [];
    if (activeKind === 'fountain') return parseFountain(deferredContent).scenes;
    if (activeKind === 'av') return parseAvScript(deferredContent, prefs.speakingWpm).beats;
    return extractMarkdownOutline(deferredContent);
  }, [activeDoc, activeKind, deferredContent, prefs.speakingWpm]);

  const styleIssues = useMemo(
    () =>
      activeDoc && prefs.styleCheck ? analyzeStyle(deferredContent, activeKind) : EMPTY_STYLE_ISSUES,
    [activeDoc, activeKind, deferredContent, prefs.styleCheck]
  );

  const stats = useMemo(
    () =>
      activeDoc
        ? computeCadenceStats(deferredContent, activeKind, prefs.speakingWpm)
        : {
            words: 0,
            spokenWords: 0,
            characters: 0,
            sentences: 0,
            paragraphs: 0,
            avgSentenceLength: 0,
            readingMinutes: 0,
            spokenDurationSec: 0,
            scriptPages: 0,
            sceneCount: 0,
            sentenceLengthVariance: 'balanced' as const,
          },
    [activeDoc, activeKind, deferredContent, prefs.speakingWpm]
  );

  // Retroactive revision stars changedLines Set<number>
  const changedLines = useMemo(() => {
    if (
      !activeDoc ||
      !activeRevisionBaselineId ||
      !revisionBaseline ||
      revisionBaseline.docPath !== activeDoc.path ||
      revisionBaseline.baselineId !== activeRevisionBaselineId
    ) {
      return undefined;
    }
    return computeLineDiffSet(revisionBaseline.content, deferredContent);
  }, [revisionBaseline, activeRevisionBaselineId, deferredContent, activeDoc]);

  // Active cursor line for Outline highlight
  const activeLine = useMemo(() => {
    if (!activeDoc) return 1;
    return offsetToLine(activeDoc.content, selection.start);
  }, [activeDoc, selection.start]);

  // Session word delta for whisper corner readout
  const sessionDeltaWords = useMemo(() => {
    if (!activeDoc) return 0;
    const key = `${getTodayKey()}:${activeDoc.path}`;
    const baseline = meta.sessionWordBaseline?.[key];
    if (baseline === undefined) return 0;
    return Math.max(0, stats.words - baseline);
  }, [activeDoc, meta.sessionWordBaseline, stats.words]);

  const activeVoice = useMemo(
    () => meta.voices.find((v) => v.id === activeDocMeta.voiceProfileId) || meta.voices[0],
    [meta.voices, activeDocMeta.voiceProfileId]
  );

  const pinnedContextDocs = useMemo(
    () =>
      documents.filter(
        (d) => d.path !== activeDoc?.path && Boolean(meta.docs[d.path]?.pinnedContext)
      ),
    [documents, activeDoc, meta.docs]
  );

  // Backlinks: scan workspace documents for [[WikiLinks]] targeting the active doc
  const backlinks = useMemo<BacklinkItem[]>(() => {
    if (!activeDoc) return [];
    const targetStem = stripDocExtension(activeDoc.name).toLowerCase();
    const targetPathNoExt = stripDocExtension(activeDoc.path).toLowerCase();
    const targetName = activeDoc.name.toLowerCase();
    const results: BacklinkItem[] = [];

    for (const doc of documents) {
      if (doc.path === activeDoc.path) continue;
      const links = extractWikiLinks(doc.content);
      const matchedLink = links.find((raw) => {
        const clean = raw.split('|')[0].split('#')[0].trim().toLowerCase();
        if (!clean) return false;
        return (
          clean === targetStem ||
          clean === targetPathNoExt ||
          clean === targetName ||
          stripDocExtension(clean) === targetStem
        );
      });
      if (!matchedLink) continue;
      const idx = doc.content.toLowerCase().indexOf(`[[${matchedLink.toLowerCase()}`);
      let excerpt = '';
      if (idx !== -1) {
        const start = Math.max(0, idx - 34);
        const end = Math.min(doc.content.length, idx + matchedLink.length + 52);
        excerpt = `${start > 0 ? '…' : ''}${doc.content
          .slice(start, end)
          .replace(/\s+/g, ' ')
          .trim()}${end < doc.content.length ? '…' : ''}`;
      }
      results.push({
        path: doc.path,
        title: stripDocExtension(doc.name),
        excerpt,
      });
    }
    return results;
  }, [activeDoc, documents]);

  // Document CRUD & Library Operations
  const handleCreateDoc = useCallback(
    async (kind: DocKind, preferredFolder?: string, explicitTitle?: string, initialContent?: string) => {
      await flushPendingSave(activePathRef.current);
      const ext = kind === 'fountain' ? '.fountain' : kind === 'av' ? '.av.md' : '.md';
      const defaultName =
        kind === 'fountain' ? 'Untitled Script' : kind === 'av' ? 'Untitled Video' : 'Untitled Draft';
      const baseName = (explicitTitle || defaultName).trim().replace(/[\\/]+/g, ' ') || defaultName;
      const folder =
        preferredFolder !== undefined
          ? preferredFolder
          : kind === 'markdown'
            ? 'Essays'
            : 'Scripts';
      const prefix = folder ? `${folder}/` : '';

      let suffix = 1;
      let candidate = `${prefix}${baseName}${ext}`;
      while (documentsRef.current.some((d) => d.path === candidate)) {
        suffix++;
        candidate = `${prefix}${baseName} ${suffix}${ext}`;
      }

      const starterContent =
        initialContent !== undefined
          ? initialContent
          : kind === 'fountain'
            ? `Title: ${baseName.toUpperCase()}\nAuthor: \n\nFADE IN:\n\nINT. LOCATION - DAY\n\n`
            : kind === 'av'
              ? `# ${baseName}\n\n## 01 — Hook\n\n[VISUAL: Opening frame]\n\n`
              : `# ${baseName}\n\n`;

      const { doc, folders: nextFolders } = await createDocumentOnDisk(
        rootPathRef.current,
        candidate,
        starterContent,
        documentsRef.current,
        folders
      );
      recordLocalSave(doc.path, doc.content);
      const nextDocs = [...documentsRef.current, doc];
      documentsRef.current = nextDocs;
      lastSnapshotHashRef.current.set(doc.path, fnv1aHash(doc.content));
      setFolders(nextFolders);
      setDocuments(nextDocs);
      handleSelectDoc(doc.path);
      scheduleGitRefresh();
      return doc;
    },
    [flushPendingSave, folders, handleSelectDoc, recordLocalSave, scheduleGitRefresh]
  );

  const handleRenameDoc = useCallback(
    async (oldPath: string, newPath: string) => {
      const cleanNew = newPath.trim();
      if (!cleanNew || oldPath === cleanNew) return;
      if (documentsRef.current.some((d) => d.path === cleanNew)) {
        showToast(`A document already exists at "${cleanNew}".`, { tone: 'warning' });
        return;
      }
      await flushPendingSave(oldPath);
      try {
        const updated = await renameDocumentOnDisk(
          rootPathRef.current,
          oldPath,
          cleanNew,
          documentsRef.current,
          metaRef.current
        );
        documentsRef.current = updated;
        setDocuments(updated);
        const newFolder = getFolderFromPath(cleanNew);
        if (newFolder) {
          setFolders((prev) => (prev.includes(newFolder) ? prev : [...prev, newFolder].sort()));
        }
        persistMeta((prev) => migrateMetaDocKey(prev, oldPath, cleanNew));
        if (activePathRef.current === oldPath) {
          activePathRef.current = cleanNew;
          setActivePath(cleanNew);
        }
        setSplitDocPath((prev) => (prev === oldPath ? cleanNew : prev));
        scheduleGitRefresh();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Rename failed.', { tone: 'warning' });
      }
    },
    [flushPendingSave, persistMeta, scheduleGitRefresh, showToast]
  );

  const handleMoveDoc = useCallback(
    async (oldPath: string, targetFolder: string) => {
      const doc = documentsRef.current.find((d) => d.path === oldPath);
      if (!doc) return;
      const newPath = targetFolder ? `${targetFolder}/${doc.name}` : doc.name;
      if (newPath === oldPath) return;
      await handleRenameDoc(oldPath, newPath);
    },
    [handleRenameDoc]
  );

  const handleDuplicateDoc = useCallback(
    async (path: string) => {
      const src = documentsRef.current.find((d) => d.path === path);
      if (!src) return;
      await flushPendingSave(path);
      try {
        const res = await duplicateDocument(
          rootPathRef.current,
          src,
          documentsRef.current,
          folders,
          metaRef.current
        );
        documentsRef.current = res.documents;
        setDocuments(res.documents);
        setFolders(res.folders);
        if (res.meta) {
          metaRef.current = res.meta;
          setMeta(res.meta);
        }
        handleSelectDoc(res.doc.path);
        showToast(`Duplicated "${src.name}"`);
        scheduleGitRefresh();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Duplicate failed.', { tone: 'warning' });
      }
    },
    [flushPendingSave, folders, handleSelectDoc, scheduleGitRefresh, showToast]
  );

  const handleRestoreTrashEntry = useCallback(
    async (entry: TrashedEntry) => {
      try {
        const restoredPath = await restoreTrashedEntry(rootPathRef.current, entry.id);
        await hydrateWorkspace(rootPathRef.current);
        if (restoredPath && !entry.isDir) {
          handleSelectDoc(restoredPath);
        } else if (restoredPath && entry.isDir) {
          const restoredChild = documentsRef.current.find((d) =>
            d.path.startsWith(`${restoredPath}/`)
          );
          if (restoredChild && !documentsRef.current.some((d) => d.path === activePathRef.current)) {
            handleSelectDoc(restoredChild.path);
          }
        }
        showToast(`Restored "${entry.name}"`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not restore item.', {
          tone: 'warning',
        });
      }
    },
    [handleSelectDoc, hydrateWorkspace, showToast]
  );

  const handleTrashDoc = useCallback(
    async (path: string) => {
      const pending = pendingSavesRef.current.get(path);
      if (pending) {
        window.clearTimeout(pending.timer);
        pendingSavesRef.current.delete(path);
      }
      try {
        const { documents: remaining, trashed } = await trashDocument(
          rootPathRef.current,
          path,
          documentsRef.current
        );
        documentsRef.current = remaining;
        setDocuments(remaining);
        if (activePathRef.current === path) {
          const fallback = remaining[0]?.path || '';
          activePathRef.current = fallback;
          setActivePath(fallback);
          setPendingDiff(null);
          setMarginNotes([]);
        }
        setSplitDocPath((prev) => (prev === path ? null : prev));
        void refreshTrash();
        scheduleGitRefresh();
        showToast(`Moved "${trashed.name}" to Trash`, {
          durationMs: 8000,
          undoLabel: 'Undo',
          onUndo: () => {
            void handleRestoreTrashEntry(trashed);
          },
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not move document to Trash.', {
          tone: 'warning',
        });
      }
    },
    [handleRestoreTrashEntry, refreshTrash, scheduleGitRefresh, showToast]
  );

  const handleRenameFolder = useCallback(
    async (oldFolder: string, newFolder: string) => {
      const cleanOld = oldFolder.trim().replace(/^\/+|\/+$/g, '');
      const cleanNew = newFolder.trim().replace(/^\/+|\/+$/g, '');
      if (!cleanOld || !cleanNew || cleanOld === cleanNew) return;

      const prefix = `${cleanOld}/`;
      const affectedDocs = documentsRef.current.filter((d) => d.path.startsWith(prefix));
      for (const d of affectedDocs) {
        await flushPendingSave(d.path);
      }

      try {
        const res = await renameFolderOnDisk(
          rootPathRef.current,
          cleanOld,
          cleanNew,
          documentsRef.current,
          folders,
          metaRef.current
        );
        documentsRef.current = res.documents;
        setDocuments(res.documents);
        setFolders(res.folders);
        if (res.meta) {
          metaRef.current = res.meta;
          setMeta(res.meta);
        }
        const remap = (p: string) =>
          p.startsWith(prefix) ? `${cleanNew}/${p.slice(prefix.length)}` : p;
        if (activePathRef.current.startsWith(prefix)) {
          const nextActive = remap(activePathRef.current);
          activePathRef.current = nextActive;
          setActivePath(nextActive);
        }
        setSplitDocPath((prev) => (prev && prev.startsWith(prefix) ? remap(prev) : prev));
        scheduleGitRefresh();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not rename folder.', {
          tone: 'warning',
        });
      }
    },
    [flushPendingSave, folders, scheduleGitRefresh, showToast]
  );

  const handleTrashFolder = useCallback(
    async (folderPath: string) => {
      const cleanFolder = folderPath.trim().replace(/^\/+|\/+$/g, '');
      if (!cleanFolder) return;
      const prefix = `${cleanFolder}/`;
      for (const [docPath, pending] of Array.from(pendingSavesRef.current.entries())) {
        if (docPath.startsWith(prefix)) {
          window.clearTimeout(pending.timer);
          pendingSavesRef.current.delete(docPath);
        }
      }
      try {
        const {
          documents: remaining,
          folders: remainingFolders,
          trashed,
        } = await trashFolderOnDisk(
          rootPathRef.current,
          cleanFolder,
          documentsRef.current,
          folders
        );
        documentsRef.current = remaining;
        setDocuments(remaining);
        setFolders(remainingFolders);
        if (activePathRef.current.startsWith(prefix)) {
          const fallback = remaining[0]?.path || '';
          activePathRef.current = fallback;
          setActivePath(fallback);
          setPendingDiff(null);
          setMarginNotes([]);
        }
        setSplitDocPath((prev) => (prev && prev.startsWith(prefix) ? null : prev));
        void refreshTrash();
        scheduleGitRefresh();
        showToast(`Moved folder "${trashed.name}" to Trash`, {
          durationMs: 8000,
          undoLabel: 'Undo',
          onUndo: () => {
            void handleRestoreTrashEntry(trashed);
          },
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not move folder to Trash.', {
          tone: 'warning',
        });
      }
    },
    [folders, handleRestoreTrashEntry, refreshTrash, scheduleGitRefresh, showToast]
  );

  const handleToggleMaterial = useCallback(
    (path: string) => {
      persistMeta((prev) => ({
        ...prev,
        docs: {
          ...prev.docs,
          [path]: { ...prev.docs[path], material: !prev.docs[path]?.material },
        },
      }));
    },
    [persistMeta]
  );

  const handleOpenSplitDoc = useCallback((path: string) => {
    setShowPreview(false);
    setSplitDocPath((prev) => {
      if (prev === path) {
        setFocusedPane('primary');
        return null;
      }
      if (path === activePathRef.current) {
        const other = documentsRef.current.find((d) => d.path !== path);
        if (!other) return prev;
        setFocusedPane('secondary');
        return other.path;
      }
      setFocusedPane('secondary');
      return path;
    });
  }, []);

  const handleToggleSplitDoc = useCallback(() => {
    if (splitDocPath) {
      setSplitDocPath(null);
      setFocusedPane('primary');
      return;
    }
    const other = documentsRef.current.find((d) => d.path !== activePathRef.current);
    if (!other) {
      showToast('Create a second document to open Split View.');
      return;
    }
    setShowPreview(false);
    setSplitDocPath(other.path);
    setFocusedPane('secondary');
  }, [splitDocPath, showToast]);

  const handleSwapSplitPanes = useCallback(() => {
    if (!splitDocPath || !activePathRef.current) return;
    const prevPrimary = activePathRef.current;
    const prevSecondary = splitDocPath;
    void flushPendingSave(prevPrimary);
    void flushPendingSave(prevSecondary);
    activePathRef.current = prevSecondary;
    setActivePath(prevSecondary);
    setSplitDocPath(prevPrimary);
    setPendingDiff(null);
    setMarginNotes([]);
  }, [splitDocPath, flushPendingSave]);

  const handleTogglePreview = useCallback(() => {
    setShowPreview((v) => {
      const next = !v;
      if (next) {
        setSplitDocPath(null);
        setFocusedPane('primary');
      }
      return next;
    });
  }, []);

  const handleToggleRawSource = useCallback(() => {
    if (activeKind === 'fountain') {
      const currentLive = prefsRef.current.liveFountainLayout ?? true;
      updatePrefs({ liveFountainLayout: !currentLive });
    } else {
      updatePrefs({ showMarkdownSyntax: !prefsRef.current.showMarkdownSyntax });
    }
  }, [activeKind, updatePrefs]);

  const isRawSource =
    activeKind === 'fountain'
      ? !(prefs.liveFountainLayout ?? true)
      : prefs.showMarkdownSyntax;

  // Snapshot copy & restore
  const handleOpenSnapshotAsCopy = async (snapshotContent: string, _label: string) => {
    if (!activeDoc) return;
    const cleanBase = stripDocExtension(activeDoc.name);
    await handleCreateDoc(activeDoc.kind, activeDoc.folder, `${cleanBase} (Copy)`, snapshotContent);
    setShowHistoryDrawer(false);
  };

  const handleRestoreSnapshot = async (snapshotContent: string, label: string) => {
    if (!activeDoc) return;
    if (backupConfigRef.current.localAutoSnapshot) {
      await createSnapshot(
        rootPathRef.current,
        activeDoc.path,
        `Pre-Restore Safety Snapshot (before "${label}")`,
        activeDoc.content
      ).catch(() => {});
    }
    handleDocContentChange(activeDoc.path, snapshotContent);
    setShowHistoryDrawer(false);
  };

  const handleCreateFolder = async (name: string) => {
    const nextFolders = await createFolderOnDisk(rootPathRef.current, name, folders);
    setFolders(nextFolders);
  };

  const handleOpenFolderDialog = async () => {
    const picked = await pickLocalFolder();
    if (picked) {
      await hydrateWorkspace(picked);
    }
  };

  // Local Git commit
  const handleGitCommit = useCallback(
    async (message: string) => {
      await flushAllPendingSaves();
      const res = await gitCommitWorkspace(rootPathRef.current, message);
      await refreshGitStatus();
      showToast(res.summary || `Committed ${res.sha.slice(0, 7)}`);
    },
    [flushAllPendingSaves, refreshGitStatus, showToast]
  );

  // Import Final Draft (.fdx) screenplay
  const handleImportFdxFile = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const xml = await file.text();
        const fountainContent = importFdxFile(xml);
        const title = file.name.replace(/\.(fdx|xml)$/i, '') || 'Imported Script';
        await handleCreateDoc('fountain', 'Scripts', title, fountainContent);
        showToast(`Imported "${title}.fountain"`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to import .fdx file.', {
          tone: 'warning',
        });
      }
    },
    [handleCreateDoc, showToast]
  );

  // Export document in any supported format (resolving Markdown /file.md Content Blocks)
  const handleExportFormat = useCallback(
    async (format: ExportFormat) => {
      if (!activeDoc) return;
      try {
        const exportDoc =
          activeDoc.kind === 'markdown'
            ? {
                ...activeDoc,
                content: resolveContentBlocks(
                  activeDoc.content,
                  documentsRef.current,
                  activeDoc.path
                ).resolvedContent,
              }
            : activeDoc;
        const res = await exportDocument({
          doc: exportDoc,
          format,
          speakingWpm: prefsRef.current.speakingWpm,
          includeNonPrinting: prefsRef.current.includeNonPrintingFountain,
        });
        if (!res.canceled && res.message) {
          showToast(res.message);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : `Export to .${format} failed.`, {
          tone: 'warning',
        });
      }
    },
    [activeDoc, showToast]
  );

  // Compile all non-Material documents in a folder into a unified manuscript
  const handleCompileFolder = useCallback(
    async (folderPath: string) => {
      const compiled = compileFolderDocuments(
        folderPath,
        documentsRef.current,
        metaRef.current.docs
      );
      if (compiled.includedDocs.length === 0) {
        showToast(`No non-Material documents found inside "${folderPath}".`, { tone: 'warning' });
        return;
      }
      await handleCreateDoc('markdown', '', `${compiled.title} (Compiled)`, compiled.content);
      setShowPreview(true);
      showToast(
        `Compiled ${compiled.includedDocs.length} ${compiled.includedDocs.length === 1 ? 'document' : 'documents'} from "${folderPath}"`
      );
    },
    [handleCreateDoc, showToast]
  );

  // Auto-start local MCP server when enabled in preferences & subscribe to live MCP agent events
  useEffect(() => {
    if (!isTauriRuntime() || !rootPath) return;
    const mcpPrefs = loadMcpPreferences();
    if (mcpPrefs.enabled) {
      void startMcpServer(rootPath, mcpPrefs.port, mcpPrefs.safetyMode).catch(() => {});
    }
  }, [rootPath]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let dispose: (() => void) | null = null;
    void subscribeMcpEvents({
      onProposeEdit: (payload) => {
        if (!payload?.path) return;
        const target = documentsRef.current.find((d) => d.path === payload.path);
        const orig = target?.content ?? payload.original ?? '';
        handleSelectDoc(payload.path);
        const hunks = computeDiffHunks(orig, payload.proposed);
        setPendingDiff({
          id: `mcp-diff-${Date.now()}`,
          docPath: payload.path,
          action: 'custom',
          label: `MCP · ${payload.agentName || 'Agent'}`,
          startOffset: 0,
          endOffset: orig.length,
          originalText: orig,
          proposedText: payload.proposed,
          rationale: payload.summary,
          provider: aiSettings.activeProvider,
          model: payload.agentName || 'MCP',
          baseContentHash: fnv1aHash(orig),
          hunks,
        });
        showToast(`Review proposed edit from ${payload.agentName || 'MCP Agent'}`);
      },
      onMarginComment: (payload) => {
        if (!payload?.path || !payload?.comment) return;
        persistMeta((prev) => {
          const existing = prev.docs[payload.path]?.marginComments || [];
          if (existing.some((c) => c.id === payload.comment.id)) return prev;
          return {
            ...prev,
            docs: {
              ...prev.docs,
              [payload.path]: {
                ...prev.docs[payload.path],
                marginComments: [payload.comment, ...existing],
              },
            },
          };
        });
        showToast(`New MCP margin comment on ${payload.path.split('/').pop()}`);
      },
      onStashShelf: (payload) => {
        if (!payload?.path || !payload?.item) return;
        persistMeta((prev) => {
          const existing = prev.docs[payload.path]?.shelf || [];
          if (existing.some((s) => s.id === payload.item.id)) return prev;
          return {
            ...prev,
            docs: {
              ...prev.docs,
              [payload.path]: {
                ...prev.docs[payload.path],
                shelf: [payload.item, ...existing],
              },
            },
          };
        });
        showToast(`Stashed "${payload.item.title}" to Shelf via MCP`);
      },
      onWorkspaceChanged: () => {
        void hydrateWorkspace(rootPathRef.current);
        scheduleGitRefresh();
      },
    }).then((unsub) => {
      dispose = unsub;
    });

    return () => {
      if (dispose) dispose();
    };
  }, [aiSettings.activeProvider, handleSelectDoc, hydrateWorkspace, persistMeta, scheduleGitRefresh, showToast]);

  // Sync active document & selection to local MCP server for `cadence://active`
  useEffect(() => {
    if (!isTauriRuntime() || !rootPath) return;
    const cursorLine = activeDoc
      ? activeDoc.content.slice(0, Math.max(0, selection.start)).split('\n').length
      : 1;
    const timer = window.setTimeout(() => {
      void syncMcpActiveContext(rootPath, activeDoc?.path || '', selection.text || '', cursorLine);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [rootPath, activeDoc, selection.start, selection.text]);

  // Drag-and-drop image asset into editor
  const handleDropAsset = useCallback(
    async (targetPath: string, file: File) => {
      const doc = documentsRef.current.find((d) => d.path === targetPath);
      if (!doc) return;
      try {
        const dataUrl = await fileToDataUrl(file);
        const safeName = sanitizeAssetFilename(file.name || 'image.png');
        const saved = await saveWorkspaceAsset(rootPathRef.current, `assets/${safeName}`, dataUrl);
        const alt = (file.name || 'image').replace(/\.[^.]+$/, '');
        const snippet = `![${alt}](${saved.relPath})`;
        const isPrimary = targetPath === activePathRef.current;
        const insertAt = isPrimary
          ? Math.max(0, Math.min(doc.content.length, selection.end))
          : doc.content.length;
        const before = doc.content.slice(0, insertAt);
        const after = doc.content.slice(insertAt);
        const prefix = before.length > 0 && !before.endsWith('\n') ? '\n\n' : '';
        const suffix = after.length > 0 && !after.startsWith('\n') ? '\n\n' : '\n';
        handleDocContentChange(targetPath, `${before}${prefix}${snippet}${suffix}${after}`);
        showToast(`Saved asset to ${saved.relPath}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not save dropped asset.', {
          tone: 'warning',
        });
      }
    },
    [handleDocContentChange, selection.end, showToast]
  );

  const workspaceTemplates = useMemo(() => listWorkspaceTemplates(documents), [documents]);

  // Open or create Daily Note (Daily/YYYY-MM-DD.md) with template & optional open-task carryover
  const handleOpenDailyNote = useCallback(
    async (isoDate?: string) => {
      let targetDate = new Date();
      if (isoDate) {
        const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (m) {
          targetDate = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        }
      }
      const dailyPath = getDailyNotePath(targetDate);
      const existing = documentsRef.current.find(
        (d) => d.path.toLowerCase() === dailyPath.toLowerCase()
      );
      if (existing) {
        handleSelectDoc(existing.path);
        return existing.path;
      }
      const built = buildDailyNoteContent(targetDate, documentsRef.current, {
        carryOverTasks: prefsRef.current.dailyTaskCarryover !== false,
      });
      const { doc, folders: nextFolders } = await createDocumentOnDisk(
        rootPathRef.current,
        dailyPath,
        built.content,
        documentsRef.current,
        folders
      );
      const nextDocs = [...documentsRef.current, doc];
      documentsRef.current = nextDocs;
      setFolders(nextFolders);
      setDocuments(nextDocs);
      handleSelectDoc(doc.path);
      scheduleGitRefresh();
      if (built.carriedCount > 0) {
        showToast(
          `Created ${formatIsoDate(targetDate)} · carried over ${built.carriedCount} open ${
            built.carriedCount === 1 ? 'task' : 'tasks'
          }`
        );
      } else {
        showToast(`Created Daily Note ${formatIsoDate(targetDate)}`);
      }
      return doc.path;
    },
    [folders, handleSelectDoc, scheduleGitRefresh, showToast]
  );

  // Prior daily note open tasks (computed ONLY when viewing a Daily Note)
  const priorDailyCarryover = useMemo(() => {
    if (!activeDoc) return { tasks: [] as string[], priorTitle: '' };
    const dailyDate = parseDailyNoteDate(activeDoc.path);
    if (!dailyDate) return { tasks: [] as string[], priorTitle: '' };
    const iso = formatIsoDate(dailyDate);
    const prior = findMostRecentPriorDailyDoc(documents, iso);
    if (!prior) return { tasks: [] as string[], priorTitle: '' };
    const existingSet = new Set(
      extractUnfinishedTasks(activeDoc.content).map((t) => t.toLowerCase())
    );
    const remaining = extractUnfinishedTasks(prior.content).filter(
      (t) => !existingSet.has(t.toLowerCase())
    );
    return {
      tasks: remaining,
      priorTitle: stripDocExtension(prior.name),
    };
  }, [activeDoc, documents]);

  const handleCarryOverDailyTasks = useCallback(() => {
    if (!activeDoc || priorDailyCarryover.tasks.length === 0) return;
    const block = `\n## Carried Over from [[${priorDailyCarryover.priorTitle}]]\n${priorDailyCarryover.tasks.join('\n')}\n`;
    handleDocContentChange(activeDoc.path, `${activeDoc.content.trimEnd()}\n${block}`);
    showToast(
      `Carried over ${priorDailyCarryover.tasks.length} open ${
        priorDailyCarryover.tasks.length === 1 ? 'task' : 'tasks'
      }`
    );
  }, [activeDoc, priorDailyCarryover, handleDocContentChange, showToast]);

  // WikiLink navigation (opens existing doc, routes YYYY-MM-DD to Daily Notes, or creates new note cleanly)
  const handleOpenWikiLink = useCallback(
    (rawTarget: string) => {
      const target = rawTarget.split('|')[0].split('#')[0].trim();
      if (!target) return;
      const lower = target.toLowerCase();
      const match = documentsRef.current.find((d) => {
        const stem = stripDocExtension(d.name).toLowerCase();
        const pathStem = stripDocExtension(d.path).toLowerCase();
        return stem === lower || pathStem === lower || d.name.toLowerCase() === lower;
      });
      if (match) {
        handleSelectDoc(match.path);
        return;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(target)) {
        void handleOpenDailyNote(target);
        return;
      }
      const targetFolder = activeDoc?.folder || 'Notes';
      void handleCreateDoc('markdown', targetFolder, target).then(() => {
        showToast(`Created [[${target}]]`);
      });
    },
    [activeDoc?.folder, handleCreateDoc, handleOpenDailyNote, handleSelectDoc, showToast]
  );

  // The Shelf handlers (note: EditorCanvas already removes selected text when Move to Shelf runs)
  const handleMoveToShelf = useCallback(
    (targetPath: string, text: string, _from: number, _to: number) => {
      const clean = text.trim();
      if (!clean) return;
      const firstLine = clean.split('\n')[0].replace(/^#+\s*/, '').trim();
      const title = firstLine.slice(0, 48) + (firstLine.length > 48 ? '…' : '');
      const item: ShelfItem = {
        id: `shelf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: title || 'Saved Cut',
        text: clean,
        createdAt: Date.now(),
      };
      persistMeta((prev) => {
        const existing = prev.docs[targetPath] || {};
        return {
          ...prev,
          docs: {
            ...prev.docs,
            [targetPath]: {
              ...existing,
              shelf: [item, ...(existing.shelf || [])],
            },
          },
        };
      });
    },
    [persistMeta]
  );

  const handleInsertShelfItem = useCallback(
    (item: ShelfItem) => {
      if (!activeDoc) return;
      const insertAt = Math.max(0, Math.min(activeDoc.content.length, selection.end));
      const before = activeDoc.content.slice(0, insertAt);
      const after = activeDoc.content.slice(insertAt);
      const prefix = before.length > 0 && !before.endsWith('\n') ? '\n\n' : '';
      const suffix = after.length > 0 && !after.startsWith('\n') ? '\n\n' : '';
      handleDocContentChange(activeDoc.path, `${before}${prefix}${item.text}${suffix}${after}`);
      showToast('Inserted snippet from Shelf');
    },
    [activeDoc, handleDocContentChange, selection.end, showToast]
  );

  const handleRemoveShelfItem = useCallback(
    (itemId: string) => {
      if (!activeDoc) return;
      persistMeta((prev) => {
        const existing = prev.docs[activeDoc.path] || {};
        return {
          ...prev,
          docs: {
            ...prev.docs,
            [activeDoc.path]: {
              ...existing,
              shelf: (existing.shelf || []).filter((s) => s.id !== itemId),
            },
          },
        };
      });
    },
    [activeDoc, persistMeta]
  );

  // Outline drag-to-reorder
  const handleReorderSection = useCallback(
    (fromLine: number, toLine: number) => {
      if (!activeDoc) return;
      let nextContent = activeDoc.content;
      if (activeDoc.kind === 'fountain') {
        nextContent = reorderFountainScene(activeDoc.content, fromLine, toLine);
      } else if (activeDoc.kind === 'av') {
        nextContent = reorderAvBeat(activeDoc.content, fromLine, toLine);
      } else {
        nextContent = reorderMarkdownSection(activeDoc.content, fromLine, toLine);
      }
      if (nextContent !== activeDoc.content) {
        handleDocContentChange(activeDoc.path, nextContent);
        showToast('Reordered outline section');
      }
    },
    [activeDoc, handleDocContentChange, showToast]
  );

  // Fountain Global Character Rename
  const handleGlobalRenameCharacter = useCallback(
    (oldName: string, newName: string, includeActionMentions: boolean) => {
      if (!activeDoc || activeDoc.kind !== 'fountain') return;
      const result = globalRenameCharacter(
        activeDoc.content,
        oldName,
        newName,
        includeActionMentions
      );
      if (result.content !== activeDoc.content) {
        handleDocContentChange(activeDoc.path, result.content);
        if (spotlightCharacter && spotlightCharacter.toUpperCase() === oldName.toUpperCase()) {
          setSpotlightCharacter(newName.toUpperCase());
        }
        showToast(
          `Renamed ${oldName} → ${newName} (${result.replacements} ${
            result.replacements === 1 ? 'occurrence' : 'occurrences'
          })`
        );
      }
    },
    [activeDoc, handleDocContentChange, showToast, spotlightCharacter]
  );

  // AV Asset Checklist toggle
  const handleToggleAssetCheck = useCallback(
    (assetId: string) => {
      if (!activeDoc) return;
      persistMeta((prev) => {
        const existing = prev.docs[activeDoc.path] || {};
        const current = new Set(existing.checkedAssets || []);
        if (current.has(assetId)) current.delete(assetId);
        else current.add(assetId);
        return {
          ...prev,
          docs: {
            ...prev.docs,
            [activeDoc.path]: {
              ...existing,
              checkedAssets: Array.from(current),
            },
          },
        };
      });
    },
    [activeDoc, persistMeta]
  );

  const handleUpdateActiveDocMeta = useCallback(
    (patch: Partial<DocMeta>) => {
      if (!activeDoc) return;
      persistMeta((prev) => ({
        ...prev,
        docs: {
          ...prev.docs,
          [activeDoc.path]: {
            ...prev.docs[activeDoc.path],
            ...patch,
          },
        },
      }));
    },
    [activeDoc, persistMeta]
  );

  // Cancel active AI request cleanly
  const handleCancelAi = useCallback(() => {
    if (aiAbortRef.current) {
      aiAbortRef.current.abort();
      aiAbortRef.current = null;
    }
    setAiBusy(false);
    setStreamingPreview('');
  }, []);

  // AI Editorial Passes (Streaming + Doc-Switch & Stale-Hash Protection)
  const handleRunEditorial = useCallback(
    async (action: EditorialActionId, customPrompt?: string) => {
      if (!activeDoc || aiBusy) return;

      const targetDoc = activeDoc;
      const requestDocPath = targetDoc.path;
      const baseContent = targetDoc.content;

      const hasSel = selection.text.trim().length > 0;
      const startOffset = hasSel ? selection.start : 0;
      const endOffset = hasSel ? selection.end : baseContent.length;
      const targetText = hasSel ? selection.text : baseContent;

      const controller = new AbortController();
      aiAbortRef.current = controller;

      setAiError(null);
      setAiBusy(true);
      setStreamingPreview('');
      setInspectorTab('ai');
      setShowInspector(true);

      try {
        if (action === 'critique') {
          const notes = await runMarginCritique({
            settings: aiSettings,
            docKind: targetDoc.kind,
            passage: targetText,
            voice: activeVoice,
            contextDocs: pinnedContextDocs,
          });
          if (activePathRef.current !== requestDocPath || controller.signal.aborted) {
            return;
          }
          setMarginNotes(notes);
          setPendingDiff(null);
        } else {
          const proposal = await runEditorialPassStream(
            {
              settings: aiSettings,
              action,
              docKind: targetDoc.kind,
              passage: targetText,
              surroundingExcerpt: baseContent,
              fullContent: baseContent,
              startOffset,
              endOffset,
              docPath: requestDocPath,
              voice: activeVoice,
              contextDocs: pinnedContextDocs,
              customInstruction: customPrompt,
            },
            {
              onDelta: (_delta, accumulated) => {
                if (activePathRef.current === requestDocPath && !controller.signal.aborted) {
                  setStreamingPreview(accumulated);
                }
              },
              signal: controller.signal,
            }
          );

          if (activePathRef.current !== requestDocPath || controller.signal.aborted) {
            return;
          }
          setLastAiUsage(proposal.usage ?? null);
          setPendingDiff(proposal);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'AI request failed.';
        if (/abort|cancel/i.test(msg)) return;
        if (activePathRef.current === requestDocPath) {
          setAiError(msg);
        }
      } finally {
        if (aiAbortRef.current === controller) {
          aiAbortRef.current = null;
          setAiBusy(false);
          setStreamingPreview('');
        }
      }
    },
    [activeDoc, aiBusy, selection, aiSettings, activeVoice, pinnedContextDocs]
  );

  // Safe AI Diff / Per-Hunk Application with Stale-Hash Verification & Auto Pre-AI Snapshot
  const applyProposal = useCallback(
    (proposal: DiffProposal, finalizedHunks?: DiffHunk[]) => {
      const targetPath = proposal.docPath || activePathRef.current;
      if (!targetPath || targetPath !== activePathRef.current) {
        setPendingDiff(null);
        return;
      }
      const liveDoc = documentsRef.current.find((d) => d.path === targetPath);
      if (!liveDoc) {
        setPendingDiff(null);
        return;
      }

      const mergedPassage =
        finalizedHunks && finalizedHunks.length > 0
          ? applyDiffHunks(proposal.originalText, finalizedHunks)
          : proposal.proposedText;

      if (mergedPassage === proposal.originalText) {
        setPendingDiff(null);
        return;
      }

      const liveContent = liveDoc.content;
      const liveHash = fnv1aHash(liveContent);
      let applyStart = proposal.startOffset;
      let applyEnd = proposal.endOffset;

      // Stale-offset guard: verify document didn't shift beneath an in-flight AI edit
      if (proposal.baseContentHash && liveHash !== proposal.baseContentHash) {
        const firstIdx = liveContent.indexOf(proposal.originalText);
        const lastIdx = firstIdx !== -1 ? liveContent.lastIndexOf(proposal.originalText) : -1;
        if (firstIdx !== -1 && firstIdx === lastIdx && proposal.originalText.length > 0) {
          // Safe unique relocation
          applyStart = firstIdx;
          applyEnd = firstIdx + proposal.originalText.length;
        } else {
          setAiError(
            'This document changed while the AI edit was running. Discard and re-run the pass so no edits are overwritten.'
          );
          showToast('Document changed mid-flight — skipped applying stale AI offsets.', {
            tone: 'warning',
            durationMs: 5500,
          });
          return;
        }
      }

      // Always take an automatic pre-AI snapshot first
      if (backupConfigRef.current.localAutoSnapshot) {
        void createSnapshot(
          rootPathRef.current,
          liveDoc.path,
          `Pre-AI Edit (${proposal.label})`,
          liveContent
        )
          .then((snap) => {
            patchBackupConfig({ lastLocalSnapshotAt: snap.createdAt });
          })
          .catch(() => {});
      }

      const clampedStart = Math.max(0, Math.min(liveContent.length, applyStart));
      const clampedEnd = Math.max(clampedStart, Math.min(liveContent.length, applyEnd));
      const before = liveContent.slice(0, clampedStart);
      const after = liveContent.slice(clampedEnd);
      const nextContent = `${before}${mergedPassage}${after}`;

      const startLine = offsetToLine(nextContent, clampedStart);
      const endLine = offsetToLine(nextContent, clampedStart + mergedPassage.length);

      handleDocContentChange(liveDoc.path, nextContent);
      persistMeta((prev) => {
        const existing = prev.docs[liveDoc.path] || {};
        const nextSpan: AuthorshipSpan = {
          startLine,
          endLine,
          source: 'ai-assisted',
          provider: proposal.provider,
          timestamp: new Date().toISOString(),
          lineHash: fnv1aHash(mergedPassage.slice(0, 120)),
          snippet: mergedPassage.slice(0, 80),
        };
        return {
          ...prev,
          docs: {
            ...prev.docs,
            [liveDoc.path]: {
              ...existing,
              authorship: [...(existing.authorship || []), nextSpan],
            },
          },
        };
      });
      setPendingDiff(null);
    },
    [handleDocContentChange, patchBackupConfig, persistMeta, showToast]
  );

  const handleAcceptDiff = useCallback(() => {
    if (!pendingDiff) return;
    applyProposal(pendingDiff);
  }, [pendingDiff, applyProposal]);

  const handleAcceptHunks = useCallback(
    (hunks: DiffHunk[]) => {
      if (!pendingDiff) return;
      applyProposal(pendingDiff, hunks);
    },
    [pendingDiff, applyProposal]
  );

  // Reusable Custom Checks & Anchored Margin Comment Threads
  const handleRunCustomCheck = useCallback(
    async (check: CustomCheck) => {
      if (!activeDoc || aiBusy) return;
      const targetDoc = activeDoc;
      const requestDocPath = targetDoc.path;
      setAiError(null);
      setAiBusy(true);
      setInspectorTab('ai');
      setShowInspector(true);

      try {
        const findings = await runCustomCheck(
          targetDoc,
          check,
          aiSettings,
          activeVoice,
          pinnedContextDocs
        );
        if (activePathRef.current !== requestDocPath) return;
        if (findings.length === 0) {
          showToast(`"${check.name}" found no issues.`);
          return;
        }
        persistMeta((prev) => {
          const existing = prev.docs[requestDocPath] || {};
          return {
            ...prev,
            docs: {
              ...prev.docs,
              [requestDocPath]: {
                ...existing,
                marginComments: [...findings, ...(existing.marginComments || [])],
              },
            },
          };
        });
        showToast(`${check.name}: ${findings.length} margin comments added`);
      } catch (err) {
        if (activePathRef.current === requestDocPath) {
          setAiError(err instanceof Error ? err.message : `Custom check "${check.name}" failed.`);
        }
      } finally {
        setAiBusy(false);
      }
    },
    [activeDoc, aiBusy, aiSettings, activeVoice, pinnedContextDocs, persistMeta, showToast]
  );

  const handleSaveCustomCheck = useCallback(
    (check: CustomCheck) => {
      persistMeta((prev) => {
        const list = prev.customChecks || [];
        const idx = list.findIndex((c) => c.id === check.id);
        const nextList = idx === -1 ? [...list, check] : list.map((c, i) => (i === idx ? check : c));
        return { ...prev, customChecks: nextList };
      });
    },
    [persistMeta]
  );

  const handleDeleteCustomCheck = useCallback(
    (checkId: string) => {
      persistMeta((prev) => ({
        ...prev,
        customChecks: (prev.customChecks || []).filter((c) => c.id !== checkId),
      }));
    },
    [persistMeta]
  );

  const handleJumpToQuote = useCallback(
    (quote: string, lineHint?: number) => {
      if (!activeDoc) return;
      const line = findQuoteLine(activeDoc.content, quote, lineHint);
      setJumpRequest({ line, seq: Date.now() });
    },
    [activeDoc]
  );

  const handleReplyMarginComment = useCallback(
    async (commentId: string, body: string) => {
      if (!activeDoc || !body.trim()) return;
      const targetPath = activeDoc.path;
      const targetComment = (metaRef.current.docs[targetPath]?.marginComments || []).find(
        (c) => c.id === commentId
      );
      if (!targetComment) return;

      const userReply = { author: 'user' as const, body: body.trim(), createdAt: Date.now() };
      persistMeta((prev) => {
        const existing = prev.docs[targetPath] || {};
        return {
          ...prev,
          docs: {
            ...prev.docs,
            [targetPath]: {
              ...existing,
              marginComments: (existing.marginComments || []).map((c) =>
                c.id === commentId ? { ...c, replies: [...(c.replies || []), userReply] } : c
              ),
            },
          },
        };
      });

      setAiBusy(true);
      setAiError(null);
      try {
        const aiReply = await replyToMarginComment({
          doc: activeDoc,
          comment: targetComment,
          userReply: body.trim(),
          settings: aiSettings,
          voice: activeVoice,
          contextDocs: pinnedContextDocs,
        });
        persistMeta((prev) => {
          const existing = prev.docs[targetPath] || {};
          return {
            ...prev,
            docs: {
              ...prev.docs,
              [targetPath]: {
                ...existing,
                marginComments: (existing.marginComments || []).map((c) =>
                  c.id === commentId ? { ...c, replies: [...(c.replies || []), aiReply] } : c
                ),
              },
            },
          };
        });
      } catch (err) {
        setAiError(err instanceof Error ? err.message : 'Could not reply to margin thread.');
      } finally {
        setAiBusy(false);
      }
    },
    [activeDoc, aiSettings, activeVoice, pinnedContextDocs, persistMeta]
  );

  const handleResolveMarginComment = useCallback(
    (commentId: string) => {
      if (!activeDoc) return;
      const targetPath = activeDoc.path;
      persistMeta((prev) => {
        const existing = prev.docs[targetPath] || {};
        return {
          ...prev,
          docs: {
            ...prev.docs,
            [targetPath]: {
              ...existing,
              marginComments: (existing.marginComments || []).map((c) =>
                c.id === commentId ? { ...c, resolved: !c.resolved } : c
              ),
            },
          },
        };
      });
    },
    [activeDoc, persistMeta]
  );

  const handleDismissMarginNote = useCallback((noteId: string) => {
    setMarginNotes((prev) => prev.filter((n) => n.id !== noteId));
  }, []);

  const handleReviseFromFeedback = useCallback(
    async (params: {
      quote: string;
      noteBody: string;
      scope: RevisionScope;
      steer?: string;
      lineHint?: number;
    }): Promise<FeedbackRevisionResult> => {
      if (!activeDoc) {
        throw new Error('No active document to revise.');
      }
      const res = await reviseFromFeedback({
        doc: activeDoc,
        quote: params.quote,
        noteBody: params.noteBody,
        scope: params.scope,
        steer: params.steer,
        lineHint: params.lineHint,
        settings: aiSettings,
        voice: activeVoice,
        contextDocs: pinnedContextDocs,
      });
      if (res.usage) {
        setLastAiUsage(res.usage);
      }
      return res;
    },
    [activeDoc, aiSettings, activeVoice, pinnedContextDocs]
  );

  const handleApplyFeedbackRevision = useCallback(
    (
      revision: FeedbackRevisionResult,
      dismissTarget?: { kind: 'note' | 'comment'; id: string }
    ) => {
      const targetPath = activePathRef.current;
      const liveDoc = documentsRef.current.find((d) => d.path === targetPath);
      if (!liveDoc) return;

      const liveContent = liveDoc.content;
      let start = revision.startOffset;
      let end = revision.endOffset;

      // Verify exact match at original offset; relocate safely if user edited elsewhere
      if (liveContent.slice(start, end) !== revision.originalSlice) {
        const idx = liveContent.indexOf(revision.originalSlice);
        if (idx === -1) {
          showToast('That passage changed since the revision was generated. Click Retry to refresh.', {
            tone: 'warning',
            durationMs: 4500,
          });
          return;
        }
        start = idx;
        end = idx + revision.originalSlice.length;
      }

      // Take automatic pre-AI snapshot
      if (backupConfigRef.current.localAutoSnapshot) {
        void createSnapshot(
          rootPathRef.current,
          liveDoc.path,
          `Pre-AI Edit (Revise ${revision.scope})`,
          liveContent
        )
          .then((snap) => {
            patchBackupConfig({ lastLocalSnapshotAt: snap.createdAt });
          })
          .catch(() => {});
      }

      const nextContent = `${liveContent.slice(0, start)}${revision.proposedSlice}${liveContent.slice(end)}`;
      const startLine = offsetToLine(nextContent, start);
      const endLine = offsetToLine(nextContent, start + revision.proposedSlice.length);

      handleDocContentChange(liveDoc.path, nextContent);
      persistMeta((prev) => {
        const existing = prev.docs[liveDoc.path] || {};
        const nextSpan: AuthorshipSpan = {
          startLine,
          endLine,
          source: 'ai-assisted',
          provider: revision.provider,
          timestamp: new Date().toISOString(),
          lineHash: fnv1aHash(revision.proposedSlice.slice(0, 120)),
          snippet: revision.proposedSlice.slice(0, 80),
        };
        const nextComments =
          dismissTarget?.kind === 'comment'
            ? (existing.marginComments || []).map((c) =>
                c.id === dismissTarget.id ? { ...c, resolved: true } : c
              )
            : existing.marginComments;
        return {
          ...prev,
          docs: {
            ...prev.docs,
            [liveDoc.path]: {
              ...existing,
              marginComments: nextComments,
              authorship: [...(existing.authorship || []), nextSpan],
            },
          },
        };
      });

      if (dismissTarget?.kind === 'note') {
        setMarginNotes((prev) => prev.filter((n) => n.id !== dismissTarget.id));
      }
      setJumpRequest({ line: startLine, seq: Date.now() });
      showToast(`Applied ${revision.scope} revision.`);
    },
    [handleDocContentChange, patchBackupConfig, persistMeta, showToast]
  );

  // Upgraded Quick Capture (Inbox, Today's Daily Note, Active Doc, or New Note + Task mode + Templates)
  const handleQuickCapture = useCallback(
    async (payload: QuickCapturePayload): Promise<string | void> => {
      const clean = payload.text.trim();
      const tagSuffix = payload.tag ? ` ${payload.tag}` : '';

      const formatCaptureBody = (raw: string): string => {
        if (!payload.asTask) return raw;
        return raw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) =>
            /^[-*+]\s+\[[ xX]\]\s+/.test(line) ? line : `- [ ] ${line}${tagSuffix}`
          )
          .join('\n');
      };

      if (payload.destination === 'new') {
        const chosenTpl = payload.templateId
          ? workspaceTemplates.find((t) => t.id === payload.templateId)
          : undefined;
        const baseTitle =
          payload.newTitle?.trim() ||
          (clean ? clean.split(/\r?\n/)[0].replace(/^#+\s*/, '').slice(0, 48).trim() : '') ||
          `Quick Note ${formatIsoDate()}`;
        const safeSlug = baseTitle.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Quick Note';
        const ext = chosenTpl?.kind === 'fountain' ? '.fountain' : chosenTpl?.kind === 'av' ? '.av.md' : '.md';
        let targetPath = `Notes/${safeSlug}${ext}`;
        let counter = 2;
        while (documentsRef.current.some((d) => d.path.toLowerCase() === targetPath.toLowerCase())) {
          targetPath = `Notes/${safeSlug} ${counter}${ext}`;
          counter++;
        }
        let bodyContent = '';
        if (chosenTpl) {
          const expanded = expandTemplate(chosenTpl.body, { title: baseTitle }).content;
          bodyContent = clean ? `${expanded.trimEnd()}\n\n${clean}${tagSuffix}\n` : expanded;
        } else {
          bodyContent = `# ${baseTitle}\n\n${clean}${tagSuffix}\n`;
        }
        const { doc, folders: nextFolders } = await createDocumentOnDisk(
          rootPathRef.current,
          targetPath,
          bodyContent,
          documentsRef.current,
          folders
        );
        const nextDocs = [...documentsRef.current, doc];
        documentsRef.current = nextDocs;
        setFolders(nextFolders);
        setDocuments(nextDocs);
        handleSelectDoc(doc.path);
        scheduleGitRefresh();
        return `Created ${doc.path}`;
      }

      if (!clean) return;

      if (payload.destination === 'inbox' && runtimeMode === 'remote') {
        await remoteQuickCapture(formatCaptureBody(clean), {
          tags: payload.tag ? [payload.tag] : undefined,
        });
        void hydrateWorkspace(rootPathRef.current);
        return 'Captured to Notes/Inbox.md';
      }

      const now = new Date();
      const stamp = now.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      const formattedBody = formatCaptureBody(clean);
      const entry = payload.asTask
        ? `\n${formattedBody}\n`
        : `\n### ${stamp}${tagSuffix}\n\n${formattedBody}\n`;

      if (payload.destination === 'daily') {
        const dailyPath = getDailyNotePath(now);
        const existingDaily = documentsRef.current.find(
          (d) => d.path.toLowerCase() === dailyPath.toLowerCase()
        );
        if (existingDaily) {
          handleDocContentChange(existingDaily.path, `${existingDaily.content.trimEnd()}\n${entry}`);
          await flushPendingSave(existingDaily.path);
          scheduleGitRefresh();
          return `Added to ${existingDaily.path}`;
        }
        const built = buildDailyNoteContent(now, documentsRef.current, {
          carryOverTasks: prefsRef.current.dailyTaskCarryover !== false,
        });
        const starter = `${built.content.trimEnd()}\n${entry}`;
        const { doc, folders: nextFolders } = await createDocumentOnDisk(
          rootPathRef.current,
          dailyPath,
          starter,
          documentsRef.current,
          folders
        );
        const nextDocs = [...documentsRef.current, doc];
        documentsRef.current = nextDocs;
        setFolders(nextFolders);
        setDocuments(nextDocs);
        scheduleGitRefresh();
        return `Added to ${doc.path}`;
      }

      if (payload.destination === 'active' && activePathRef.current) {
        const targetDoc = documentsRef.current.find((d) => d.path === activePathRef.current);
        if (targetDoc) {
          handleDocContentChange(targetDoc.path, `${targetDoc.content.trimEnd()}\n${entry}`);
          await flushPendingSave(targetDoc.path);
          scheduleGitRefresh();
          return `Appended to ${stripDocExtension(targetDoc.name)}`;
        }
      }

      const inboxPath = 'Notes/Inbox.md';
      const existingInbox = documentsRef.current.find((d) => d.path === inboxPath);
      if (existingInbox) {
        const nextContent = `${existingInbox.content.trimEnd()}\n${entry}`;
        handleDocContentChange(inboxPath, nextContent);
        await flushPendingSave(inboxPath);
      } else {
        const starter = `# Inbox\n${entry}`;
        const { doc, folders: nextFolders } = await createDocumentOnDisk(
          rootPathRef.current,
          inboxPath,
          starter,
          documentsRef.current,
          folders
        );
        const nextDocs = [...documentsRef.current, doc];
        documentsRef.current = nextDocs;
        setFolders(nextFolders);
        setDocuments(nextDocs);
      }
      scheduleGitRefresh();
      return 'Captured to Notes/Inbox.md';
    },
    [
      workspaceTemplates,
      runtimeMode,
      hydrateWorkspace,
      handleDocContentChange,
      handleSelectDoc,
      flushPendingSave,
      folders,
      scheduleGitRefresh,
    ]
  );

  // Vault-Wide Tasks Rollup handlers
  const handleToggleVaultTask = useCallback(
    (docPath: string, lineNumber: number) => {
      const target = documentsRef.current.find((d) => d.path === docPath);
      if (!target) return;
      const nextContent = toggleTaskAtLine(target.content, lineNumber);
      if (nextContent !== null) {
        handleDocContentChange(docPath, nextContent);
      }
    },
    [handleDocContentChange]
  );

  const handleJumpToVaultTask = useCallback(
    (docPath: string, lineNumber: number) => {
      if (activePathRef.current !== docPath) {
        handleSelectDoc(docPath);
      }
      window.setTimeout(() => {
        setJumpRequest({ line: lineNumber, seq: Date.now() });
      }, 60);
    },
    [handleSelectDoc]
  );

  // Lazy Unlinked Mentions scan (runs ONLY when Inspector is visible — zero typing overhead)
  const unlinkedMentions =
    showInspector && activeDocPath && unlinkedMentionsState.forPath === activeDocPath
      ? unlinkedMentionsState.items
      : [];

  useEffect(() => {
    if (!showInspector || !activeDocPath) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const targetDoc = documentsRef.current.find((d) => d.path === activeDocPath);
      if (!targetDoc) return;
      void scanUnlinkedMentions(rootPathRef.current, targetDoc, documentsRef.current).then(
        (items) => {
          if (!cancelled) {
            setUnlinkedMentionsState({ forPath: activeDocPath, items });
          }
        }
      );
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showInspector, activeDocPath, documents.length]);

  const handleLinkUnlinkedMention = useCallback(
    (mention: UnlinkedMentionItem) => {
      if (!activeDoc) return;
      const sourceDoc = documentsRef.current.find((d) => d.path === mention.docPath);
      if (!sourceDoc) return;
      const targetTitle = stripDocExtension(activeDoc.name);
      const nextContent = linkUnlinkedMentionInContent(
        sourceDoc.content,
        mention.lineNumber,
        mention.matchedText,
        targetTitle
      );
      if (!nextContent) return;
      handleDocContentChange(sourceDoc.path, nextContent);
      setUnlinkedMentionsState((prev) => ({
        ...prev,
        items: prev.items.filter(
          (m) => !(m.docPath === mention.docPath && m.lineNumber === mention.lineNumber)
        ),
      }));
      showToast(`Linked [[${targetTitle}]] in ${mention.docTitle}`);
    },
    [activeDoc, handleDocContentChange, showToast]
  );

  // Persistent Scratchpad persistence & actions
  useEffect(() => {
    try {
      localStorage.setItem('cadence.v1.scratchpad', scratchpadText);
    } catch {
      // ignore storage quota errors
    }
  }, [scratchpadText]);

  const handleInsertScratchpad = useCallback(
    (text: string) => {
      if (!activeDoc || !text.trim()) return;
      handleDocContentChange(activeDoc.path, `${activeDoc.content.trimEnd()}\n\n${text.trim()}\n`);
      showToast(`Inserted into ${stripDocExtension(activeDoc.name)}`);
    },
    [activeDoc, handleDocContentChange, showToast]
  );

  const handlePromoteScratchpad = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      await handleQuickCapture({ text: clean, destination: 'new' });
      setScratchpadText('');
      setShowScratchpad(false);
    },
    [handleQuickCapture]
  );

  // Track recently opened documents & sync to native macOS Dock right-click menu + Menu Bar Tray
  useEffect(() => {
    if (activePath) {
      const next = [activePath, ...recentPathsRef.current.filter((p) => p !== activePath)].slice(
        0,
        10
      );
      recentPathsRef.current = next;
      try {
        localStorage.setItem('cadence.v1.recentDocs', JSON.stringify(next));
      } catch {
        // ignore
      }
    }
    if (!isTauriRuntime() || documents.length === 0) return;
    const byPath = new Map(documents.map((d) => [d.path, d]));
    const ordered: WorkspaceDocument[] = [];
    for (const p of recentPathsRef.current) {
      const doc = byPath.get(p);
      if (doc) ordered.push(doc);
    }
    if (ordered.length < 8) {
      const seen = new Set(ordered.map((d) => d.path));
      const fallback = [...documents]
        .filter((d) => !seen.has(d.path))
        .sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0));
      for (const d of fallback) {
        ordered.push(d);
        if (ordered.length >= 8) break;
      }
    }
    const items = ordered.slice(0, 8).map((d) => ({
      title: stripDocExtension(d.name),
      path: d.path,
    }));
    void syncRecentDocumentsToNative(items, rootPath);
  }, [activePath, documents, rootPath]);

  // Sync optional Menu Bar Tray & macOS Global Quick Capture Hotkey preferences to Rust
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void setNativeMenubarTray(Boolean(prefs.showMenubarTray));
  }, [prefs.showMenubarTray]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void setNativeGlobalQuickCaptureHotkey(Boolean(prefs.globalQuickCaptureHotkey));
  }, [prefs.globalQuickCaptureHotkey]);

  // Listen to native Dock right-click menu, Menu Bar tray, Global Hotkey, and Finder Open With events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ kind: string; path?: string | null }>('cadence-native-action', (event) => {
          const { kind, path } = event.payload || {};
          if (kind === 'quick-capture') {
            setShowQuickCapture(true);
          } else if (kind === 'daily-note') {
            void handleOpenDailyNote();
          } else if (kind === 'new-note') {
            void handleCreateDoc('markdown');
          } else if (kind === 'open' && path) {
            if (documentsRef.current.some((d) => d.path === path)) {
              handleSelectDoc(path);
            }
          } else if (kind === 'open-external' && path) {
            const root = rootPathRef.current.replace(/\/+$/, '');
            const normalized = path.replace(/\\/g, '/');
            if (root && normalized.startsWith(`${root}/`)) {
              const rel = normalized.slice(root.length + 1);
              if (documentsRef.current.some((d) => d.path === rel)) {
                handleSelectDoc(rel);
              } else {
                void hydrateWorkspace(rootPathRef.current).then(() => handleSelectDoc(rel));
              }
            }
          }
        })
      )
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [handleCreateDoc, handleOpenDailyNote, handleSelectDoc, hydrateWorkspace]);

  // Remote Sign-Out
  const handleRemoteSignOut = useCallback(async () => {
    await flushAllPendingSaves();
    await logoutRemoteDevice();
    setNeedsPairing(true);
  }, [flushAllPendingSaves]);

  // Conflict Resolution Handlers (409 recovery without loops)
  const handleAcceptServerConflict = useCallback(() => {
    if (!conflictNotice) return;
    const { path, serverContent } = conflictNotice;
    const nowIso = new Date().toISOString();
    const updated = documentsRef.current.map((d) =>
      d.path === path ? { ...d, content: serverContent, updatedAt: nowIso } : d
    );
    documentsRef.current = updated;
    setDocuments(updated);
    setConflictNotice(null);
    setIsSaved(true);
    showToast(`Loaded latest desktop version of "${path}"`);
  }, [conflictNotice, showToast]);

  const handleKeepLocalConflict = useCallback(async () => {
    if (!conflictNotice) return;
    const { path, localContent } = conflictNotice;
    setConflictNotice(null);
    try {
      recordLocalSave(path, localContent);
      await remoteWriteDoc(path, localContent, true);
      setIsSaved(true);
      showToast(`Saved your local edits to "${path}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to overwrite remote draft.', {
        tone: 'warning',
      });
    }
  }, [conflictNotice, recordLocalSave, showToast]);

  const handleInspectConflictDiff = useCallback(() => {
    if (!conflictNotice) return;
    const { path, serverContent, localContent } = conflictNotice;
    if (activePathRef.current !== path) {
      handleSelectDoc(path);
    }
    const nowIso = new Date().toISOString();
    const updated = documentsRef.current.map((d) =>
      d.path === path ? { ...d, content: serverContent, updatedAt: nowIso } : d
    );
    documentsRef.current = updated;
    setDocuments(updated);
    setPendingDiff({
      id: `conflict-${Date.now()}`,
      action: 'custom',
      label: 'Conflict Merge (Keep Your Local Changes)',
      originalText: serverContent,
      proposedText: localContent,
      startOffset: 0,
      endOffset: serverContent.length,
      rationale:
        'Desktop version is loaded underneath. Keep or skip individual hunks of your local draft.',
      provider: aiSettings.activeProvider,
      model: 'Conflict Merge',
      docPath: path,
      baseContentHash: fnv1aHash(serverContent),
      hunks: computeDiffHunks(serverContent, localContent),
    });
    setConflictNotice(null);
  }, [conflictNotice, handleSelectDoc, aiSettings.activeProvider]);

  const handlePublished = (record: PublicationRecord) => {
    if (!activeDoc) return;
    persistMeta((prev) => {
      const existing = prev.docs[activeDoc.path] || {};
      return {
        ...prev,
        docs: {
          ...prev.docs,
          [activeDoc.path]: {
            ...existing,
            publications: {
              ...(existing.publications || {}),
              [record.provider]: record,
            },
          },
        },
      };
    });
  };

  const openSettingsAt = useCallback((tab: SettingsTabId) => {
    setSettingsTab(tab);
    setShowSettings(true);
  }, []);

  const handleToggleSidebar = useCallback(() => {
    setShowSidebar((v) => {
      const next = !v;
      if (next && isNarrowScreen()) setShowInspector(false);
      return next;
    });
  }, []);

  const openTrashModal = useCallback(() => {
    void refreshTrash();
    setShowTrashModal(true);
  }, [refreshTrash]);

  // Unified Cmd+K Command Palette commands
  const switcherCommands = useMemo<QuickSwitcherCommand[]>(() => {
    const sc = (id: ShortcutActionId): string | undefined =>
      formatActionShortcut(id, prefs, isMac) || undefined;

    const cmds: QuickSwitcherCommand[] = [
      {
        id: 'new-prose',
        label: 'New Prose Draft (.md)',
        category: 'Document',
        shortcut: sc('new-document'),
        keywords: 'create essay markdown note',
        run: () => void handleCreateDoc('markdown'),
      },
      {
        id: 'new-fountain',
        label: 'New Screenplay (.fountain)',
        category: 'Document',
        keywords: 'create script fountain film',
        run: () => void handleCreateDoc('fountain'),
      },
      {
        id: 'new-av',
        label: 'New AV Video Script (.av.md)',
        category: 'Document',
        keywords: 'create youtube video podcast script',
        run: () => void handleCreateDoc('av'),
      },
      {
        id: 'import-fdx',
        label: 'Import Final Draft (.fdx) Screenplay',
        category: 'Document',
        keywords: 'import fdx final draft fountain',
        run: () => fdxInputRef.current?.click(),
      },
      ...(activeDoc
        ? [
            {
              id: 'toggle-star-active-doc',
              label: meta.docs[activeDoc.path]?.favorite
                ? 'Unstar Active Document'
                : 'Star Active Document',
              category: 'Document',
              shortcut: sc('toggle-star-doc'),
              keywords: 'star pin favorite bookmark important doc',
              run: () => {
                const path = activeDoc.path;
                const nextStar = !meta.docs[path]?.favorite;
                persistMeta((prev) => ({
                  ...prev,
                  docs: {
                    ...prev.docs,
                    [path]: { ...prev.docs[path], favorite: nextStar },
                  },
                }));
                showToast(nextStar ? 'Starred document' : 'Removed star');
              },
            },
          ]
        : []),
      {
        id: 'quick-capture',
        label: 'Quick Capture to Inbox',
        category: 'Capture',
        shortcut: sc('quick-capture'),
        keywords: 'inbox note idea scratchpad',
        run: () => setShowQuickCapture(true),
      },
      {
        id: 'teleprompter',
        label: 'Open Interactive Teleprompter',
        category: 'Studio',
        shortcut: sc('open-teleprompter'),
        keywords: 'prompter roll speak camera wpm',
        run: () => {
          if (activeDoc) setShowTeleprompter(true);
        },
      },
      {
        id: 'toggle-sidebar',
        label: showSidebar ? 'Hide Left Library Sidebar' : 'Show Left Library Sidebar',
        category: 'View',
        shortcut: sc('toggle-sidebar'),
        keywords: 'sidebar left panel library folders files',
        run: handleToggleSidebar,
      },
      {
        id: 'toggle-inspector',
        label: showInspector ? 'Hide Right Panel (Inspector & AI)' : 'Show Right Panel (Inspector & AI)',
        category: 'View',
        shortcut: sc('toggle-inspector'),
        keywords: 'right panel inspector ai co-editor outline',
        run: () => {
          setShowInspector((v) => {
            const next = !v;
            if (next && isNarrowScreen()) setShowSidebar(false);
            return next;
          });
        },
      },
      {
        id: 'toggle-preview',
        label: showPreview ? 'Hide Formatted Preview' : 'Show Formatted Preview',
        category: 'View',
        shortcut: sc('toggle-preview'),
        keywords: 'preview reader formatted',
        run: handleTogglePreview,
      },
      {
        id: 'toggle-split',
        label: splitDocPath ? 'Close Split View' : 'Open Side-by-Side Split Editor',
        category: 'View',
        shortcut: sc('toggle-split'),
        keywords: 'split pane dual compare side by side',
        run: handleToggleSplitDoc,
      },
      ...(splitDocPath
        ? [
            {
              id: 'swap-split',
              label: 'Swap Split Editor Panes',
              category: 'View',
              keywords: 'swap left right split',
              run: handleSwapSplitPanes,
            },
          ]
        : []),
      {
        id: 'toggle-format-bar',
        label: showFormatBar ? 'Hide Formatting Bar (BIU)' : 'Show Formatting Bar (BIU)',
        category: 'View',
        shortcut: sc('toggle-format-bar'),
        keywords: 'formatting toolbar biu bold italic heading',
        run: () => setShowFormatBar((v) => !v),
      },
      {
        id: 'toggle-appearance',
        label: 'Open Appearance & Themes (Aa)',
        category: 'Appearance',
        shortcut: sc('toggle-appearance'),
        keywords: 'appearance theme font customizer aa',
        run: () => window.dispatchEvent(new CustomEvent('cadence:toggle-appearance')),
      },
      {
        id: 'toggle-raw',
        label: isRawSource ? 'Switch to Live Preview Mode' : 'Switch to Raw Source Mode',
        category: 'View',
        shortcut: sc('toggle-raw-source'),
        keywords: 'markdown syntax fountain margins raw source',
        run: handleToggleRawSource,
      },
      {
        id: 'print-pdf',
        label: 'Print / Save as PDF',
        category: 'Export',
        shortcut: `${modSymbol}P`,
        keywords: 'print pdf paper',
        run: () => window.print(),
      },
      {
        id: 'export-pdf',
        label: 'Export Typeset PDF (.pdf)',
        category: 'Export',
        keywords: 'pdf export download',
        run: () => void handleExportFormat('pdf'),
      },
      {
        id: 'export-docx',
        label: 'Export Word Document (.docx)',
        category: 'Export',
        keywords: 'word docx export',
        run: () => void handleExportFormat('docx'),
      },
      {
        id: 'export-epub',
        label: 'Export EPUB Book (.epub)',
        category: 'Export',
        keywords: 'epub ebook export',
        run: () => void handleExportFormat('epub'),
      },
      ...(activeKind === 'fountain'
        ? [
            {
              id: 'export-fdx',
              label: 'Export Final Draft (.fdx)',
              category: 'Export',
              keywords: 'final draft fdx screenplay',
              run: () => void handleExportFormat('fdx'),
            },
            {
              id: 'toggle-live-fountain',
              label:
                (prefs.liveFountainLayout ?? true)
                  ? 'Disable Live Screenplay Margins'
                  : 'Enable Live Screenplay Margins',
              category: 'View',
              keywords: 'courier screenplay margins wysiwym fountain',
              run: () => updatePrefs({ liveFountainLayout: !(prefs.liveFountainLayout ?? true) }),
            },
          ]
        : []),
      ...(activeKind === 'av'
        ? [
            {
              id: 'export-srt',
              label: 'Export Subtitles (.srt)',
              category: 'Export',
              keywords: 'subtitles captions srt youtube',
              run: () => void handleExportFormat('srt'),
            },
          ]
        : []),
      {
        id: 'open-daily-note',
        label: "Open Today's Daily Note",
        category: 'Quick Notes',
        shortcut: sc('daily-note'),
        keywords: 'daily note today journal log calendar',
        run: () => void handleOpenDailyNote(),
      },
      {
        id: 'open-quick-capture',
        label: 'Quick Capture…',
        category: 'Quick Notes',
        shortcut: sc('quick-capture'),
        keywords: 'quick capture inbox task daily note',
        run: () => setShowQuickCapture(true),
      },
      {
        id: 'open-vault-tasks',
        label: 'Tasks Across Notes',
        category: 'Quick Notes',
        shortcut: sc('vault-tasks'),
        keywords: 'tasks todo checklist checkboxes vault rollup',
        run: () => setShowVaultTasks(true),
      },
      {
        id: 'toggle-scratchpad',
        label: showScratchpad ? 'Hide Persistent Scratchpad' : 'Open Persistent Scratchpad',
        category: 'Quick Notes',
        shortcut: sc('toggle-scratchpad'),
        keywords: 'scratchpad notes pad floating drawer',
        run: () => setShowScratchpad((v) => !v),
      },
      ...(activeDoc && activeKind === 'markdown' && !parseFrontmatter(activeDoc.content)
        ? [
            {
              id: 'add-yaml-properties',
              label: 'Add YAML Properties to Note',
              category: 'Quick Notes',
              keywords: 'yaml frontmatter properties tags metadata',
              run: () => {
                const next = updateFrontmatterEntries(activeDoc.content, [
                  { key: 'date', value: formatIsoDate() },
                  { key: 'status', value: 'draft' },
                  { key: 'tags', value: [] },
                ]);
                handleDocContentChange(activeDoc.path, next);
                showToast('Added YAML properties');
              },
            },
          ]
        : []),
      ...workspaceTemplates.slice(0, 6).map((tpl) => ({
        id: `new-from-tpl-${tpl.id}`,
        label: `New from Template: ${tpl.name}`,
        category: 'Templates',
        keywords: `template new ${tpl.name.toLowerCase()}`,
        run: () => {
          void handleQuickCapture({
            text: '',
            destination: 'new',
            newTitle: tpl.name === 'Daily Note' ? formatIsoDate() : tpl.name,
            templateId: tpl.id,
          });
        },
      })),
      {
        id: 'toggle-authorship-marks',
        label: prefs.showAuthorship
          ? 'Hide AI & Paste Authorship Marks'
          : 'Show AI & Paste Authorship Marks',
        category: 'View',
        keywords: 'authorship ai paste gutter marks provenance toggle',
        run: () => updatePrefs({ showAuthorship: !prefs.showAuthorship }),
      },
      {
        id: 'ai-match-voice',
        label: 'Co-Editor: Match Voice',
        category: 'AI Co-Editor',
        shortcut: sc('match-voice'),
        keywords: 'ai voice rewrite edit',
        run: () => void handleRunEditorial('match-voice'),
      },
      {
        id: 'ai-tighten',
        label: 'Co-Editor: Tighten Prose',
        category: 'AI Co-Editor',
        keywords: 'ai tighten cut concise',
        run: () => void handleRunEditorial('tighten'),
      },
      {
        id: 'ai-dialogue',
        label: 'Co-Editor: Punch Up Dialogue',
        category: 'AI Co-Editor',
        keywords: 'ai dialogue subtext',
        run: () => void handleRunEditorial('punch-dialogue'),
      },
      {
        id: 'ai-spoken',
        label: 'Co-Editor: Smooth Spoken Flow',
        category: 'AI Co-Editor',
        keywords: 'ai spoken teleprompter cadence',
        run: () => void handleRunEditorial('spoken-flow'),
      },
      {
        id: 'ai-critique',
        label: 'Co-Editor: Margin Critique',
        category: 'AI Co-Editor',
        keywords: 'ai critique feedback margin notes',
        run: () => void handleRunEditorial('critique'),
      },
      ...THEME_CATALOG.map((t) => ({
        id: `theme-${t.id}`,
        label: `Theme: ${t.label} (${t.scheme === 'dark' ? 'Dark' : 'Light'})`,
        category: 'Appearance',
        keywords: `theme color ${t.scheme} ${t.id} ${t.label.toLowerCase()} ${t.description.toLowerCase()}`,
        run: () => updatePrefs({ theme: t.id, customTheme: undefined }),
      })),
      {
        id: 'focus-off',
        label: 'Focus Mode: Off',
        category: 'Focus',
        run: () => updatePrefs({ focusMode: 'off' }),
      },
      {
        id: 'focus-sentence',
        label: 'Focus Mode: Sentence',
        category: 'Focus',
        shortcut: sc('cycle-focus-mode'),
        run: () => updatePrefs({ focusMode: 'sentence' }),
      },
      {
        id: 'focus-paragraph',
        label: 'Focus Mode: Paragraph',
        category: 'Focus',
        run: () => updatePrefs({ focusMode: 'paragraph' }),
      },
      {
        id: 'open-history',
        label: 'Open Draft History & Rewind',
        category: 'Workspace',
        shortcut: sc('open-history'),
        keywords: 'snapshots history rewind versions',
        run: () => {
          if (activeDoc) setShowHistoryDrawer(true);
        },
      },
      ...(activeRevisionBaselineId
        ? [
            {
              id: 'clear-revision-stars',
              label: 'Clear Revision Stars (*) Baseline',
              category: 'Workspace',
              keywords: 'revision stars diff baseline clear',
              run: () => handleUpdateActiveDocMeta({ revisionBaselineId: undefined }),
            },
          ]
        : []),
      {
        id: 'open-publish',
        label: 'Open Publish & Export',
        category: 'Workspace',
        shortcut: sc('open-publish'),
        keywords: 'publish ghost wordpress github google docs export',
        run: () => {
          if (activeDoc) setShowPublishModal(true);
        },
      },
      {
        id: 'open-trash',
        label: `Open Trash (${trashEntries.length})`,
        category: 'Workspace',
        keywords: 'trash deleted restore recover',
        run: openTrashModal,
      },
      {
        id: 'open-shortcuts',
        label: 'Customize Keyboard Shortcuts',
        category: 'Workspace',
        keywords: 'keyboard shortcuts hotkeys keybindings remap',
        run: () => openSettingsAt('shortcuts'),
      },
      {
        id: 'open-settings',
        label: 'Open Studio Settings',
        category: 'Workspace',
        shortcut: sc('open-settings'),
        keywords: 'settings preferences ai keys remote backup',
        run: () => openSettingsAt('general'),
      },
      {
        id: 'open-mcp-settings',
        label: 'Configure Agents (MCP Server)',
        category: 'Workspace',
        keywords: 'mcp agent claude cursor codex antigravity server',
        run: () => openSettingsAt('mcp'),
      },
      ...(runtimeMode === 'remote'
        ? [
            {
              id: 'remote-sign-out',
              label: 'Sign Out of Paired Desktop',
              category: 'Remote Companion',
              keywords: 'logout disconnect unpair remote',
              run: () => void handleRemoteSignOut(),
            },
          ]
        : []),
    ];
    return cmds;
  }, [
    activeDoc,
    activeKind,
    activeRevisionBaselineId,
    handleCreateDoc,
    handleDocContentChange,
    handleExportFormat,
    handleOpenDailyNote,
    handleQuickCapture,
    handleRemoteSignOut,
    handleRunEditorial,
    handleSwapSplitPanes,
    handleTogglePreview,
    handleToggleRawSource,
    handleToggleSidebar,
    handleToggleSplitDoc,
    handleUpdateActiveDocMeta,
    isMac,
    isRawSource,
    meta.docs,
    modSymbol,
    openSettingsAt,
    openTrashModal,
    persistMeta,
    prefs,
    runtimeMode,
    showFormatBar,
    showInspector,
    showPreview,
    showScratchpad,
    showSidebar,
    showToast,
    splitDocPath,
    trashEntries.length,
    updatePrefs,
    workspaceTemplates,
  ]);

  // Global OS-Standard Keyboard Shortcuts with strict Modal & defaultPrevented Guards
  const anyModalOpen =
    showSettings ||
    showPublishModal ||
    showHistoryDrawer ||
    showVoiceModal ||
    showQuickSwitcher ||
    showTeleprompter ||
    showQuickCapture ||
    showVaultTasks ||
    showTrashModal;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      if (e.key === 'Escape') {
        if (showTrashModal) {
          e.preventDefault();
          setShowTrashModal(false);
        }
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;

      const curPrefs = prefsRef.current;
      const matches = (id: ShortcutActionId) =>
        matchesShortcutEvent(e, getShortcutBinding(id, curPrefs));

      // Modal guard: only allow QuickSwitcher shortcut to close QuickSwitcher when a modal is open
      if (anyModalOpen) {
        if (showQuickSwitcher && matches('quick-switcher')) {
          e.preventDefault();
          setShowQuickSwitcher(false);
        }
        return;
      }

      if (matches('quick-switcher')) {
        const activeEl = document.activeElement;
        const winSel = window.getSelection();
        if (
          activeEl &&
          activeEl.closest('#cadence-editor') &&
          winSel &&
          winSel.toString().length > 0 &&
          getShortcutBinding('quick-switcher', curPrefs) === 'Mod+K'
        ) {
          // EditorCanvas handles Cmd+K as Insert Link when text is selected
          return;
        }
        e.preventDefault();
        setShowQuickSwitcher((v) => !v);
      } else if (matches('toggle-sidebar')) {
        e.preventDefault();
        handleToggleSidebar();
      } else if (matches('toggle-inspector')) {
        e.preventDefault();
        setShowInspector((v) => {
          const next = !v;
          if (next && isNarrowScreen()) setShowSidebar(false);
          return next;
        });
      } else if (matches('toggle-preview')) {
        e.preventDefault();
        handleTogglePreview();
      } else if (matches('toggle-split')) {
        e.preventDefault();
        handleToggleSplitDoc();
      } else if (matches('toggle-format-bar')) {
        e.preventDefault();
        setShowFormatBar((v) => !v);
      } else if (matches('toggle-appearance')) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('cadence:toggle-appearance'));
      } else if (matches('toggle-raw-source')) {
        e.preventDefault();
        handleToggleRawSource();
      } else if (matches('cycle-focus-mode')) {
        e.preventDefault();
        const curIdx = FOCUS_CYCLE.indexOf(curPrefs.focusMode);
        const nextMode = FOCUS_CYCLE[(curIdx + 1) % FOCUS_CYCLE.length];
        updatePrefs({ focusMode: nextMode });
      } else if (matches('new-document')) {
        e.preventDefault();
        void handleCreateDoc('markdown');
      } else if (matches('search-library')) {
        e.preventDefault();
        setShowSidebar(true);
        window.requestAnimationFrame(() => {
          document.querySelector<HTMLInputElement>('.sidebar-search-input')?.focus();
        });
      } else if (matches('quick-capture')) {
        e.preventDefault();
        setShowQuickCapture((v) => !v);
      } else if (matches('daily-note')) {
        e.preventDefault();
        void handleOpenDailyNote();
      } else if (matches('vault-tasks')) {
        e.preventDefault();
        setShowVaultTasks((v) => !v);
      } else if (matches('toggle-scratchpad')) {
        e.preventDefault();
        setShowScratchpad((v) => !v);
      } else if (matches('toggle-star-doc')) {
        const curPath = activePathRef.current;
        if (curPath) {
          e.preventDefault();
          persistMeta((prev) => ({
            ...prev,
            docs: {
              ...prev.docs,
              [curPath]: { ...prev.docs[curPath], favorite: !prev.docs[curPath]?.favorite },
            },
          }));
        }
      } else if (matches('open-history')) {
        e.preventDefault();
        if (activePathRef.current) setShowHistoryDrawer((v) => !v);
      } else if (matches('open-publish')) {
        e.preventDefault();
        if (activePathRef.current) setShowPublishModal((v) => !v);
      } else if (matches('open-teleprompter')) {
        e.preventDefault();
        if (activePathRef.current) setShowTeleprompter((v) => !v);
      } else if (matches('match-voice')) {
        e.preventDefault();
        setInspectorTab('ai');
        setShowInspector(true);
        void handleRunEditorial('match-voice');
      } else if (matches('open-settings')) {
        e.preventDefault();
        openSettingsAt('general');
      } else if (
        // Quiet secondary alias: Cmd+\ also toggles Left Sidebar if Cmd+\ isn't bound elsewhere
        matchesShortcutEvent(e, 'Mod+\\') &&
        !SHORTCUT_DEFINITIONS.some((d) => getShortcutBinding(d.id, curPrefs) === 'Mod+\\')
      ) {
        e.preventDefault();
        handleToggleSidebar();
      } else if (matchesShortcutEvent(e, 'Mod+S')) {
        e.preventDefault();
        void handleSaveNow();
      } else if (matchesShortcutEvent(e, 'Mod+P')) {
        e.preventDefault();
        window.print();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    anyModalOpen,
    showQuickSwitcher,
    showTrashModal,
    handleCreateDoc,
    handleOpenDailyNote,
    handleRunEditorial,
    handleSaveNow,
    handleTogglePreview,
    handleToggleRawSource,
    handleToggleSidebar,
    handleToggleSplitDoc,
    openSettingsAt,
    persistMeta,
    updatePrefs,
  ]);

  if (needsPairing) {
    return (
      <RemotePairGate
        onPaired={() => {
          setNeedsPairing(false);
          void hydrateWorkspace();
        }}
      />
    );
  }

  if (loading) {
    return (
      <div
        className="studio-shell"
        style={{ alignItems: 'center', justifyContent: 'center', color: 'var(--ink-muted)' }}
      >
        Opening workspace…
      </div>
    );
  }

  const anyMobileDrawerOpen = showSidebar || showInspector;
  const isSplitVisible = Boolean(splitDoc && !showPreview && activeDoc);

  return (
    <div
      className={`studio-shell ${isTyping ? 'is-typing' : ''}`}
      onMouseMove={(e) => {
        if (!isTyping) return;
        const prev = lastMousePosRef.current;
        if (!prev) {
          lastMousePosRef.current = { x: e.clientX, y: e.clientY };
          return;
        }
        const dist = Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
        if (dist >= 18) {
          lastMousePosRef.current = null;
          setIsTyping(false);
        }
      }}
    >
      <input
        ref={fdxInputRef}
        type="file"
        accept=".fdx,.xml"
        style={{ display: 'none' }}
        onChange={(e) => void handleImportFdxFile(e)}
      />

      {anyMobileDrawerOpen && (
        <div
          className="mobile-drawer-scrim"
          onClick={() => {
            setShowSidebar(false);
            setShowInspector(false);
          }}
        />
      )}

      {showSidebar && (
        <Sidebar
          rootPath={rootPath}
          runtimeMode={runtimeMode}
          isMacDesktop={isMacDesktop}
          isFullscreen={isFullscreen}
          folders={folders}
          documents={documents}
          activePath={activeDoc?.path || ''}
          meta={meta}
          splitDocPath={splitDocPath}
          trashCount={trashEntries.length}
          gitStatus={gitStatus}
          onToggleSidebar={handleToggleSidebar}
          onSelectDoc={handleSelectDoc}
          onOpenSplitDoc={handleOpenSplitDoc}
          onCreateDoc={(kind, folder) => void handleCreateDoc(kind, folder)}
          onCreateFolder={(name) => void handleCreateFolder(name)}
          onRenameFolder={(oldPath, newPath) => void handleRenameFolder(oldPath, newPath)}
          onTrashFolder={(folderPath) => void handleTrashFolder(folderPath)}
          onCompileFolder={(folderPath) => void handleCompileFolder(folderPath)}
          onRenameDoc={(oldPath, newPath) => void handleRenameDoc(oldPath, newPath)}
          onDuplicateDoc={(path) => void handleDuplicateDoc(path)}
          onMoveDoc={(oldPath, targetFolder) => void handleMoveDoc(oldPath, targetFolder)}
          onToggleMaterial={handleToggleMaterial}
          onTrashDoc={(path) => void handleTrashDoc(path)}
          onDeleteDoc={(path) => void handleTrashDoc(path)}
          onOpenTrash={openTrashModal}
          onGitCommit={handleGitCommit}
          onToggleFavorite={(path) =>
            persistMeta((prev) => ({
              ...prev,
              docs: {
                ...prev.docs,
                [path]: { ...prev.docs[path], favorite: !prev.docs[path]?.favorite },
              },
            }))
          }
          onToggleContextPin={(path) =>
            persistMeta((prev) => ({
              ...prev,
              docs: {
                ...prev.docs,
                [path]: {
                  ...prev.docs[path],
                  pinnedContext: !prev.docs[path]?.pinnedContext,
                },
              },
            }))
          }
          onOpenFolderDialog={() => void handleOpenFolderDialog()}
          onOpenQuickSwitcher={() => setShowQuickSwitcher(true)}
          onOpenDailyNote={() => void handleOpenDailyNote()}
          onOpenVaultTasks={() => setShowVaultTasks(true)}
          onToggleScratchpad={() => setShowScratchpad((v) => !v)}
          scratchpadOpen={showScratchpad}
          externalTagFilter={externalTagFilter}
          keybindings={prefs.keybindings}
          updateBanner={
            availableUpdate?.available && availableUpdate.signedReady && availableUpdate.version
              ? {
                  version: availableUpdate.version,
                  installing: installingUpdate,
                  progressLabel:
                    updateProgress?.phase === 'installing'
                      ? 'Installing…'
                      : updateProgress?.percent != null
                        ? `Updating ${updateProgress.percent}%…`
                        : 'Downloading…',
                  onInstall: () => void handleInstallAvailableUpdate(),
                }
              : null
          }
        />
      )}

      <div className="main-column">
        <TopBar
          docName={activeDoc?.name || 'Workspace'}
          docKind={activeDoc?.kind || 'markdown'}
          isSaved={isSaved}
          isMacDesktop={isMacDesktop}
          isFullscreen={isFullscreen}
          prefs={prefs}
          showSidebar={showSidebar}
          showPreview={showPreview}
          showInspector={showInspector}
          showFormatBar={showFormatBar}
          showSplitDoc={Boolean(splitDocPath)}
          isRawSource={isRawSource}
          onToggleSidebar={handleToggleSidebar}
          onTogglePreview={handleTogglePreview}
          onToggleSplitDoc={handleToggleSplitDoc}
          onToggleRawSource={handleToggleRawSource}
          onOpenTeleprompter={() => {
            if (activeDoc) setShowTeleprompter(true);
          }}
          onOpenQuickCapture={() => setShowQuickCapture(true)}
          onToggleInspector={() => {
            setShowInspector((v) => {
              const next = !v;
              if (next && isNarrowScreen()) setShowSidebar(false);
              return next;
            });
          }}
          onToggleFormatBar={() => setShowFormatBar((v) => !v)}
          onUpdatePrefs={updatePrefs}
          onOpenHistory={() => {
            if (activeDoc) setShowHistoryDrawer(true);
          }}
          onOpenPublish={() => {
            if (activeDoc) setShowPublishModal(true);
          }}
          onOpenSettings={() => openSettingsAt('general')}
          onOpenShortcuts={() => openSettingsAt('shortcuts')}
          saveStatus={{
            isSaved,
            lastSavedAt: lastSavedAt || activeDoc?.updatedAt,
            saveError,
            manualSavePulse,
            runtimeMode,
            workspacePath: rootPath,
            docRelPath: activeDoc?.path,
            lastSnapshotAt: backupConfig.lastLocalSnapshotAt,
            localAutoSnapshot: backupConfig.localAutoSnapshot,
            githubEnabled: backupConfig.githubAutoBackup && connections.github.connected,
            githubRepo: backupConfig.githubBackupRepo,
            lastGithubBackupAt: backupConfig.lastGithubBackupAt,
            driveEnabled: backupConfig.driveAutoBackup && connections.google.connected,
            driveFolder: backupConfig.driveBackupFolder,
            lastDriveBackupAt: backupConfig.lastDriveBackupAt,
            isBackingUpRemote,
            remoteBackupError,
            intervalMinutes: backupConfig.intervalMinutes,
          }}
          onSaveNow={() => void handleSaveNow()}
          onBackupNow={() => void handleRunRemoteBackupNow()}
          onRevealActiveDoc={
            runtimeMode === 'tauri' && rootPath
              ? () => {
                  void revealInFileManager(rootPath, activeDoc?.path).catch(() => {});
                }
              : undefined
          }
          onOpenBackupSettings={() => openSettingsAt('connections')}
          onRenameDoc={
            activeDoc
              ? (newName) => {
                  const folder = getFolderFromPath(activeDoc.path);
                  const newPath = folder ? `${folder}/${newName}` : newName;
                  void handleRenameDoc(activeDoc.path, newPath);
                }
              : undefined
          }
        />

        {/* Remote 409 Conflict Recovery Banner */}
        {conflictNotice && (
          <div
            className="ai-notice"
            role="alert"
            style={{
              borderRadius: 0,
              borderLeft: 'none',
              borderRight: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 16px',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <span>{conflictNotice.message}</span>
            <div style={{ display: 'flex', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
              <button
                className="primary-btn"
                style={{ height: 26, fontSize: 11.5 }}
                onClick={handleInspectConflictDiff}
              >
                Review Diff
              </button>
              <button
                className="secondary-btn"
                style={{ height: 26, fontSize: 11.5 }}
                onClick={handleAcceptServerConflict}
              >
                Use Desktop Version
              </button>
              <button
                className="secondary-btn"
                style={{ height: 26, fontSize: 11.5 }}
                onClick={() => void handleKeepLocalConflict()}
              >
                Keep Local
              </button>
              <button
                className="secondary-btn"
                style={{ height: 26, fontSize: 11.5 }}
                onClick={() => setConflictNotice(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* External File Change Notice */}
        {externalNotice && !conflictNotice && (
          <div
            className="ai-notice"
            style={{
              borderRadius: 0,
              borderLeft: 'none',
              borderRight: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '7px 16px',
              gap: 10,
            }}
          >
            <span>{externalNotice}</span>
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              <button
                className="primary-btn"
                style={{ height: 26, fontSize: 11.5 }}
                onClick={() => {
                  setExternalNotice(null);
                  void hydrateWorkspace(rootPath);
                }}
              >
                Reload
              </button>
              <button
                className="secondary-btn"
                style={{ height: 26, fontSize: 11.5 }}
                onClick={() => setExternalNotice(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <div className="workspace-body">
          <div className={`stage-container ${showFormatBar ? 'has-format-bar' : ''}`}>
            {!activeDoc ? (
              /* Zero-Document Empty Workspace State (Never deadlocks on "Opening workspace…") */
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 32,
                }}
              >
                <div className="empty-studio-card">
                  <h2 style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 600 }}>
                    Begin a new draft
                  </h2>
                  <p style={{ margin: '0 0 22px', color: 'var(--ink-muted)', fontSize: 13.5 }}>
                    This workspace has no documents yet. Start writing in Prose, Screenplay, or AV
                    Script, or import an existing Final Draft file.
                  </p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
                    <button
                      className="primary-btn"
                      onClick={() => void handleCreateDoc('markdown')}
                    >
                      <FilePlus2 size={14} /> New Prose
                    </button>
                    <button
                      className="secondary-btn"
                      onClick={() => void handleCreateDoc('fountain')}
                    >
                      <Clapperboard size={14} /> New Screenplay
                    </button>
                    <button
                      className="secondary-btn"
                      onClick={() => void handleCreateDoc('av')}
                    >
                      <Video size={14} /> New AV Script
                    </button>
                    <button
                      className="secondary-btn"
                      onClick={() => fdxInputRef.current?.click()}
                    >
                      <FileUp size={14} /> Import .fdx
                    </button>
                    {isTauriRuntime() && (
                      <button
                        className="secondary-btn"
                        onClick={() => void handleOpenFolderDialog()}
                      >
                        <FolderOpen size={14} /> Open Folder
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <>
                <EditorCanvas
                  docPath={activeDoc.path}
                  content={activeDoc.content}
                  docKind={activeDoc.kind}
                  prefs={prefs}
                  showFormatBar={showFormatBar}
                  styleIssues={prefs.styleCheck ? styleIssues : EMPTY_STYLE_ISSUES}
                  authorshipSpans={
                    activeDocMeta.authorship && activeDocMeta.authorship.length > 0
                      ? activeDocMeta.authorship
                      : EMPTY_AUTHORSHIP_SPANS
                  }
                  changedLines={changedLines}
                  highlightCharacter={spotlightCharacter}
                  marginComments={activeDocMeta.marginComments || EMPTY_MARGIN_COMMENTS}
                  pendingDiff={pendingDiff}
                  aiBusy={aiBusy}
                  jumpToLineRequest={jumpRequest}
                  scrollToLine={scrollToLine}
                  writingGoalWords={activeDocMeta.goalWords ?? prefs.writingGoalWords}
                  sessionDeltaWords={sessionDeltaWords}
                  isSecondaryPane={false}
                  onFocusPane={() => setFocusedPane('primary')}
                  onChange={handlePrimaryContentChange}
                  onSelectionChange={setSelection}
                  onTypingActivity={handleTypingActivity}
                  onTriggerEditorial={(action) => void handleRunEditorial(action)}
                  onAcceptDiff={handleAcceptDiff}
                  onAcceptHunks={handleAcceptHunks}
                  onRejectDiff={() => setPendingDiff(null)}
                  onDiscardDiff={() => setPendingDiff(null)}
                  onCloseFormatBar={() => setShowFormatBar(false)}
                  onOpenWikiLink={handleOpenWikiLink}
                  onExternalPaste={(span) => handleExternalPaste(activeDoc.path, span)}
                  onMoveToShelf={(text, from, to) =>
                    handleMoveToShelf(activeDoc.path, text, from, to)
                  }
                  onScrollLine={showPreview ? setSyncScrollLine : undefined}
                  onDropAsset={(file) => void handleDropAsset(activeDoc.path, file)}
                  onToggleRawSyntax={handleToggleRawSource}
                  onOpenCraft={() => {
                    if (showInspector && inspectorTab === 'craft') {
                      setShowInspector(false);
                    } else {
                      setInspectorTab('craft');
                      setShowInspector(true);
                      if (isNarrowScreen()) setShowSidebar(false);
                    }
                  }}
                  onInlineAiPrompt={(prompt) => void handleRunEditorial('custom', prompt)}
                  documents={documents}
                  templates={workspaceTemplates}
                  onOpenSplitDoc={handleOpenSplitDoc}
                  onSelectTag={(tag) => {
                    setShowSidebar(true);
                    setExternalTagFilter({ tag, seq: Date.now() });
                  }}
                  onOpenDailyDate={(iso) => void handleOpenDailyNote(iso)}
                  priorDailyOpenTaskCount={priorDailyCarryover.tasks.length}
                  onCarryOverDailyTasks={handleCarryOverDailyTasks}
                />

                {/* Calm 2-Pane Split Editor */}
                {isSplitVisible && splitDoc && (
                  <div
                    className={`split-pane-column ${focusedPane === 'secondary' ? 'is-focused' : 'is-unfocused'}`}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      borderLeft: '1px solid var(--border-hairline)',
                      position: 'relative',
                    }}
                  >
                    <div
                      className="split-pane-header"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '6px 14px',
                        borderBottom: '1px solid var(--border-hairline)',
                        fontSize: 12,
                        color: 'var(--ink-muted)',
                        gap: 8,
                      }}
                    >
                      <span
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          fontWeight: 500,
                          color: 'var(--ink-primary)',
                        }}
                        title={splitDoc.path}
                      >
                        {splitDoc.name.replace(/\.(av\.md|fountain|md|txt)$/i, '')}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={handleSwapSplitPanes}
                          title="Swap left and right documents"
                          aria-label="Swap split panes"
                        >
                          <ArrowLeftRight size={13} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => {
                            setSplitDocPath(null);
                            setFocusedPane('primary');
                          }}
                          title="Close split editor"
                          aria-label="Close split editor"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>
                    <EditorCanvas
                      docPath={splitDoc.path}
                      content={splitDoc.content}
                      docKind={splitDoc.kind}
                      prefs={prefs}
                      showFormatBar={false}
                      styleIssues={EMPTY_STYLE_ISSUES}
                      authorshipSpans={
                        meta.docs[splitDoc.path]?.authorship?.length
                          ? meta.docs[splitDoc.path]!.authorship!
                          : EMPTY_AUTHORSHIP_SPANS
                      }
                      pendingDiff={null}
                      aiBusy={false}
                      jumpToLineRequest={null}
                      isSecondaryPane={true}
                      onFocusPane={() => setFocusedPane('secondary')}
                      onChange={(next) => handleDocContentChange(splitDoc.path, next)}
                      onSelectionChange={() => {}}
                      onTypingActivity={handleTypingActivity}
                      onTriggerEditorial={() => {}}
                      onAcceptDiff={() => {}}
                      onRejectDiff={() => {}}
                      onCloseFormatBar={() => {}}
                      onOpenWikiLink={handleOpenWikiLink}
                      onExternalPaste={(span) => handleExternalPaste(splitDoc.path, span)}
                      onMoveToShelf={(text, from, to) =>
                        handleMoveToShelf(splitDoc.path, text, from, to)
                      }
                      onDropAsset={(file) => void handleDropAsset(splitDoc.path, file)}
                      onToggleRawSyntax={handleToggleRawSource}
                    />
                  </div>
                )}

                {showPreview && (
                  <PreviewPane
                    docKind={activeDoc.kind}
                    content={activeDoc.content}
                    docPath={activeDoc.path}
                    workspaceDocuments={documents}
                    speakingWpm={prefs.speakingWpm}
                    includeNonPrintingFountain={prefs.includeNonPrintingFountain}
                    onToggleNonPrintingFountain={() =>
                      updatePrefs({
                        includeNonPrintingFountain: !prefs.includeNonPrintingFountain,
                      })
                    }
                    highlightCharacter={spotlightCharacter}
                    onHighlightCharacter={setSpotlightCharacter}
                    syncScrollLine={syncScrollLine}
                    onClickLine={(line) => setScrollToLine({ line, nonce: Date.now() })}
                    onOpenTeleprompter={() => setShowTeleprompter(true)}
                    onExportFormat={(fmt) => void handleExportFormat(fmt)}
                    onOpenWikiLink={handleOpenWikiLink}
                    onOpenPublish={() => setShowPublishModal(true)}
                  />
                )}

                {/* Remote sync status (stacked cleanly above EditorCanvas's bottom-left status pill) */}
                {runtimeMode === 'remote' && (
                  <div className="canvas-corner-left chrome-fade">
                    <span
                      className="corner-stat-pill"
                      title={
                        offlineQueuedCount > 0
                          ? `${offlineQueuedCount} change(s) queued for sync`
                          : remoteWsConnected
                            ? 'Connected to paired desktop'
                            : 'Offline — changes queued locally'
                      }
                    >
                      <span>
                        {offlineQueuedCount > 0
                          ? `${offlineQueuedCount} queued`
                          : remoteWsConnected
                            ? 'Live'
                            : 'Offline'}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="corner-stat-pill"
                      style={{ marginLeft: 6 }}
                      onClick={() => void handleRemoteSignOut()}
                      title="Sign out of paired desktop"
                      aria-label="Sign out of paired desktop"
                    >
                      <LogOut size={11} />
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {showInspector && activeDoc && (
            <RightInspector
              docKind={activeDoc.kind}
              content={activeDoc.content}
              outline={outline}
              stats={stats}
              styleIssues={styleIssues}
              voices={meta.voices}
              activeVoiceId={activeVoice?.id}
              pinnedContextDocs={pinnedContextDocs}
              aiSettings={aiSettings}
              prefs={prefs}
              docMeta={activeDocMeta}
              isRemoteMode={runtimeMode === 'remote'}
              hasSelection={selection.text.trim().length > 0}
              aiBusy={aiBusy}
              aiError={aiError}
              streamingPreview={streamingPreview}
              lastAiUsage={lastAiUsage}
              marginNotes={marginNotes}
              customChecks={meta.customChecks}
              marginComments={activeDocMeta.marginComments || EMPTY_MARGIN_COMMENTS}
              activeTab={inspectorTab}
              activeLine={activeLine}
              shelfItems={activeDocMeta.shelf || EMPTY_SHELF_ITEMS}
              backlinks={backlinks}
              unlinkedMentions={unlinkedMentions}
              onLinkUnlinkedMention={handleLinkUnlinkedMention}
              spotlightCharacter={spotlightCharacter}
              onTabChange={setInspectorTab}
              onUpdatePrefs={updatePrefs}
              onUpdateDocMeta={handleUpdateActiveDocMeta}
              onCancelAi={handleCancelAi}
              onRunCustomCheck={(check) => void handleRunCustomCheck(check)}
              onSaveCustomCheck={handleSaveCustomCheck}
              onDeleteCustomCheck={handleDeleteCustomCheck}
              onJumpToQuote={handleJumpToQuote}
              onReplyMarginComment={(id, body) => void handleReplyMarginComment(id, body)}
              onResolveMarginComment={handleResolveMarginComment}
              onDismissMarginNote={handleDismissMarginNote}
              onReviseFromFeedback={handleReviseFromFeedback}
              onApplyFeedbackRevision={handleApplyFeedbackRevision}
              onReorderSection={handleReorderSection}
              onInsertShelfItem={handleInsertShelfItem}
              onRemoveShelfItem={handleRemoveShelfItem}
              onSelectDoc={handleSelectDoc}
              onSpotlightCharacter={setSpotlightCharacter}
              onGlobalRenameCharacter={handleGlobalRenameCharacter}
              onToggleAssetCheck={handleToggleAssetCheck}
              onSelectVoice={(voiceProfileId) =>
                persistMeta((prev) => ({
                  ...prev,
                  docs: {
                    ...prev.docs,
                    [activeDoc.path]: { ...prev.docs[activeDoc.path], voiceProfileId },
                  },
                }))
              }
              onOpenVoiceStudio={() => setShowVoiceModal(true)}
              onOpenSettings={() => openSettingsAt('ai')}
              onRunEditorial={(action, customPrompt) => void handleRunEditorial(action, customPrompt)}
              onJumpToLine={(line) => setJumpRequest({ line, seq: Date.now() })}
              onUnpinContext={(path) =>
                persistMeta((prev) => ({
                  ...prev,
                  docs: {
                    ...prev.docs,
                    [path]: { ...prev.docs[path], pinnedContext: false },
                  },
                }))
              }
            />
          )}
        </div>
      </div>

      {/* Undo / Notification Toast */}
      {toast && (
        <div
          key={toast.id}
          className={`undo-toast ${toast.tone === 'warning' ? 'is-warning' : ''}`}
          role="status"
          aria-live="polite"
        >
          <span>{toast.message}</span>
          {toast.onUndo && (
            <button
              type="button"
              className="primary-btn"
              style={{ height: 26, fontSize: 11.5 }}
              onClick={() => {
                const fn = toast.onUndo;
                setToast(null);
                fn?.();
              }}
            >
              <RotateCcw size={12} /> {toast.undoLabel || 'Undo'}
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Trash Recovery Modal */}
      {showTrashModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Workspace Trash"
          onClick={() => setShowTrashModal(false)}
        >
          <div
            className="modal-panel"
            style={{ width: 'min(520px, 92vw)', maxHeight: '78vh', display: 'flex', flexDirection: 'column' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Trash2 size={15} />
                <h2 style={{ margin: 0, fontSize: 15 }}>Trash</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowTrashModal(false)}
                aria-label="Close Trash"
              >
                <X size={15} />
              </button>
            </div>
            <div style={{ padding: '14px 18px', overflowY: 'auto', flex: 1 }}>
              {trashEntries.length === 0 ? (
                <p style={{ color: 'var(--ink-muted)', fontSize: 13, margin: '12px 0' }}>
                  Trash is empty. Deleted drafts stay recoverable here.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {trashEntries.map((entry) => (
                    <div
                      key={entry.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        padding: '10px 12px',
                        borderRadius: 8,
                        border: '1px solid var(--border-hairline)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 500 }}>{entry.name}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                          {entry.originalPath}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="secondary-btn"
                        style={{ flexShrink: 0 }}
                        onClick={() => {
                          setShowTrashModal(false);
                          void handleRestoreTrashEntry(entry);
                        }}
                      >
                        <RotateCcw size={12} /> Restore
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showTeleprompter && activeDoc && (
        <TeleprompterModal
          open={showTeleprompter}
          doc={activeDoc}
          speakingWpm={prefs.speakingWpm}
          remoteState={remoteTeleprompterState}
          onBroadcastState={(state) => {
            void broadcastDesktopTeleprompterState(state);
          }}
          isDesktopTauri={isTauriRuntime()}
          onLiveEditJump={(line) => {
            setShowTeleprompter(false);
            setJumpRequest({ line, seq: Date.now() });
          }}
          onClose={() => setShowTeleprompter(false)}
        />
      )}

      {showQuickCapture && (
        <QuickCaptureModal
          open={showQuickCapture}
          onCapture={handleQuickCapture}
          onClose={() => setShowQuickCapture(false)}
          activeDocTitle={activeDoc ? stripDocExtension(activeDoc.name) : undefined}
          templates={workspaceTemplates}
        />
      )}

      {showVaultTasks && (
        <VaultTasksModal
          open={showVaultTasks}
          onClose={() => setShowVaultTasks(false)}
          rootPath={rootPath}
          documents={documents}
          onToggleTask={handleToggleVaultTask}
          onJumpToTask={handleJumpToVaultTask}
        />
      )}

      <ScratchpadDrawer
        open={showScratchpad}
        value={scratchpadText}
        onChange={setScratchpadText}
        onClose={() => setShowScratchpad(false)}
        onInsertIntoActiveDoc={activeDoc ? handleInsertScratchpad : undefined}
        onPromoteToNote={(txt) => void handlePromoteScratchpad(txt)}
      />

      {showVoiceModal && activeDoc && (
        <VoiceProfilesModal
          voices={meta.voices}
          activeDoc={activeDoc}
          aiSettings={aiSettings}
          onSaveVoices={(voices: VoiceProfile[], selectVoiceId?: string) => {
            persistMeta((prev) => ({
              ...prev,
              voices,
              docs: selectVoiceId
                ? {
                    ...prev.docs,
                    [activeDoc.path]: {
                      ...prev.docs[activeDoc.path],
                      voiceProfileId: selectVoiceId,
                    },
                  }
                : prev.docs,
            }));
          }}
          onClose={() => setShowVoiceModal(false)}
        />
      )}

      {showPublishModal && activeDoc && (
        <PublishModal
          doc={activeDoc}
          docMeta={activeDocMeta}
          connections={connections}
          speakingWpm={prefs.speakingWpm}
          includeNonPrinting={prefs.includeNonPrintingFountain}
          onUpdateTags={(tags) => handleUpdateActiveDocMeta({ tags })}
          onImportFdx={(title, fountainContent) => {
            setShowPublishModal(false);
            void handleCreateDoc('fountain', 'Scripts', title, fountainContent).then(() => {
              showToast(`Imported "${title}.fountain"`);
            });
          }}
          onPublished={handlePublished}
          onCreatePrePublishSnapshot={async () => {
            const snap = await createSnapshot(
              rootPathRef.current,
              activeDoc.path,
              'Pre-Publish Snapshot',
              activeDoc.content
            );
            patchBackupConfig({ lastLocalSnapshotAt: snap.createdAt });
          }}
          onOpenConnections={() => {
            setShowPublishModal(false);
            openSettingsAt('connections');
          }}
          onClose={() => setShowPublishModal(false)}
        />
      )}

      {showHistoryDrawer && activeDoc && (
        <DraftHistoryDrawer
          rootPath={rootPath}
          doc={activeDoc}
          backupConfig={backupConfig}
          connections={connections}
          revisionBaselineId={activeDocMeta.revisionBaselineId}
          gitStatus={gitStatus || undefined}
          onSetRevisionBaseline={(snapshotId) => {
            handleUpdateActiveDocMeta({ revisionBaselineId: snapshotId });
            if (snapshotId) {
              showToast('Revision Stars (*) enabled against selected snapshot');
            } else {
              showToast('Revision Stars (*) cleared');
            }
          }}
          onWorkspaceRestored={() => void hydrateWorkspace(rootPathRef.current)}
          onRestoreContent={handleRestoreSnapshot}
          onOpenAsCopy={handleOpenSnapshotAsCopy}
          onUpdateBackupConfig={handleUpdateBackupConfig}
          onClose={() => setShowHistoryDrawer(false)}
        />
      )}

      {showSettings && (
        <SettingsModal
          rootPath={rootPath}
          initialTab={settingsTab}
          aiSettings={aiSettings}
          prefs={prefs}
          connections={connections}
          backupConfig={backupConfig}
          remoteConfig={remoteConfig}
          gitStatus={gitStatus || undefined}
          onOpenHistory={() => {
            setShowSettings(false);
            if (activePathRef.current) setShowHistoryDrawer(true);
          }}
          onRefreshWorkspace={() => void hydrateWorkspace(rootPathRef.current)}
          onOpenDoc={(path) => {
            setShowSettings(false);
            handleSelectDoc(path);
          }}
          onSaveAI={(next) => {
            setAiSettings(next);
            saveAISettings(next);
          }}
          onUpdatePrefs={updatePrefs}
          onUpdateConnections={handleUpdateConnections}
          onUpdateBackupConfig={handleUpdateBackupConfig}
          onUpdateRemoteConfig={handleUpdateRemoteConfig}
          initialUpdateStatus={availableUpdate}
          onBeforeInstallUpdate={flushAllPendingSaves}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showQuickSwitcher && (
        <QuickSwitcher
          documents={documents}
          activePath={activeDoc?.path || ''}
          docMeta={meta.docs}
          commands={switcherCommands}
          onCreateFromQuery={(title, kind) => {
            setShowQuickSwitcher(false);
            void handleCreateDoc(kind, undefined, title);
          }}
          onSelect={handleSelectDoc}
          onClose={() => setShowQuickSwitcher(false)}
        />
      )}
    </div>
  );
}

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type {
  AIProviderId,
  AIProviderSettings,
  AppPreferences,
  AuthorshipSpan,
  BackupConfig,
  ConnectionsState,
  DiffProposal,
  DocKind,
  EditorialActionId,
  MarginNote,
  PublicationRecord,
  RemoteServerConfig,
  SidecarMetadata,
  StyleIssue,
  VoiceProfile,
  WorkspaceDocument,
} from './types';
import {
  createDocumentOnDisk,
  createFolderOnDisk,
  deleteDocumentOnDisk,
  isTauriRuntime,
  loadAISettings,
  loadPreferences,
  loadWorkspace,
  pickLocalFolder,
  saveAISettings,
  saveDocumentContent,
  savePreferences,
  saveSidecarMeta,
} from './services/storage';
import { loadConnections, saveConnections } from './services/publishing';
import {
  createSnapshot,
  loadBackupConfig,
  runDriveBackup,
  runGithubBackup,
  saveBackupConfig,
  startDiskWatcher,
} from './services/backup';
import {
  RemoteConflictError,
  checkRemoteSession,
  connectRemoteWebSocket,
  detectRemoteCompanionMode,
  flushOfflineQueue,
  loadOfflineQueue,
  loadRemoteConfig,
  saveRemoteConfig,
  startRemoteServer,
  syncDesktopAiBridge,
} from './services/remoteClient';
import { extractMarkdownOutline } from './services/markdown';
import { parseFountain } from './services/fountain';
import { formatDuration, parseAvScript } from './services/avScript';
import { analyzeStyle, computeCadenceStats } from './services/styleEngine';
import {
  detectLocalTools,
  isAIProviderReady,
  runEditorialPass,
  runMarginCritique,
} from './services/aiClient';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { EditorCanvas } from './components/EditorCanvas';
import { PreviewPane } from './components/PreviewPane';
import { RightInspector } from './components/RightInspector';
import { VoiceProfilesModal } from './components/VoiceProfilesModal';
import { SettingsModal, type SettingsTabId } from './components/SettingsModal';
import { QuickSwitcher } from './components/QuickSwitcher';
import { PublishModal } from './components/PublishModal';
import { DraftHistoryDrawer } from './components/DraftHistoryDrawer';
import { RemotePairGate } from './components/RemotePairGate';

const EMPTY_STYLE_ISSUES: StyleIssue[] = [];
const EMPTY_AUTHORSHIP_SPANS: AuthorshipSpan[] = [];

const ACTION_LABELS: Record<EditorialActionId, string> = {
  'match-voice': 'Match Voice',
  tighten: 'Tighten',
  'punch-dialogue': 'Punch Up Dialogue',
  'spoken-flow': 'Spoken Flow',
  critique: 'Margin Critique',
  custom: 'Custom Edit',
};

function offsetToLine(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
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

export default function App() {
  const isMacDesktop = useMemo(() => isMacDesktopApp(), []);
  const [rootPath, setRootPath] = useState('');
  const [runtimeMode, setRuntimeMode] = useState<'tauri' | 'remote' | 'browser'>('browser');
  const [needsPairing, setNeedsPairing] = useState(false);
  const [remoteWsConnected, setRemoteWsConnected] = useState(false);
  const [offlineQueuedCount, setOfflineQueuedCount] = useState(() => loadOfflineQueue().length);

  const [folders, setFolders] = useState<string[]>([]);
  const [documents, setDocuments] = useState<WorkspaceDocument[]>([]);
  const [meta, setMeta] = useState<SidecarMetadata>({ version: 1, docs: {}, voices: [] });
  const [activePath, setActivePath] = useState('');
  const activePathRef = useRef('');
  useEffect(() => {
    activePathRef.current = activePath;
  }, [activePath]);
  const [loading, setLoading] = useState(true);
  const [isSaved, setIsSaved] = useState(true);

  const [prefs, setPrefs] = useState<AppPreferences>(() => loadPreferences());
  const [aiSettings, setAiSettings] = useState<AIProviderSettings>(() => loadAISettings());
  const [connections, setConnections] = useState<ConnectionsState>(() => loadConnections());
  const [backupConfig, setBackupConfig] = useState<BackupConfig>(() => loadBackupConfig());
  const [remoteConfig, setRemoteConfig] = useState<RemoteServerConfig>(() => loadRemoteConfig());

  // Layout toggles: open calm with right inspector collapsed until summoned; library open on desktop
  const [showSidebar, setShowSidebar] = useState(() => !isNarrowScreen());
  const [showPreview, setShowPreview] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [showFormatBar, setShowFormatBar] = useState(() => isNarrowScreen());
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('general');
  const [showVoiceModal, setShowVoiceModal] = useState(false);
  const [showQuickSwitcher, setShowQuickSwitcher] = useState(false);
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);

  // External file-change / conflict notice (iCloud, Dropbox, or remote phone edit)
  const [externalNotice, setExternalNotice] = useState<string | null>(null);

  // Typing flow auto-fade state
  const [isTyping, setIsTyping] = useState(false);
  const typingTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const lastLocalSaveRef = useRef<number>(0);

  // Selection & Editorial state
  const [selection, setSelection] = useState({ start: 0, end: 0, text: '' });
  const [pendingDiff, setPendingDiff] = useState<DiffProposal | null>(null);
  const [marginNotes, setMarginNotes] = useState<MarginNote[]>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [jumpRequest, setJumpRequest] = useState<{ line: number; seq: number } | null>(null);

  // Sync theme to <html>
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', prefs.theme);
  }, [prefs.theme]);

  // Initial local/remote workspace boot
  const hydrateWorkspace = useCallback(async (explicitRoot?: string) => {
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
      setRootPath(ws.rootPath);
      setRuntimeMode(ws.mode);
      setFolders(ws.folders);
      setDocuments(ws.documents);
      setMeta(ws.meta);
      setActivePath((prev) =>
        ws.documents.some((d) => d.path === prev) ? prev : ws.documents[0]?.path || ''
      );
    } catch (err) {
      if (err instanceof Error && err.message === 'UNAUTHORIZED') {
        setNeedsPairing(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    hydrateWorkspace();
  }, [hydrateWorkspace]);

  // Desktop mode: sync AI bridge & auto-start Companion Server if enabled
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void syncDesktopAiBridge(aiSettings);
  }, [aiSettings]);

  // Desktop mode: if no AI provider is configured yet, silently auto-select a ready local CLI, Ollama, or OpenRouter OAuth
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const initial = loadAISettings();
    if (isAIProviderReady(initial)) return;
    let cancelled = false;
    void (async () => {
      try {
        const report = await detectLocalTools();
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

  // Desktop mode: watch local disk folder AND remote phone edits
  useEffect(() => {
    if (!rootPath || runtimeMode !== 'tauri') return;
    let active = true;
    let cleanupDisk: (() => void) | null = null;
    let cleanupRemote: (() => void) | null = null;

    startDiskWatcher(rootPath, (relPath) => {
      if (!active) return;
      if (Date.now() - lastLocalSaveRef.current < 2000) return;
      if (relPath !== activePathRef.current) {
        // Silently sync non-active files in the background without interrupting flow
        loadWorkspace(rootPath)
          .then((ws) => {
            if (!active) return;
            setFolders(ws.folders);
            setDocuments((prev) =>
              ws.documents.map((fresh) => {
                if (fresh.path === activePathRef.current) {
                  return prev.find((p) => p.path === fresh.path) || fresh;
                }
                return fresh;
              })
            );
          })
          .catch(() => {});
        return;
      }
      setExternalNotice(`"${relPath}" changed on disk.`);
    })
      .then((unlisten) => {
        if (active) cleanupDisk = unlisten;
        else unlisten();
      })
      .catch(() => {});

    import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ path?: string; source?: string }>('cadence://remote-change', (ev) => {
          if (!active) return;
          const who = ev.payload?.source || 'Remote device';
          const p = ev.payload?.path || 'workspace';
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
      cleanupDisk?.();
      cleanupRemote?.();
    };
  }, [rootPath, runtimeMode]);

  // Remote Companion Mode: WebSocket live sync + offline queue flushing
  useEffect(() => {
    if (runtimeMode !== 'remote' || needsPairing) return;

    const flush = () => {
      flushOfflineQueue()
        .then(({ remaining }) => setOfflineQueuedCount(remaining))
        .catch(() => {});
    };

    const disconnect = connectRemoteWebSocket(
      (evt) => {
        if (evt.type === 'doc-updated' && evt.path) {
          if (Date.now() - lastLocalSaveRef.current < 1200) return;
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
  }, [runtimeMode, needsPairing]);

  // Periodic background cloud backup in Tauri desktop mode
  useEffect(() => {
    if (!rootPath || !isTauriRuntime()) return;
    if (!backupConfig.githubAutoBackup && !backupConfig.driveAutoBackup) return;
    const ms = Math.max(5, backupConfig.intervalMinutes || 10) * 60 * 1000;
    const timer = window.setInterval(async () => {
      if (backupConfig.githubAutoBackup && connections.github.connected) {
        const res = await runGithubBackup(rootPath, backupConfig.githubBackupRepo);
        if (res.ok) {
          setBackupConfig((prev) => {
            const next = { ...prev, lastGithubBackupAt: res.timestamp };
            saveBackupConfig(next);
            return next;
          });
        }
      }
      if (backupConfig.driveAutoBackup && connections.google.connected) {
        const res = await runDriveBackup(rootPath, backupConfig.driveBackupFolder);
        if (res.ok) {
          setBackupConfig((prev) => {
            const next = { ...prev, lastDriveBackupAt: res.timestamp };
            saveBackupConfig(next);
            return next;
          });
        }
      }
    }, ms);
    return () => window.clearInterval(timer);
  }, [rootPath, backupConfig, connections]);

  const activeDoc = useMemo(
    () => documents.find((d) => d.path === activePath) || documents[0],
    [documents, activePath]
  );

  // Clear stale diff / notes when switching documents (and auto-close mobile sidebar drawer)
  const handleSelectDoc = useCallback((path: string) => {
    setActivePath(path);
    setPendingDiff(null);
    setMarginNotes([]);
    setAiError(null);
    if (isNarrowScreen()) {
      setShowSidebar(false);
    }
  }, []);

  const updatePrefs = useCallback((patch: Partial<AppPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePreferences(next);
      return next;
    });
  }, []);

  const handleUpdateConnections = useCallback((next: ConnectionsState) => {
    setConnections(next);
    saveConnections(next);
  }, []);

  const handleUpdateBackupConfig = useCallback((next: BackupConfig) => {
    setBackupConfig(next);
    saveBackupConfig(next);
  }, []);

  const handleUpdateRemoteConfig = useCallback((next: RemoteServerConfig) => {
    setRemoteConfig(next);
    saveRemoteConfig(next);
  }, []);

  const persistMeta = useCallback(
    (updater: (prev: SidecarMetadata) => SidecarMetadata) => {
      setMeta((prev) => {
        const next = updater(prev);
        saveSidecarMeta(rootPath, next).catch(() => {});
        return next;
      });
    },
    [rootPath]
  );

  // Handle text edits with smooth debounced persistence + conflict/offline safety
  const handleContentChange = useCallback(
    (nextContent: string) => {
      if (!activeDoc) return;
      const targetPath = activeDoc.path;
      setIsSaved(false);
      setDocuments((prev) => {
        const updated = prev.map((d) =>
          d.path === targetPath
            ? { ...d, content: nextContent, updatedAt: new Date().toISOString() }
            : d
        );
        if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = window.setTimeout(() => {
          lastLocalSaveRef.current = Date.now();
          saveDocumentContent(rootPath, targetPath, nextContent, updated)
            .then((res) => {
              setIsSaved(true);
              if (res?.queuedOffline) {
                setOfflineQueuedCount(loadOfflineQueue().length);
              }
            })
            .catch((err) => {
              if (err instanceof RemoteConflictError) {
                setExternalNotice(err.message);
              }
            });
        }, 320);
        return updated;
      });
    },
    [activeDoc, rootPath]
  );

  const handleTypingActivity = useCallback(() => {
    if (!prefs.autoFadeChrome) return;
    setIsTyping((prev) => (prev ? prev : true));
    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
    typingTimerRef.current = window.setTimeout(() => setIsTyping(false), 2600);
  }, [prefs.autoFadeChrome]);

  // Defer derived telemetry so keystrokes always render at 120Hz before outline/stats/style recalculations
  const deferredContent = useDeferredValue(activeDoc?.content ?? '');
  const activeKind = activeDoc?.kind ?? 'markdown';

  // Derived Outline, Style Issues, Cadence Telemetry
  const outline = useMemo(() => {
    if (!activeDoc) return [];
    if (activeKind === 'fountain') return parseFountain(deferredContent).scenes;
    if (activeKind === 'av') return parseAvScript(deferredContent, prefs.speakingWpm).beats;
    return extractMarkdownOutline(deferredContent);
  }, [activeDoc, activeKind, deferredContent, prefs.speakingWpm]);

  const styleIssues = useMemo(
    () => (activeDoc && prefs.styleCheck ? analyzeStyle(deferredContent, activeKind) : EMPTY_STYLE_ISSUES),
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

  const activeDocMeta = activeDoc ? meta.docs[activeDoc.path] || {} : {};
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

  // Document CRUD
  const handleCreateDoc = async (kind: DocKind, preferredFolder?: string) => {
    const ext = kind === 'fountain' ? '.fountain' : kind === 'av' ? '.av.md' : '.md';
    const baseName =
      kind === 'fountain' ? 'Untitled Script' : kind === 'av' ? 'Untitled Video' : 'Untitled Draft';
    const folder = preferredFolder || (kind === 'markdown' ? 'Essays' : 'Scripts');

    let suffix = 1;
    let candidate = `${folder}/${baseName}${ext}`;
    while (documents.some((d) => d.path === candidate)) {
      suffix++;
      candidate = `${folder}/${baseName} ${suffix}${ext}`;
    }

    const starterContent =
      kind === 'fountain'
        ? `Title: ${baseName.toUpperCase()}\nAuthor: \n\nFADE IN:\n\nINT. LOCATION - DAY\n\n`
        : kind === 'av'
          ? `# ${baseName}\n\n## 01 — Hook\n\n[VISUAL: Opening frame]\n\n`
          : `# ${baseName}\n\n`;

    const { doc, folders: nextFolders } = await createDocumentOnDisk(
      rootPath,
      candidate,
      starterContent,
      documents,
      folders
    );
    setFolders(nextFolders);
    setDocuments((prev) => [...prev, doc]);
    handleSelectDoc(doc.path);
  };

  const handleOpenSnapshotAsCopy = async (snapshotContent: string, label: string) => {
    if (!activeDoc) return;
    const ext =
      activeDoc.kind === 'fountain' ? '.fountain' : activeDoc.kind === 'av' ? '.av.md' : '.md';
    const cleanBase = activeDoc.name.replace(/\.(av\.md|fountain|md|txt)$/i, '');
    const folderPrefix = activeDoc.folder ? `${activeDoc.folder}/` : '';

    let suffix = 1;
    let candidate = `${folderPrefix}${cleanBase} (Copy)${ext}`;
    while (documents.some((d) => d.path === candidate)) {
      suffix++;
      candidate = `${folderPrefix}${cleanBase} (Copy ${suffix})${ext}`;
    }

    const { doc, folders: nextFolders } = await createDocumentOnDisk(
      rootPath,
      candidate,
      snapshotContent,
      documents,
      folders
    );
    setFolders(nextFolders);
    setDocuments((prev) => [...prev, doc]);
    handleSelectDoc(doc.path);
    setShowHistoryDrawer(false);
    void label;
  };

  const handleRestoreSnapshot = async (snapshotContent: string, label: string) => {
    if (!activeDoc) return;
    if (backupConfig.localAutoSnapshot) {
      await createSnapshot(
        rootPath,
        activeDoc.path,
        `Pre-Restore Safety Snapshot (before "${label}")`,
        activeDoc.content
      ).catch(() => {});
    }
    handleContentChange(snapshotContent);
    setShowHistoryDrawer(false);
  };

  const handleCreateFolder = async (name: string) => {
    const nextFolders = await createFolderOnDisk(rootPath, name, folders);
    setFolders(nextFolders);
  };

  const handleDeleteDoc = async (path: string) => {
    const remaining = await deleteDocumentOnDisk(rootPath, path, documents);
    setDocuments(remaining);
    if (activePath === path) {
      handleSelectDoc(remaining[0]?.path || '');
    }
  };

  const handleOpenFolderDialog = async () => {
    const picked = await pickLocalFolder();
    if (picked) {
      await hydrateWorkspace(picked);
    }
  };

  // AI Editorial Passes & Margin Critique
  const handleRunEditorial = useCallback(
    async (action: EditorialActionId, customPrompt?: string) => {
      if (!activeDoc || aiBusy) return;
      setAiError(null);
      setAiBusy(true);
      setShowInspector(true);

      const hasSel = selection.text.trim().length > 0;
      const startOffset = hasSel ? selection.start : 0;
      const endOffset = hasSel ? selection.end : activeDoc.content.length;
      const targetText = hasSel ? selection.text : activeDoc.content;

      try {
        if (action === 'critique') {
          const notes = await runMarginCritique({
            settings: aiSettings,
            docKind: activeDoc.kind,
            passage: targetText,
            voice: activeVoice,
            contextDocs: pinnedContextDocs,
          });
          setMarginNotes(notes);
          setPendingDiff(null);
        } else {
          const res = await runEditorialPass({
            settings: aiSettings,
            action,
            docKind: activeDoc.kind,
            passage: targetText,
            surroundingExcerpt: activeDoc.content,
            voice: activeVoice,
            contextDocs: pinnedContextDocs,
            customInstruction: customPrompt,
          });
          setPendingDiff({
            id: `diff-${Date.now()}`,
            action,
            label: ACTION_LABELS[action],
            originalText: targetText,
            proposedText: res.proposedText,
            startOffset,
            endOffset,
            rationale: res.rationale,
            provider: res.provider,
            model: res.model,
          });
        }
      } catch (err) {
        setAiError(err instanceof Error ? err.message : 'AI request failed.');
      } finally {
        setAiBusy(false);
      }
    },
    [activeDoc, aiBusy, selection, aiSettings, activeVoice, pinnedContextDocs]
  );

  const handleAcceptDiff = () => {
    if (!activeDoc || !pendingDiff) return;

    if (backupConfig.localAutoSnapshot) {
      createSnapshot(
        rootPath,
        activeDoc.path,
        `Pre-AI Edit (${pendingDiff.label})`,
        activeDoc.content
      )
        .then((snap) => {
          handleUpdateBackupConfig({
            ...backupConfig,
            lastLocalSnapshotAt: snap.createdAt,
          });
        })
        .catch(() => {});
    }

    const before = activeDoc.content.slice(0, pendingDiff.startOffset);
    const after = activeDoc.content.slice(pendingDiff.endOffset);
    const nextContent = `${before}${pendingDiff.proposedText}${after}`;

    const startLine = offsetToLine(nextContent, pendingDiff.startOffset);
    const endLine = offsetToLine(
      nextContent,
      pendingDiff.startOffset + pendingDiff.proposedText.length
    );

    handleContentChange(nextContent);
    persistMeta((prev) => {
      const existing = prev.docs[activeDoc.path] || {};
      const nextSpans = [
        ...(existing.authorship || []),
        {
          startLine,
          endLine,
          source: 'ai-assisted' as const,
          provider: pendingDiff.provider,
          timestamp: new Date().toISOString(),
        },
      ];
      return {
        ...prev,
        docs: {
          ...prev.docs,
          [activeDoc.path]: { ...existing, authorship: nextSpans },
        },
      };
    });
    setPendingDiff(null);
  };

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

  const openSettingsAt = (tab: SettingsTabId) => {
    setSettingsTab(tab);
    setShowSettings(true);
  };

  // Global keyboard shortcuts (iA Writer muscle memory + Formatting / Publish / History)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'k' && !e.shiftKey) {
        const activeEl = document.activeElement;
        const winSel = window.getSelection();
        if (
          activeEl &&
          activeEl.closest('#cadence-editor') &&
          winSel &&
          winSel.toString().length > 0
        ) {
          // EditorCanvas handles Cmd+K as Insert Link when text is selected
          return;
        }
        e.preventDefault();
        setShowQuickSwitcher((v) => !v);
      } else if (key === 'f' && e.shiftKey) {
        e.preventDefault();
        setShowFormatBar((v) => !v);
      } else if (e.key === '\\') {
        e.preventDefault();
        setShowSidebar((v) => !v);
      } else if (key === 'p' && e.shiftKey) {
        e.preventDefault();
        setShowPublishModal((v) => !v);
      } else if (key === 'h' && e.shiftKey) {
        e.preventDefault();
        setShowHistoryDrawer((v) => !v);
      } else if (key === 'p') {
        e.preventDefault();
        setShowPreview((v) => !v);
      } else if (e.key === ',') {
        e.preventDefault();
        setSettingsTab('general');
        setShowSettings((v) => !v);
      } else if (key === 'd' && !e.shiftKey) {
        e.preventDefault();
        setPrefs((prev) => {
          const next: AppPreferences = {
            ...prev,
            focusMode: prev.focusMode === 'off' ? 'paragraph' : 'off',
          };
          savePreferences(next);
          return next;
        });
      } else if (key === 'j') {
        e.preventDefault();
        handleRunEditorial('match-voice');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRunEditorial]);

  const aiLineCount = useMemo(() => {
    const spans = activeDocMeta.authorship || [];
    const lines = new Set<number>();
    spans.forEach((s) => {
      for (let l = s.startLine; l <= s.endLine; l++) lines.add(l);
    });
    return lines.size;
  }, [activeDocMeta.authorship]);

  if (needsPairing) {
    return (
      <RemotePairGate
        onPaired={() => {
          setNeedsPairing(false);
          hydrateWorkspace();
        }}
      />
    );
  }

  if (loading || !activeDoc) {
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

  const handleToggleSidebar = () => {
    setShowSidebar((v) => {
      const next = !v;
      if (next && isNarrowScreen()) setShowInspector(false);
      return next;
    });
  };

  return (
    <div
      className={`studio-shell ${isTyping ? 'is-typing' : ''}`}
      onMouseMove={() => {
        if (isTyping) setIsTyping(false);
      }}
    >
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
          folders={folders}
          documents={documents}
          activePath={activeDoc.path}
          meta={meta}
          onToggleSidebar={handleToggleSidebar}
          onSelectDoc={handleSelectDoc}
          onCreateDoc={handleCreateDoc}
          onCreateFolder={handleCreateFolder}
          onDeleteDoc={handleDeleteDoc}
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
          onOpenFolderDialog={handleOpenFolderDialog}
          onOpenQuickSwitcher={() => setShowQuickSwitcher(true)}
        />
      )}

      <div className="main-column">
        <TopBar
          docName={activeDoc.name}
          docKind={activeDoc.kind}
          isSaved={isSaved}
          isMacDesktop={isMacDesktop}
          prefs={prefs}
          showSidebar={showSidebar}
          showPreview={showPreview}
          showInspector={showInspector}
          showFormatBar={showFormatBar}
          onToggleSidebar={handleToggleSidebar}
          onTogglePreview={() => setShowPreview((v) => !v)}
          onToggleInspector={() => {
            setShowInspector((v) => {
              const next = !v;
              if (next && isNarrowScreen()) setShowSidebar(false);
              return next;
            });
          }}
          onToggleFormatBar={() => setShowFormatBar((v) => !v)}
          onUpdatePrefs={updatePrefs}
          onOpenHistory={() => setShowHistoryDrawer(true)}
          onOpenPublish={() => setShowPublishModal(true)}
          onOpenSettings={() => openSettingsAt('general')}
        />

        {externalNotice && (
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
                  hydrateWorkspace(rootPath);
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
              pendingDiff={pendingDiff}
              aiBusy={aiBusy}
              jumpToLineRequest={jumpRequest}
              onChange={handleContentChange}
              onSelectionChange={setSelection}
              onTypingActivity={handleTypingActivity}
              onTriggerEditorial={handleRunEditorial}
              onAcceptDiff={handleAcceptDiff}
              onRejectDiff={() => setPendingDiff(null)}
              onCloseFormatBar={() => setShowFormatBar(false)}
            />

            {showPreview && (
              <PreviewPane
                docKind={activeDoc.kind}
                content={activeDoc.content}
                speakingWpm={prefs.speakingWpm}
                onOpenPublish={() => setShowPublishModal(true)}
              />
            )}

            {/* Quiet floating corner readout (fades out while typing) */}
            <div className="canvas-corner-left chrome-fade">
              <button
                id="btn-corner-stats"
                className="corner-stat-pill"
                onClick={() => setShowInspector((v) => !v)}
                title={`Rhythm: ${stats.sentenceLengthVariance} · Click to toggle Studio Inspector`}
              >
                <span>{stats.words} words</span>
                <span className="corner-sep">·</span>
                {activeDoc.kind === 'fountain' && <span>~{stats.scriptPages}p</span>}
                {activeDoc.kind === 'av' && <span>~{formatDuration(stats.spokenDurationSec)}</span>}
                {activeDoc.kind === 'markdown' && <span>{stats.readingMinutes} min</span>}
                {aiLineCount > 0 && (
                  <>
                    <span className="corner-sep">·</span>
                    <span className="authorship-swatch" title={`${aiLineCount} AI-assisted lines`} />
                  </>
                )}
                {runtimeMode === 'remote' && (
                  <>
                    <span className="corner-sep">·</span>
                    <span>
                      {offlineQueuedCount > 0
                        ? `${offlineQueuedCount} queued`
                        : remoteWsConnected
                          ? 'Live'
                          : 'Offline'}
                    </span>
                  </>
                )}
              </button>
            </div>

            {/* Quiet floating Co-Editor trigger when inspector is collapsed */}
            {!showInspector && (
              <div className="canvas-corner-right chrome-fade">
                <button
                  id="btn-floating-inspector"
                  className={`corner-ai-fab ${aiBusy ? 'is-busy' : ''}`}
                  onClick={() => setShowInspector(true)}
                  title="Open Co-Editor, Outline & Craft (⌘J)"
                  aria-label="Open Studio Co-Editor"
                >
                  <Sparkles size={14} strokeWidth={1.7} />
                </button>
              </div>
            )}
          </div>

          {showInspector && (
            <RightInspector
              docKind={activeDoc.kind}
              outline={outline}
              stats={stats}
              styleIssues={styleIssues}
              voices={meta.voices}
              activeVoiceId={activeVoice?.id}
              pinnedContextDocs={pinnedContextDocs}
              aiSettings={aiSettings}
              hasSelection={selection.text.trim().length > 0}
              aiBusy={aiBusy}
              aiError={aiError}
              marginNotes={marginNotes}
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
              onOpenSettings={() => openSettingsAt('general')}
              onRunEditorial={handleRunEditorial}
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

      {showVoiceModal && (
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

      {showPublishModal && (
        <PublishModal
          doc={activeDoc}
          docMeta={activeDocMeta}
          connections={connections}
          speakingWpm={prefs.speakingWpm}
          onPublished={handlePublished}
          onCreatePrePublishSnapshot={async () => {
            const snap = await createSnapshot(
              rootPath,
              activeDoc.path,
              'Pre-Publish Snapshot',
              activeDoc.content
            );
            handleUpdateBackupConfig({
              ...backupConfig,
              lastLocalSnapshotAt: snap.createdAt,
            });
          }}
          onOpenConnections={() => {
            setShowPublishModal(false);
            openSettingsAt('connections');
          }}
          onClose={() => setShowPublishModal(false)}
        />
      )}

      {showHistoryDrawer && (
        <DraftHistoryDrawer
          rootPath={rootPath}
          doc={activeDoc}
          backupConfig={backupConfig}
          connections={connections}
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
          onSaveAI={(next) => {
            setAiSettings(next);
            saveAISettings(next);
          }}
          onUpdatePrefs={updatePrefs}
          onUpdateConnections={handleUpdateConnections}
          onUpdateBackupConfig={handleUpdateBackupConfig}
          onUpdateRemoteConfig={handleUpdateRemoteConfig}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showQuickSwitcher && (
        <QuickSwitcher
          documents={documents}
          activePath={activeDoc.path}
          onSelect={handleSelectDoc}
          onClose={() => setShowQuickSwitcher(false)}
        />
      )}
    </div>
  );
}

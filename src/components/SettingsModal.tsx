import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  KeyRound,
  Link2,
  Lock,
  PenLine,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  Unlink,
  Wifi,
  X,
} from 'lucide-react';
import type {
  AIProviderId,
  AIProviderSettings,
  AppPreferences,
  BackupConfig,
  ConnectionsState,
  GitRepoStatus,
  LocalToolStatus,
  LocalToolsReport,
  RemoteServerConfig,
} from '../types';
import {
  PROVIDER_CATALOG,
  type ProviderModelOption,
  connectOpenRouterOAuth,
  detectLocalTools,
  disconnectOpenRouterOAuth,
  fetchProviderModels,
  resolveModelForProvider,
  runAICompletion,
} from '../services/aiClient';
import {
  checkSignedUpdate,
  installSignedUpdateAndRestart,
  type SignedUpdateStatus,
  type UpdateProgressEvent,
} from '../services/mcpClient';
import {
  deleteAiApiKey,
  isTauriRuntime,
  listAiKeyStatus,
  saveAIProviderSettings,
} from '../services/storage';
import { ConnectionsTab } from './ConnectionsTab';
import { BackupSettingsPanel } from './BackupSettingsPanel';
import { RemoteAccessTab } from './RemoteAccessTab';
import { McpSettingsPanel } from './McpSettingsPanel';

export type SettingsTabId =
  | 'general'
  | 'ai'
  | 'connections'
  | 'backup'
  | 'remote'
  | 'mcp'
  | 'about';

type PrimaryRailId = 'editor' | 'ai-agents' | 'sync-publish' | 'companion';

function mapTabToRail(tab: SettingsTabId): PrimaryRailId {
  if (tab === 'ai' || tab === 'mcp') return 'ai-agents';
  if (tab === 'connections' || tab === 'backup') return 'sync-publish';
  if (tab === 'remote') return 'companion';
  return 'editor';
}

export interface SettingsModalProps {
  rootPath: string;
  initialTab?: SettingsTabId;
  aiSettings: AIProviderSettings;
  prefs: AppPreferences;
  connections: ConnectionsState;
  backupConfig: BackupConfig;
  remoteConfig: RemoteServerConfig;
  gitStatus?: GitRepoStatus;
  onSaveAI: (next: AIProviderSettings) => void;
  onUpdatePrefs: (patch: Partial<AppPreferences>) => void;
  onUpdateConnections: (next: ConnectionsState) => void;
  onUpdateBackupConfig: (next: BackupConfig) => void;
  onUpdateRemoteConfig: (next: RemoteServerConfig) => void;
  onOpenHistory?: () => void;
  onRefreshWorkspace?: () => void;
  onOpenDoc?: (path: string) => void;
  initialUpdateStatus?: SignedUpdateStatus | null;
  onBeforeInstallUpdate?: () => Promise<void>;
  onClose: () => void;
}

type ProviderPickerGroup = 'cloud' | 'key' | 'local';

const BYOK_PROVIDERS: AIProviderId[] = ['gemini', 'anthropic', 'openai', 'openai-compat'];
const LOCAL_AI_IDS: AIProviderId[] = [
  'agy-cli',
  'claude-cli',
  'codex-cli',
  'gemini-cli',
  'ollama',
  'lmstudio',
];
const INTEGRATION_TOOL_IDS = ['pandoc', 'typst', 'git', 'gh'] as const;
const LIVE_CATALOG_PROVIDERS: AIProviderId[] = [
  'openrouter',
  'anthropic',
  'gemini',
  'openai',
  'openai-compat',
];

export function SettingsModal({
  rootPath,
  initialTab = 'general',
  aiSettings,
  prefs,
  connections,
  backupConfig,
  remoteConfig,
  gitStatus,
  onSaveAI,
  onUpdatePrefs,
  onUpdateConnections,
  onUpdateBackupConfig,
  onUpdateRemoteConfig,
  onOpenHistory,
  onRefreshWorkspace,
  onOpenDoc,
  initialUpdateStatus = null,
  onBeforeInstallUpdate,
  onClose,
}: SettingsModalProps) {
  const inTauri = isTauriRuntime();
  const [activeRail, setActiveRail] = useState<PrimaryRailId>(() => mapTabToRail(initialTab));
  const [aiSubTab, setAiSubTab] = useState<'provider' | 'mcp'>(() =>
    initialTab === 'mcp' ? 'mcp' : 'provider'
  );
  const [syncSubTab, setSyncSubTab] = useState<'publish' | 'backups'>(() =>
    initialTab === 'backup' ? 'backups' : 'publish'
  );
  const [draft, setDraft] = useState<AIProviderSettings>(aiSettings);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // AI provider switcher & progressive disclosure
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [pickerGroup, setPickerGroup] = useState<ProviderPickerGroup>(() =>
    aiSettings.activeProvider === 'openrouter'
      ? 'cloud'
      : BYOK_PROVIDERS.includes(aiSettings.activeProvider)
        ? 'key'
        : 'local'
  );
  const [showAdvancedAI, setShowAdvancedAI] = useState(false);

  // Local tools, OAuth, test connection, live model catalog
  const [toolsReport, setToolsReport] = useState<LocalToolsReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthNotice, setOauthNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const [liveModelsByProvider, setLiveModelsByProvider] = useState<
    Partial<Record<AIProviderId, ProviderModelOption[]>>
  >({});
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelQuery, setModelQuery] = useState('');
  const [modelFamilyFilter, setModelFamilyFilter] = useState('all');

  // Signed Tauri Updater state
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null);
  const [releaseInfo, setReleaseInfo] = useState<SignedUpdateStatus | null>(initialUpdateStatus);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const draftRef = useRef(draft);
  const dirtyRef = useRef(false);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const persistAIDraft = useCallback(
    async (target?: AIProviderSettings, notice?: string): Promise<AIProviderSettings> => {
      const toSave = target ?? draftRef.current;
      const persisted = await saveAIProviderSettings(toSave);
      setDraft(persisted);
      draftRef.current = persisted;
      dirtyRef.current = false;
      onSaveAI(persisted);
      if (notice) {
        setSaveNotice(notice);
        window.setTimeout(() => setSaveNotice((cur) => (cur === notice ? null : cur)), 2000);
      }
      return persisted;
    },
    [onSaveAI]
  );

  const updateDraft = useCallback(
    (updater: (prev: AIProviderSettings) => AIProviderSettings, autoPersist = false) => {
      const next = updater(draftRef.current);
      draftRef.current = next;
      setDraft(next);
      dirtyRef.current = true;
      if (autoPersist) {
        void persistAIDraft(next, 'Saved');
      }
    },
    [persistAIDraft]
  );

  const handleCloseModal = useCallback(async () => {
    if (dirtyRef.current) {
      try {
        await persistAIDraft(draftRef.current);
      } catch {
        // ignore persistence errors on close
      }
    }
    onClose();
  }, [onClose, persistAIDraft]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void handleCloseModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCloseModal]);

  const runScan = useCallback(
    async (ollamaUrl?: string, lmstudioUrl?: string) => {
      setScanning(true);
      try {
        const effOllama = ollamaUrl ?? draftRef.current.localEndpoints?.ollama;
        const effLmStudio = lmstudioUrl ?? draftRef.current.localEndpoints?.lmstudio;
        const [report, keyStatus] = await Promise.all([
          detectLocalTools(effOllama, effLmStudio),
          listAiKeyStatus().catch(() => undefined),
        ]);
        setToolsReport(report);
        setDraft((prev) => {
          const next: AIProviderSettings = {
            ...prev,
            ...(inTauri
              ? {
                  openrouterConnected: report.openrouterConnected,
                  openrouterLabel: report.openrouterLabel || prev.openrouterLabel,
                }
              : {}),
            ...(keyStatus
              ? { keychainStatus: { ...(prev.keychainStatus || {}), ...keyStatus } }
              : {}),
          };
          draftRef.current = next;
          return next;
        });
      } catch {
        // ignore scan failure
      } finally {
        setScanning(false);
      }
    },
    [inTauri]
  );

  useEffect(() => {
    let cancelled = false;
    const effOllama = draftRef.current.localEndpoints?.ollama;
    const effLmStudio = draftRef.current.localEndpoints?.lmstudio;
    void Promise.all([
      detectLocalTools(effOllama, effLmStudio),
      listAiKeyStatus().catch(() => undefined),
    ])
      .then(([report, keyStatus]) => {
        if (cancelled) return;
        setToolsReport(report);
        setDraft((prev) => {
          const next: AIProviderSettings = {
            ...prev,
            ...(inTauri
              ? {
                  openrouterConnected: report.openrouterConnected,
                  openrouterLabel: report.openrouterLabel || prev.openrouterLabel,
                }
              : {}),
            ...(keyStatus
              ? { keychainStatus: { ...(prev.keychainStatus || {}), ...keyStatus } }
              : {}),
          };
          draftRef.current = next;
          return next;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [inTauri]);

  const active = draft.activeProvider;
  const activeMeta = PROVIDER_CATALOG[active];
  const isLocalCli = activeMeta.kind === 'cli';
  const isLocalServer = activeMeta.kind === 'local-server';
  const isOpenRouter = active === 'openrouter';
  const isCustomCompat = active === 'openai-compat';
  const isApiKeyProvider = activeMeta.kind === 'api-key' || isOpenRouter;
  const supportsLiveCatalog = LIVE_CATALOG_PROVIDERS.includes(active);

  const activeKeyInKeychain = Boolean(draft.keychainStatus?.[active]);
  const activeHasLocalKey = Boolean(draft.keys[active]?.trim());
  const activeHasCredential = isOpenRouter
    ? Boolean(draft.openrouterConnected || activeKeyInKeychain || activeHasLocalKey)
    : isCustomCompat
      ? Boolean(draft.customBaseUrl?.trim())
      : activeKeyInKeychain || activeHasLocalKey;

  const activeLocalTool: LocalToolStatus | undefined = useMemo(
    () => toolsReport?.tools.find((t) => t.id === active),
    [toolsReport, active]
  );

  const isProviderReady = useMemo(() => {
    if (isLocalCli || isLocalServer) {
      return Boolean(activeLocalTool?.ready || activeLocalTool?.installed);
    }
    return activeHasCredential;
  }, [isLocalCli, isLocalServer, activeLocalTool, activeHasCredential]);

  const loadLiveModels = useCallback(
    async (provider: AIProviderId, force = false) => {
      if (!LIVE_CATALOG_PROVIDERS.includes(provider)) return;
      if (!force && liveModelsByProvider[provider]?.length) return;
      setLoadingModels(true);
      setModelsError(null);
      try {
        const list = await fetchProviderModels(draftRef.current, provider);
        if (list.length > 0) {
          setLiveModelsByProvider((prev) => ({ ...prev, [provider]: list }));
        }
      } catch (err) {
        setModelsError(err instanceof Error ? err.message : 'Could not fetch live models.');
      } finally {
        setLoadingModels(false);
      }
    },
    [liveModelsByProvider]
  );

  useEffect(() => {
    if (activeRail !== 'ai-agents' || aiSubTab !== 'provider' || !supportsLiveCatalog || !activeHasCredential) return;
    if (liveModelsByProvider[active]?.length) return;
    let cancelled = false;
    void fetchProviderModels(draftRef.current, active)
      .then((list) => {
        if (!cancelled && list.length > 0) {
          setLiveModelsByProvider((prev) => ({ ...prev, [active]: list }));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setModelsError(err instanceof Error ? err.message : 'Could not fetch live models.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active, activeHasCredential, activeRail, aiSubTab, liveModelsByProvider, supportsLiveCatalog]);

  const currentModelValue = resolveModelForProvider(draft, active);

  const availableModels: ProviderModelOption[] = useMemo(() => {
    const live = liveModelsByProvider[active];
    if (live && live.length > 0) return live;
    if (isLocalServer && activeLocalTool?.models?.length) {
      return activeLocalTool.models.map((id) => ({ id, name: id }));
    }
    return activeMeta.models.map((id) => ({ id, name: id }));
  }, [active, activeLocalTool, activeMeta.models, isLocalServer, liveModelsByProvider]);

  const modelFamilies = useMemo(() => {
    if (!isOpenRouter) return [] as string[];
    const seen = new Set<string>();
    for (const m of availableModels) {
      const fam = m.id.includes('/') ? m.id.split('/')[0].toLowerCase() : '';
      if (fam) seen.add(fam);
    }
    const preferred = ['anthropic', 'openai', 'google', 'deepseek', 'meta-llama', 'x-ai', 'qwen'];
    const ordered = preferred.filter((f) => seen.has(f));
    return ['all', ...ordered.slice(0, 6)];
  }, [availableModels, isOpenRouter]);

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    return availableModels
      .filter((m) => {
        if (isOpenRouter && modelFamilyFilter !== 'all') {
          const fam = m.id.includes('/') ? m.id.split('/')[0].toLowerCase() : '';
          if (fam !== modelFamilyFilter) return false;
        }
        if (!q) return true;
        return m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q);
      })
      .slice(0, 60);
  }, [availableModels, isOpenRouter, modelFamilyFilter, modelQuery]);

  const selectProvider = (provider: AIProviderId) => {
    setTestResult(null);
    setOauthNotice(null);
    setModelsError(null);
    setModelQuery('');
    setModelFamilyFilter('all');
    updateDraft((prev) => ({ ...prev, activeProvider: provider }), true);
    setSwitcherOpen(false);
  };

  const handleOpenRouterConnect = async () => {
    setOauthBusy(true);
    setOauthNotice(null);
    try {
      const res = await connectOpenRouterOAuth();
      const updated = await persistAIDraft(
        {
          ...draftRef.current,
          activeProvider: 'openrouter',
          openrouterConnected: true,
          openrouterLabel: res.accountLabel || 'OpenRouter OAuth',
          keychainStatus: { ...(draftRef.current.keychainStatus || {}), openrouter: true },
        },
        'OpenRouter connected'
      );
      setOauthNotice({ ok: true, text: `Connected (${updated.openrouterLabel || 'OpenRouter'}).` });
      setSwitcherOpen(false);
      void loadLiveModels('openrouter', true);
    } catch (err) {
      setOauthNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'OpenRouter sign-in cancelled.',
      });
    } finally {
      setOauthBusy(false);
    }
  };

  const handleOpenRouterDisconnect = async () => {
    setOauthBusy(true);
    try {
      await disconnectOpenRouterOAuth();
      await persistAIDraft(
        {
          ...draftRef.current,
          openrouterConnected: false,
          openrouterLabel: undefined,
          keys: { ...draftRef.current.keys, openrouter: '' },
          keychainStatus: { ...(draftRef.current.keychainStatus || {}), openrouter: false },
        },
        'Disconnected'
      );
    } finally {
      setOauthBusy(false);
    }
  };

  const handleClearApiKey = async () => {
    await deleteAiApiKey(active);
    await persistAIDraft(
      {
        ...draftRef.current,
        keys: { ...draftRef.current.keys, [active]: '' },
        keychainStatus: { ...(draftRef.current.keychainStatus || {}), [active]: false },
      },
      'Key removed'
    );
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const saved = await persistAIDraft(draftRef.current);
      const reply = await runAICompletion(
        saved,
        'Reply with the single word: Ready.',
        'Ping',
        256
      );
      const clean = (reply.text || '').trim().slice(0, 48);
      setTestResult({ ok: true, text: `Connected (${reply.model}) — ${clean || 'Ready.'}` });
    } catch (err) {
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : 'Connection failed.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const info = await checkSignedUpdate();
      setReleaseInfo(info);
      if (info.authRequired && info.message) {
        setUpdateError(info.message);
      }
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Could not check for updates.');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateError(null);
    setUpdateProgress({ phase: 'downloading', downloaded: 0, total: null, percent: 0 });
    try {
      if (onBeforeInstallUpdate) {
        await onBeforeInstallUpdate();
      }
      await installSignedUpdateAndRestart((ev) => {
        setUpdateProgress(ev);
      });
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Update install failed.');
      setInstallingUpdate(false);
      setUpdateProgress(null);
    }
  };

  const navItems: Array<{
    id: PrimaryRailId;
    label: string;
    icon: React.ReactNode;
    dot?: boolean;
  }> = [
    { id: 'editor', label: 'Editor', icon: <PenLine size={14} strokeWidth={1.6} /> },
    { id: 'ai-agents', label: 'AI & Agents', icon: <Sparkles size={14} strokeWidth={1.6} />, dot: isProviderReady },
    { id: 'sync-publish', label: 'Sync & Publish', icon: <Link2 size={14} strokeWidth={1.6} /> },
    { id: 'companion', label: 'Companion', icon: <Wifi size={14} strokeWidth={1.6} />, dot: remoteConfig.enabled },
  ];

  const integrationTools = useMemo(
    () =>
      INTEGRATION_TOOL_IDS.map((id) => toolsReport?.tools.find((t) => t.id === id)).filter(
        (t): t is LocalToolStatus => Boolean(t)
      ),
    [toolsReport]
  );

  return (
    <div
      className="modal-backdrop"
      onClick={() => void handleCloseModal()}
      role="dialog"
      aria-modal="true"
      aria-label="Cadence Settings"
    >
      <div
        className="modal-card settings-shell"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Navigation Rail (4 calm sections) */}
        <aside className="settings-rail" aria-label="Settings sections">
          <div className="settings-rail-brand">Settings</div>
          <nav className="settings-rail-nav">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`settings-rail-btn ${activeRail === item.id ? 'is-active' : ''}`}
                onClick={() => setActiveRail(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
                {item.dot && <span className="settings-rail-dot" aria-hidden="true" />}
              </button>
            ))}
          </nav>
          <div className="settings-rail-footer">
            {saveNotice ? (
              <span className="settings-saved-pill">
                <Check size={11} />
                {saveNotice}
              </span>
            ) : (
              <div className="settings-rail-version-box">
                <span className="settings-version-tag">
                  Cadence v{releaseInfo?.currentVersion || '2.4.6'}
                </span>
                <button
                  id="btn-check-updates"
                  type="button"
                  className="text-link-btn"
                  style={{ fontSize: 11 }}
                  disabled={checkingUpdate || installingUpdate}
                  onClick={() => void handleCheckUpdates()}
                >
                  {checkingUpdate ? 'Checking…' : 'Check updates'}
                </button>
                {updateError && (
                  <span className="settings-rail-update-msg is-err">{updateError}</span>
                )}
                {releaseInfo && !releaseInfo.authRequired && (
                  releaseInfo.available ? (
                    releaseInfo.signedReady && inTauri ? (
                      <button
                        id="btn-install-update"
                        type="button"
                        className="settings-rail-update-link"
                        disabled={installingUpdate}
                        onClick={() => void handleInstallUpdate()}
                      >
                        <Download size={10} />
                        <span>
                          {installingUpdate
                            ? updateProgress?.phase === 'installing'
                              ? 'Installing…'
                              : updateProgress?.percent != null
                                ? `Updating ${updateProgress.percent}%…`
                                : 'Downloading…'
                            : `Update to v${releaseInfo.version || 'latest'}`}
                        </span>
                      </button>
                    ) : (
                      <a
                        href={releaseInfo.releaseUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="settings-rail-update-link"
                      >
                        <Download size={10} />
                        <span>v{releaseInfo.version || 'latest'} ready</span>
                      </a>
                    )
                  ) : (
                    <span className="settings-rail-update-msg">Up to date</span>
                  )
                )}
              </div>
            )}
          </div>
        </aside>

        {/* Focused Right Pane */}
        <div className="settings-main">
          <div className="settings-main-close">
            <button
              type="button"
              className="icon-btn icon-only"
              onClick={() => void handleCloseModal()}
              aria-label="Close Settings"
            >
              <X size={15} />
            </button>
          </div>

          <div className="settings-main-body">
            {/* 1. EDITOR CRAFT */}
            {activeRail === 'editor' && (
              <div className="settings-section-stack">
                <div className="settings-pane-header">
                  <div>
                    <h3 className="settings-pane-title">Editor</h3>
                    <p className="settings-pane-desc">
                      Drafting behavior, syntax tools, and spoken-script pacing. Theme, typeface,
                      and size live in the <strong>Aa</strong> menu for live preview.
                    </p>
                  </div>
                </div>

                <div className="settings-card">
                  <div className="field-label" style={{ marginBottom: 10 }}>
                    Drafting Behavior
                  </div>
                  <div className="settings-toggle-grid">
                    <label className="settings-toggle-row">
                      <input
                        id="chk-smart-typography"
                        type="checkbox"
                        checked={Boolean(prefs.smartTypography)}
                        onChange={(e) => onUpdatePrefs({ smartTypography: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">Smart Typography (—, …)</div>
                        <div className="settings-toggle-sub">
                          Convert -- to em-dash and ... to ellipsis as you type
                        </div>
                      </div>
                    </label>

                    <label className="settings-toggle-row">
                      <input
                        id="chk-autocorrect-suggestions"
                        type="checkbox"
                        checked={prefs.autocorrectSuggestions !== false}
                        onChange={(e) => onUpdatePrefs({ autocorrectSuggestions: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">Autocorrect &amp; Spelling</div>
                        <div className="settings-toggle-sub">
                          Native macOS spelling underlines and inline autocorrect pill (skips code, links, and tags)
                        </div>
                      </div>
                    </label>

                    <label className="settings-toggle-row">
                      <input
                        id="chk-style-check"
                        type="checkbox"
                        checked={prefs.styleCheck}
                        onChange={(e) => onUpdatePrefs({ styleCheck: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">Live Style Check</div>
                        <div className="settings-toggle-sub">
                          Underline filler words, clichés, passive voice, and breath issues
                        </div>
                      </div>
                    </label>

                    <label className="settings-toggle-row">
                      <input
                        id="chk-syntax-highlight"
                        type="checkbox"
                        checked={prefs.syntaxHighlight}
                        onChange={(e) => onUpdatePrefs({ syntaxHighlight: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">Parts-of-Speech Highlighting</div>
                        <div className="settings-toggle-sub">
                          Subtle color tinting for verbs, adjectives, adverbs, and nouns
                        </div>
                      </div>
                    </label>

                    <label className="settings-toggle-row">
                      <input
                        id="chk-live-fountain-layout"
                        type="checkbox"
                        checked={prefs.liveFountainLayout ?? true}
                        onChange={(e) => onUpdatePrefs({ liveFountainLayout: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">Live Screenplay Margins</div>
                        <div className="settings-toggle-sub">
                          Indent Fountain dialogue &amp; characters directly in the editor
                        </div>
                      </div>
                    </label>

                    <label className="settings-toggle-row">
                      <input
                        id="chk-inline-ai-trigger"
                        type="checkbox"
                        checked={prefs.inlineAiTrigger !== false}
                        onChange={(e) => onUpdatePrefs({ inlineAiTrigger: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">Inline /ai &amp; +++ Prompt</div>
                        <div className="settings-toggle-sub">
                          Type /ai or +++ on a blank line to summon Co-Editor in place
                        </div>
                      </div>
                    </label>

                    <label className="settings-toggle-row">
                      <input
                        type="checkbox"
                        checked={prefs.autoFadeChrome}
                        onChange={(e) => onUpdatePrefs({ autoFadeChrome: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">Disappearing Chrome</div>
                        <div className="settings-toggle-sub">
                          Fade toolbars to zero while typing until your pointer moves
                        </div>
                      </div>
                    </label>

                    <label className="settings-toggle-row">
                      <input
                        type="checkbox"
                        checked={prefs.showAuthorship}
                        onChange={(e) => onUpdatePrefs({ showAuthorship: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">AI &amp; Paste Authorship Marks</div>
                        <div className="settings-toggle-sub">
                          Highlight AI edits and external pastes in the left margin (ignores internal cut/copy)
                        </div>
                      </div>
                    </label>

                    <label className="settings-toggle-row">
                      <input
                        id="chk-include-nonprinting-fountain"
                        type="checkbox"
                        checked={Boolean(prefs.includeNonPrintingFountain)}
                        onChange={(e) =>
                          onUpdatePrefs({ includeNonPrintingFountain: e.target.checked })
                        }
                      />
                      <div>
                        <div className="settings-toggle-title">Show Fountain Notes in Export</div>
                        <div className="settings-toggle-sub">
                          Include # sections, = synopses, and [[notes]] in preview &amp; PDF
                        </div>
                      </div>
                    </label>
                  </div>
                </div>

                <div className="settings-card">
                  <div className="settings-card-title" style={{ marginBottom: 8 }}>
                    Quick Notes &amp; Desktop
                  </div>
                  <div className="settings-toggle-list">
                    <label className="settings-toggle-row">
                      <input
                        type="checkbox"
                        checked={prefs.showFrontmatterBar !== false}
                        onChange={(e) => onUpdatePrefs({ showFrontmatterBar: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">Clean YAML Properties Bar</div>
                        <div className="settings-toggle-sub">
                          Render frontmatter tags, status, and dates as compact pills above the note
                        </div>
                      </div>
                    </label>

                    <label className="settings-toggle-row">
                      <input
                        type="checkbox"
                        checked={prefs.wikilinkHoverPreview !== false}
                        onChange={(e) => onUpdatePrefs({ wikilinkHoverPreview: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">Hover [[Wikilink]] Preview</div>
                        <div className="settings-toggle-sub">
                          Peek at linked notes on hover without leaving your current draft
                        </div>
                      </div>
                    </label>

                    <label className="settings-toggle-row">
                      <input
                        type="checkbox"
                        checked={prefs.dailyTaskCarryover !== false}
                        onChange={(e) => onUpdatePrefs({ dailyTaskCarryover: e.target.checked })}
                      />
                      <div>
                        <div className="settings-toggle-title">Carry Over Daily Tasks</div>
                        <div className="settings-toggle-sub">
                          Offer yesterday&apos;s unchecked - [ ] items when creating today&apos;s Daily Note
                        </div>
                      </div>
                    </label>

                    {inTauri && (
                      <>
                        <label className="settings-toggle-row">
                          <input
                            type="checkbox"
                            checked={Boolean(prefs.showMenubarTray)}
                            onChange={(e) => onUpdatePrefs({ showMenubarTray: e.target.checked })}
                          />
                          <div>
                            <div className="settings-toggle-title">Menu Bar Quick Capture Icon</div>
                            <div className="settings-toggle-sub">
                              Show a quiet Cadence menu bar icon for Quick Capture, Daily Note, and Recent Files
                            </div>
                          </div>
                        </label>

                        <label className="settings-toggle-row">
                          <input
                            type="checkbox"
                            checked={Boolean(prefs.globalQuickCaptureHotkey)}
                            onChange={(e) =>
                              onUpdatePrefs({ globalQuickCaptureHotkey: e.target.checked })
                            }
                          />
                          <div>
                            <div className="settings-toggle-title">
                              Global Quick Capture Hotkey (⌥⇧Space)
                            </div>
                            <div className="settings-toggle-sub">
                              Summon Quick Capture from any app on macOS without Accessibility permissions
                            </div>
                          </div>
                        </label>
                      </>
                    )}
                  </div>
                </div>

                <div className="settings-card">
                  <div className="field-group">
                    <label className="field-label" htmlFor="input-speaking-wpm">
                      Spoken AV Script Pace ({prefs.speakingWpm} WPM)
                    </label>
                    <input
                      id="input-speaking-wpm"
                      type="range"
                      min={110}
                      max={185}
                      step={5}
                      value={prefs.speakingWpm}
                      onChange={(e) =>
                        onUpdatePrefs({ speakingWpm: parseInt(e.target.value, 10) })
                      }
                    />
                  </div>

                  {integrationTools.length > 0 && (
                    <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border-hairline)' }}>
                      <div className="settings-card-title" style={{ marginBottom: 8, fontSize: 12 }}>
                        <Cpu size={12} />
                        <span>Local Export &amp; Git Tools</span>
                      </div>
                      <div className="local-tools-compact-grid">
                        {integrationTools.map((t) => (
                          <div
                            key={t.id}
                            className={`local-tool-mini ${t.installed ? 'is-ready' : ''}`}
                          >
                            <span className="local-tool-mini-name">{t.label}</span>
                            <span className="local-tool-mini-status">
                              {t.installed ? t.version || 'Installed' : 'Optional'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 2. AI & AGENTS (PROVIDER + MCP) */}
            {activeRail === 'ai-agents' && (
              <div className="settings-section-stack">
                <div className="settings-pane-header">
                  <div>
                    <h3 className="settings-pane-title">AI &amp; Agents</h3>
                    <p className="settings-pane-desc">
                      Connect a Co-Editor model or expose your workspace to external AI agents via MCP.
                    </p>
                  </div>
                </div>

                <div className="segmented-row" style={{ maxWidth: 300 }}>
                  <button
                    type="button"
                    className={`segmented-btn ${aiSubTab === 'provider' ? 'is-selected' : ''}`}
                    onClick={() => setAiSubTab('provider')}
                  >
                    Co-Editor Model
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${aiSubTab === 'mcp' ? 'is-selected' : ''}`}
                    onClick={() => setAiSubTab('mcp')}
                  >
                    MCP Agents
                  </button>
                </div>

                {aiSubTab === 'mcp' ? (
                  <McpSettingsPanel
                    rootPath={rootPath}
                    onRefreshWorkspace={onRefreshWorkspace}
                    onOpenDoc={onOpenDoc}
                  />
                ) : (
                  <>
                {/* Single Calm Active Provider Card */}
                <div className="settings-card">
                  <div className="settings-card-row">
                    <div className="settings-card-info">
                      <div className="settings-card-title">
                        <span>{activeMeta.label}</span>
                        <span
                          className={`settings-status-pill ${isProviderReady ? 'is-live' : ''}`}
                        >
                          {isProviderReady ? 'Connected' : 'Setup Needed'}
                        </span>
                      </div>
                      <div className="settings-card-sub">
                        Model: <code>{currentModelValue || 'Default'}</code>
                        {isOpenRouter && draft.openrouterLabel ? ` · ${draft.openrouterLabel}` : ''}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => void handleTest()}
                        disabled={testing}
                      >
                        {testing ? 'Testing…' : 'Test'}
                      </button>
                      <button
                        id="btn-switch-ai-provider"
                        type="button"
                        className="btn btn-primary"
                        onClick={() => setSwitcherOpen((v) => !v)}
                      >
                        {switcherOpen ? 'Close Picker' : 'Switch Provider'}
                      </button>
                    </div>
                  </div>

                  {testResult && (
                    <div
                      className={`settings-inline-banner ${testResult.ok ? 'is-ok' : 'is-warn'}`}
                    >
                      {testResult.ok && <CheckCircle2 size={13} />}
                      <span>{testResult.text}</span>
                    </div>
                  )}

                  {/* Collapsible 3-Group Provider Switcher */}
                  {switcherOpen && (
                    <div className="ai-switcher-drawer">
                      <div className="provider-pills" style={{ marginBottom: 10 }}>
                        <button
                          type="button"
                          className={`provider-pill ${pickerGroup === 'cloud' ? 'is-active' : ''}`}
                          onClick={() => setPickerGroup('cloud')}
                        >
                          <ExternalLink size={11} />
                          <span>One-Click Cloud</span>
                        </button>
                        <button
                          type="button"
                          className={`provider-pill ${pickerGroup === 'key' ? 'is-active' : ''}`}
                          onClick={() => setPickerGroup('key')}
                        >
                          <KeyRound size={11} />
                          <span>API Key (BYOK)</span>
                        </button>
                        <button
                          type="button"
                          className={`provider-pill ${pickerGroup === 'local' ? 'is-active' : ''}`}
                          onClick={() => setPickerGroup('local')}
                        >
                          <Terminal size={11} />
                          <span>Local CLI / LLM</span>
                        </button>
                      </div>

                      {pickerGroup === 'cloud' && (
                        <div className="settings-card-row">
                          <div className="settings-card-info">
                            <div className="settings-card-title">OpenRouter (100+ Models)</div>
                            <div className="settings-card-sub">
                              One-click browser login for Claude, GPT, Gemini, and DeepSeek.
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={oauthBusy}
                            onClick={() =>
                              inTauri
                                ? void handleOpenRouterConnect()
                                : selectProvider('openrouter')
                            }
                          >
                            {oauthBusy ? 'Signing in…' : 'Use OpenRouter'}
                          </button>
                        </div>
                      )}

                      {pickerGroup === 'key' && (
                        <div className="provider-pills">
                          {BYOK_PROVIDERS.map((pid) => (
                            <button
                              key={pid}
                              type="button"
                              className={`provider-pill ${active === pid ? 'is-active' : ''}`}
                              onClick={() => selectProvider(pid)}
                            >
                              {PROVIDER_CATALOG[pid].label}
                            </button>
                          ))}
                        </div>
                      )}

                      {pickerGroup === 'local' && (
                        <div>
                          <div className="local-tools-compact-grid">
                            {LOCAL_AI_IDS.map((pid) => {
                              const tool = toolsReport?.tools.find((t) => t.id === pid);
                              const ready = Boolean(tool?.ready || tool?.installed);
                              return (
                                <button
                                  key={pid}
                                  type="button"
                                  className={`local-tool-mini ${active === pid ? 'is-active' : ''} ${ready ? 'is-ready' : ''}`}
                                  onClick={() => selectProvider(pid)}
                                >
                                  <span className="local-tool-mini-name">
                                    {PROVIDER_CATALOG[pid].label}
                                  </span>
                                  <span className="local-tool-mini-status">
                                    {tool?.ready
                                      ? 'Ready'
                                      : tool?.installed
                                        ? 'Installed'
                                        : 'Not found'}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                          <button
                            type="button"
                            className="text-link-btn"
                            style={{ marginTop: 8, fontSize: 11.5 }}
                            onClick={() => void runScan()}
                            disabled={scanning}
                          >
                            {scanning ? 'Scanning local tools…' : 'Rescan local CLIs & servers'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Credential Setup (only for active provider) */}
                {isOpenRouter && (
                  <div className="settings-card">
                    <div className="settings-card-row">
                      <div className="settings-card-info">
                        <div className="settings-card-title">
                          <Lock size={13} />
                          <span>OpenRouter Sign-In</span>
                        </div>
                        <div className="settings-card-sub">
                          {draft.openrouterConnected
                            ? `Signed in via browser OAuth (${draft.openrouterLabel || 'Keychain'}).`
                            : 'Sign in with one click or paste an OpenRouter key below.'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {draft.openrouterConnected ? (
                          <button
                            type="button"
                            className="btn btn-ghost"
                            disabled={oauthBusy}
                            onClick={() => void handleOpenRouterDisconnect()}
                          >
                            <Unlink size={12} />
                            <span>Disconnect</span>
                          </button>
                        ) : (
                          inTauri && (
                            <button
                              type="button"
                              className="btn btn-primary"
                              disabled={oauthBusy}
                              onClick={() => void handleOpenRouterConnect()}
                            >
                              {oauthBusy ? 'Waiting…' : 'Sign in with OpenRouter'}
                            </button>
                          )
                        )}
                      </div>
                    </div>
                    {oauthNotice && (
                      <div
                        className={`settings-inline-banner ${oauthNotice.ok ? 'is-ok' : 'is-warn'}`}
                      >
                        {oauthNotice.text}
                      </div>
                    )}
                    {!draft.openrouterConnected && (
                      <div className="field-group" style={{ marginTop: 10 }}>
                        <label className="field-label" htmlFor="input-api-key">
                          Or paste OpenRouter API Key
                        </label>
                        <input
                          id="input-api-key"
                          className="studio-input"
                          type="password"
                          placeholder={activeMeta.placeholder}
                          value={draft.keys.openrouter || ''}
                          onChange={(e) =>
                            updateDraft((prev) => ({
                              ...prev,
                              keys: { ...prev.keys, openrouter: e.target.value },
                            }))
                          }
                          onBlur={() => void persistAIDraft(draftRef.current, 'Key saved')}
                        />
                      </div>
                    )}
                  </div>
                )}

                {isApiKeyProvider && !isOpenRouter && (
                  <div className="settings-card">
                    {isCustomCompat && (
                      <div className="field-group" style={{ marginBottom: 10 }}>
                        <label className="field-label" htmlFor="input-custom-base-url">
                          Base URL (OpenAI-Compatible)
                        </label>
                        <input
                          id="input-custom-base-url"
                          className="studio-input"
                          type="text"
                          placeholder="https://api.groq.com/openai/v1"
                          value={draft.customBaseUrl || ''}
                          onChange={(e) =>
                            updateDraft((prev) => ({ ...prev, customBaseUrl: e.target.value }))
                          }
                          onBlur={() => void persistAIDraft(draftRef.current, 'Saved')}
                        />
                      </div>
                    )}
                    <div className="field-group">
                      <div className="settings-card-row" style={{ marginBottom: 4 }}>
                        <label className="field-label" htmlFor="input-api-key" style={{ margin: 0 }}>
                          {activeMeta.label} API Key{' '}
                          {activeKeyInKeychain && inTauri ? '· Stored in Keychain' : ''}
                        </label>
                        {(activeKeyInKeychain || activeHasLocalKey) && (
                          <button
                            type="button"
                            className="mini-action"
                            onClick={() => void handleClearApiKey()}
                            title="Remove saved API key"
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                      <input
                        id="input-api-key"
                        className="studio-input"
                        type="password"
                        placeholder={
                          activeKeyInKeychain
                            ? '•••••••••••• (saved in OS Keychain — type to replace)'
                            : activeMeta.placeholder
                        }
                        value={draft.keys[active] || ''}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            keys: { ...prev.keys, [active]: e.target.value },
                          }))
                        }
                        onBlur={() => void persistAIDraft(draftRef.current, 'Key saved')}
                      />
                    </div>
                  </div>
                )}

                {/* Model Selector */}
                <div className="settings-card">
                  <div className="settings-card-row" style={{ marginBottom: 8 }}>
                    <label className="field-label" style={{ margin: 0 }}>
                      Model
                    </label>
                    {supportsLiveCatalog && (
                      <button
                        type="button"
                        className="mini-action"
                        onClick={() => void loadLiveModels(active, true)}
                        disabled={loadingModels}
                        title="Refresh live model catalog"
                      >
                        <RefreshCw size={12} className={loadingModels ? 'spin' : ''} />
                      </button>
                    )}
                  </div>

                  {supportsLiveCatalog ? (
                    <>
                      <div className="live-model-search-row">
                        <Search size={12} />
                        <input
                          id="input-live-model-search"
                          type="text"
                          className="live-model-search-input"
                          placeholder={`Search ${availableModels.length} models…`}
                          value={modelQuery}
                          onChange={(e) => setModelQuery(e.target.value)}
                        />
                      </div>

                      {modelFamilies.length > 1 && (
                        <div className="live-model-family-pills" style={{ marginTop: 6 }}>
                          {modelFamilies.map((fam) => (
                            <button
                              key={fam}
                              type="button"
                              className={`smart-view-pill ${modelFamilyFilter === fam ? 'is-active' : ''}`}
                              onClick={() => setModelFamilyFilter(fam)}
                            >
                              {fam === 'all' ? 'All' : fam}
                            </button>
                          ))}
                        </div>
                      )}

                      <div
                        className="live-model-list"
                        role="listbox"
                        aria-label="Available models"
                        style={{ marginTop: 6, maxHeight: 190 }}
                      >
                        {filteredModels.map((m) => {
                          const isSelected = currentModelValue === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              className={`live-model-option ${isSelected ? 'is-selected' : ''}`}
                              onClick={() =>
                                updateDraft(
                                  (prev) => ({
                                    ...prev,
                                    models: { ...prev.models, [active]: m.id },
                                    ...(isCustomCompat ? { customModel: m.id } : {}),
                                  }),
                                  true
                                )
                              }
                            >
                              <span className="live-model-option-main">
                                <span className="live-model-option-label">{m.name}</span>
                                <span className="live-model-option-id">{m.id}</span>
                              </span>
                              {isSelected && <Check size={12} />}
                            </button>
                          );
                        })}
                      </div>
                      {modelsError && <div className="settings-inline-error">{modelsError}</div>}
                    </>
                  ) : (
                    <select
                      id="select-provider-model"
                      className="studio-select"
                      value={currentModelValue}
                      onChange={(e) =>
                        updateDraft(
                          (prev) => ({
                            ...prev,
                            models: { ...prev.models, [active]: e.target.value },
                          }),
                          true
                        )
                      }
                    >
                      {availableModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {/* Collapsed Advanced AI Disclosure */}
                <div className="settings-disclosure">
                  <button
                    type="button"
                    className="settings-disclosure-trigger"
                    onClick={() => setShowAdvancedAI((v) => !v)}
                    aria-expanded={showAdvancedAI}
                  >
                    {showAdvancedAI ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <span>Advanced AI Options (Temperature, Custom Model ID, Local Paths)</span>
                  </button>

                  {showAdvancedAI && (
                    <div className="settings-disclosure-body">
                      <div className="modal-form-grid-2">
                        <div className="field-group">
                          <label className="field-label" htmlFor="input-temp">
                            Creativity / Temperature ({draft.temperature.toFixed(2)})
                          </label>
                          <input
                            id="input-temp"
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={draft.temperature}
                            onChange={(e) =>
                              updateDraft(
                                (prev) => ({ ...prev, temperature: parseFloat(e.target.value) }),
                                true
                              )
                            }
                          />
                        </div>

                        <div className="field-group">
                          <label className="field-label" htmlFor="input-custom-model-override">
                            Custom Model ID Override
                          </label>
                          <input
                            id="input-custom-model-override"
                            className="studio-input"
                            type="text"
                            placeholder="e.g. anthropic/claude-sonnet-4.6"
                            value={draft.models[active] || ''}
                            onChange={(e) =>
                              updateDraft((prev) => ({
                                ...prev,
                                models: { ...prev.models, [active]: e.target.value },
                              }))
                            }
                            onBlur={() => void persistAIDraft(draftRef.current, 'Saved')}
                          />
                        </div>
                      </div>

                      {isLocalCli && (
                        <div className="field-group" style={{ marginTop: 10 }}>
                          <label className="field-label" htmlFor="input-cli-path">
                            CLI Binary Path Override
                          </label>
                          <input
                            id="input-cli-path"
                            className="studio-input"
                            type="text"
                            placeholder={activeLocalTool?.path || activeMeta.shortLabel}
                            value={draft.cliPaths?.[active] || ''}
                            onChange={(e) =>
                              updateDraft((prev) => ({
                                ...prev,
                                cliPaths: { ...(prev.cliPaths || {}), [active]: e.target.value },
                              }))
                            }
                            onBlur={() => void persistAIDraft(draftRef.current, 'Saved')}
                          />
                        </div>
                      )}

                      {isLocalServer && (
                        <div className="field-group" style={{ marginTop: 10 }}>
                          <label className="field-label" htmlFor="input-local-endpoint">
                            Local Server Endpoint URL
                          </label>
                          <input
                            id="input-local-endpoint"
                            className="studio-input"
                            type="text"
                            placeholder={
                              active === 'ollama'
                                ? 'http://127.0.0.1:11434'
                                : 'http://127.0.0.1:1234'
                            }
                            value={
                              active === 'ollama'
                                ? draft.localEndpoints?.ollama || ''
                                : draft.localEndpoints?.lmstudio || ''
                            }
                            onChange={(e) =>
                              updateDraft((prev) => ({
                                ...prev,
                                localEndpoints: {
                                  ...(prev.localEndpoints || {}),
                                  ...(active === 'ollama'
                                    ? { ollama: e.target.value }
                                    : { lmstudio: e.target.value }),
                                },
                              }))
                            }
                            onBlur={() => void persistAIDraft(draftRef.current, 'Saved')}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
                  </>
                )}
              </div>
            )}

            {/* 3. SYNC & PUBLISH (CONNECTIONS + BACKUPS) */}
            {activeRail === 'sync-publish' && (
              <div className="settings-section-stack">
                <div className="settings-pane-header">
                  <div>
                    <h3 className="settings-pane-title">Sync &amp; Publish</h3>
                    <p className="settings-pane-desc">
                      Connect publishing destinations and manage local snapshots or cloud vaults.
                    </p>
                  </div>
                </div>

                <div className="segmented-row" style={{ maxWidth: 300 }}>
                  <button
                    type="button"
                    className={`segmented-btn ${syncSubTab === 'publish' ? 'is-selected' : ''}`}
                    onClick={() => setSyncSubTab('publish')}
                  >
                    Destinations
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${syncSubTab === 'backups' ? 'is-selected' : ''}`}
                    onClick={() => setSyncSubTab('backups')}
                  >
                    Backups &amp; Vaults
                  </button>
                </div>

                {syncSubTab === 'publish' ? (
                  <ConnectionsTab
                    connections={connections}
                    onUpdateConnections={onUpdateConnections}
                    ghTool={toolsReport?.tools.find((t) => t.id === 'gh')}
                    onRescanTools={() => void runScan()}
                  />
                ) : (
                  <BackupSettingsPanel
                    rootPath={rootPath}
                    backupConfig={backupConfig}
                    connections={connections}
                    gitStatus={gitStatus}
                    onUpdateBackupConfig={onUpdateBackupConfig}
                    onOpenConnections={() => setSyncSubTab('publish')}
                    onOpenHistory={onOpenHistory}
                  />
                )}
              </div>
            )}

            {/* 4. MOBILE COMPANION */}
            {activeRail === 'companion' && (
              <div className="settings-section-stack">
                <div className="settings-pane-header">
                  <div>
                    <h3 className="settings-pane-title">Mobile Companion</h3>
                    <p className="settings-pane-desc">
                      Pair your phone over Wi-Fi or Tailscale for remote writing and Phone-as-Prompter.
                    </p>
                  </div>
                </div>
                <RemoteAccessTab
                  rootPath={rootPath}
                  config={remoteConfig}
                  onUpdateConfig={onUpdateRemoteConfig}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Cpu,
  ExternalLink,
  KeyRound,
  Link2,
  Lock,
  RefreshCw,
  SlidersHorizontal,
  Terminal,
  Trash2,
  Unlink,
  Wifi,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AIProviderId,
  AIProviderSettings,
  AppPreferences,
  BackupConfig,
  ConnectionsState,
  EditorFont,
  GitRepoStatus,
  LocalToolStatus,
  LocalToolsReport,
  RemoteServerConfig,
} from '../types';
import {
  PROVIDER_CATALOG,
  connectOpenRouterOAuth,
  detectLocalTools,
  disconnectOpenRouterOAuth,
  resolveModelForProvider,
  runAICompletion,
} from '../services/aiClient';
import {
  deleteAiApiKey,
  isTauriRuntime,
  listAiKeyStatus,
  saveAIProviderSettings,
} from '../services/storage';
import { ConnectionsTab } from './ConnectionsTab';
import { BackupSettingsPanel } from './BackupSettingsPanel';
import { RemoteAccessTab } from './RemoteAccessTab';

export type SettingsTabId = 'general' | 'connections' | 'backup' | 'remote';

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
  onClose: () => void;
}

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
const CUSTOM_MODEL_PROVIDERS: AIProviderId[] = [
  'gemini',
  'anthropic',
  'openai',
  'openrouter',
  'ollama',
  'lmstudio',
  'openai-compat',
];

const FONT_OPTIONS: Array<{ id: EditorFont; label: string; sample: string }> = [
  { id: 'mono', label: 'Mono', sample: 'IBM Plex Mono' },
  { id: 'quattro', label: 'Quattro', sample: 'iA Writer Quattro' },
  { id: 'serif', label: 'Serif', sample: 'Newsreader' },
  { id: 'sans', label: 'Sans', sample: 'Inter' },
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
  onClose,
}: SettingsModalProps) {
  const inTauri = isTauriRuntime();
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [draft, setDraft] = useState<AIProviderSettings>(aiSettings);
  const [aiDirty, setAiDirty] = useState(false);
  const [savingAI, setSavingAI] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const [toolsReport, setToolsReport] = useState<LocalToolsReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthNotice, setOauthNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [showByok, setShowByok] = useState<boolean>(() =>
    BYOK_PROVIDERS.includes(aiSettings.activeProvider)
  );
  const [showAdvancedLocal, setShowAdvancedLocal] = useState(false);

  const draftRef = useRef(draft);
  const aiDirtyRef = useRef(aiDirty);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    aiDirtyRef.current = aiDirty;
  }, [aiDirty]);

  const updateDraft = useCallback(
    (updater: (prev: AIProviderSettings) => AIProviderSettings) => {
      setDraft((prev) => {
        const next = updater(prev);
        draftRef.current = next;
        return next;
      });
      setAiDirty(true);
      aiDirtyRef.current = true;
      setSaveNotice(null);
    },
    []
  );

  const persistAIDraft = useCallback(
    async (target?: AIProviderSettings, noticeText?: string): Promise<AIProviderSettings> => {
      const toSave = target ?? draftRef.current;
      setSavingAI(true);
      try {
        const persisted = await saveAIProviderSettings(toSave);
        setDraft(persisted);
        draftRef.current = persisted;
        setAiDirty(false);
        aiDirtyRef.current = false;
        onSaveAI(persisted);
        if (noticeText) {
          setSaveNotice(noticeText);
        }
        return persisted;
      } finally {
        setSavingAI(false);
      }
    },
    [onSaveAI]
  );

  const handleCloseModal = useCallback(async () => {
    if (aiDirtyRef.current) {
      try {
        await persistAIDraft(draftRef.current);
      } catch {
        // Fall through and close even if persistence fails
      }
    }
    onClose();
  }, [onClose, persistAIDraft]);

  const handleSwitchTab = useCallback(
    (nextTab: SettingsTabId) => {
      if (activeTab === 'general' && nextTab !== 'general' && aiDirtyRef.current) {
        void persistAIDraft(draftRef.current);
      }
      setActiveTab(nextTab);
    },
    [activeTab, persistAIDraft]
  );

  // Escape key closes SettingsModal cleanly (persisting any unsaved AI draft)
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
              ? {
                  keychainStatus: {
                    ...(prev.keychainStatus || {}),
                    ...keyStatus,
                  },
                }
              : {}),
          };
          draftRef.current = next;
          return next;
        });
      } catch {
        // Ignore scan error silently
      } finally {
        setScanning(false);
      }
    },
    [inTauri]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [report, keyStatus] = await Promise.all([
          detectLocalTools(
            aiSettings.localEndpoints?.ollama,
            aiSettings.localEndpoints?.lmstudio
          ),
          listAiKeyStatus().catch(() => undefined),
        ]);
        if (cancelled) return;
        setToolsReport(report);
        setDraft((prev) => {
          const next: AIProviderSettings = {
            ...prev,
            ...(isTauriRuntime()
              ? {
                  openrouterConnected: report.openrouterConnected,
                  openrouterLabel: report.openrouterLabel || prev.openrouterLabel,
                }
              : {}),
            ...(keyStatus
              ? {
                  keychainStatus: {
                    ...(prev.keychainStatus || {}),
                    ...keyStatus,
                  },
                }
              : {}),
          };
          draftRef.current = next;
          return next;
        });
      } catch {
        // Ignore initial scan failure
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [aiSettings.localEndpoints?.lmstudio, aiSettings.localEndpoints?.ollama]);

  const active = draft.activeProvider;
  const catalog = PROVIDER_CATALOG[active] || PROVIDER_CATALOG['agy-cli'];

  // Build dynamic model list (merges live Ollama/LM Studio models when detected)
  const detectedToolForActive = toolsReport?.tools.find((t) => t.id === active);
  const modelOptions = useMemo(() => {
    const base =
      detectedToolForActive?.models && detectedToolForActive.models.length > 0
        ? detectedToolForActive.models
        : catalog.models;
    const current = draft.models[active];
    if (current && !base.includes(current)) {
      return [current, ...base];
    }
    return base;
  }, [detectedToolForActive?.models, catalog.models, draft.models, active]);

  const localAiTools: LocalToolStatus[] = useMemo(() => {
    const map = new Map<string, LocalToolStatus>();
    for (const tool of toolsReport?.tools || []) {
      if (tool.kind === 'ai-cli' || tool.kind === 'ai-server') {
        map.set(tool.id, tool);
      }
    }
    const items = LOCAL_AI_IDS.map((id) => {
      const existing = map.get(id);
      if (existing) return existing;
      const meta = PROVIDER_CATALOG[id];
      return {
        id,
        kind: meta.kind === 'local-server' ? 'ai-server' : 'ai-cli',
        label: meta.label,
        installed: false,
        ready: false,
        models: meta.models,
        hint: meta.description,
      } as LocalToolStatus;
    });
    return items.sort((a, b) => {
      const score = (t: LocalToolStatus) => (t.ready ? 2 : t.installed ? 1 : 0);
      return score(b) - score(a);
    });
  }, [toolsReport]);

  const integrationTools: LocalToolStatus[] = useMemo(() => {
    const byId = new Map<string, LocalToolStatus>();
    for (const tool of toolsReport?.tools || []) {
      if (tool.kind === 'integration-cli') {
        byId.set(tool.id, tool);
      }
    }
    return INTEGRATION_TOOL_IDS.map((id) => {
      const found = byId.get(id);
      if (found) return found;
      const fallbackLabels: Record<(typeof INTEGRATION_TOOL_IDS)[number], string> = {
        pandoc: 'Pandoc',
        typst: 'Typst',
        git: 'Git',
        gh: 'GitHub CLI (gh)',
      };
      return {
        id,
        kind: 'integration-cli' as const,
        label: fallbackLabels[id],
        installed: false,
        ready: false,
        models: [],
        hint: 'Not detected',
      };
    });
  }, [toolsReport]);

  const readyCount = localAiTools.filter((t) => t.ready).length;
  const activeKeyInKeychain = Boolean(draft.keychainStatus?.[active]);
  const supportsCustomModel = CUSTOM_MODEL_PROVIDERS.includes(active);
  const resolvedActiveModel = resolveModelForProvider(draft, active);

  const selectProvider = (id: AIProviderId, discoveredModels?: string[]) => {
    setTestResult(null);
    updateDraft((prev) => {
      const nextModels = { ...prev.models };
      if (discoveredModels && discoveredModels.length > 0) {
        const cur = nextModels[id];
        if (!cur || cur === 'default' || !discoveredModels.includes(cur)) {
          nextModels[id] = discoveredModels[0];
        }
      }
      return { ...prev, activeProvider: id, models: nextModels };
    });
  };

  const handleDeleteByokKey = async (provider: AIProviderId) => {
    setTestResult(null);
    try {
      await deleteAiApiKey(provider);
      const nextDraft: AIProviderSettings = {
        ...draftRef.current,
        keys: { ...draftRef.current.keys, [provider]: '' },
        keychainStatus: { ...(draftRef.current.keychainStatus || {}), [provider]: false },
      };
      setDraft(nextDraft);
      draftRef.current = nextDraft;
      onSaveAI(nextDraft);
      setSaveNotice(`Removed ${PROVIDER_CATALOG[provider].shortLabel} key from secure storage.`);
    } catch (err) {
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to remove API key.',
      });
    }
  };

  const handleConnectOpenRouter = async () => {
    setOauthBusy(true);
    setOauthNotice(null);
    setTestResult(null);
    try {
      const res = await connectOpenRouterOAuth();
      const nextDraft: AIProviderSettings = {
        ...draftRef.current,
        activeProvider: 'openrouter',
        openrouterConnected: true,
        openrouterLabel: res.accountLabel,
        keychainStatus: { ...(draftRef.current.keychainStatus || {}), openrouter: true },
      };
      await persistAIDraft(nextDraft);
      setOauthNotice({
        ok: true,
        text: `Connected OpenRouter (${res.accountLabel}) — key stored securely in OS Keychain.`,
      });
    } catch (err) {
      setOauthNotice({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setOauthBusy(false);
    }
  };

  const handleDisconnectOpenRouter = async () => {
    setOauthBusy(true);
    setOauthNotice(null);
    try {
      await disconnectOpenRouterOAuth();
      const nextDraft: AIProviderSettings = {
        ...draftRef.current,
        openrouterConnected: false,
        openrouterLabel: undefined,
        keys: { ...draftRef.current.keys, openrouter: '' },
        keychainStatus: { ...(draftRef.current.keychainStatus || {}), openrouter: false },
      };
      await persistAIDraft(nextDraft);
      setOauthNotice({
        ok: true,
        text: 'Disconnected OpenRouter and removed key from OS Keychain.',
      });
    } catch (err) {
      setOauthNotice({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setOauthBusy(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const current = aiDirtyRef.current ? await persistAIDraft(draftRef.current) : draftRef.current;
      const res = await runAICompletion(
        current,
        'Reply with the single word: Ready.',
        'Ping.',
        24
      );
      setTestResult({
        ok: true,
        text: `Connected to ${catalog.shortLabel} (${res.model}) — "${res.text.trim().slice(0, 60)}"`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : 'Connection failed.',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => void handleCloseModal()}>
      <div
        className="modal-panel"
        style={{ maxWidth: 780 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Cadence Settings"
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h2 className="modal-title">Cadence Studio Settings</h2>
            {aiDirty && (
              <span className="diff-badge" style={{ fontSize: 10.5 }}>
                Unsaved AI edits
              </span>
            )}
          </div>
          <button
            type="button"
            className="icon-btn icon-only"
            onClick={() => void handleCloseModal()}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Quiet 4-tab navigation bar */}
        <div
          className="inspector-tabs"
          style={{ padding: '4px 20px 0', background: 'var(--bg-surface)' }}
        >
          <button
            id="tab-settings-general"
            type="button"
            className={`inspector-tab ${activeTab === 'general' ? 'is-active' : ''}`}
            onClick={() => handleSwitchTab('general')}
          >
            <SlidersHorizontal size={13} />
            <span>AI &amp; Editor</span>
          </button>
          <button
            id="tab-settings-connections"
            type="button"
            className={`inspector-tab ${activeTab === 'connections' ? 'is-active' : ''}`}
            onClick={() => handleSwitchTab('connections')}
          >
            <Link2 size={13} />
            <span>Connections</span>
          </button>
          <button
            id="tab-settings-backup"
            type="button"
            className={`inspector-tab ${activeTab === 'backup' ? 'is-active' : ''}`}
            onClick={() => handleSwitchTab('backup')}
          >
            <Cloud size={13} />
            <span>Backup</span>
          </button>
          <button
            id="tab-settings-remote"
            type="button"
            className={`inspector-tab ${activeTab === 'remote' ? 'is-active' : ''}`}
            onClick={() => handleSwitchTab('remote')}
          >
            <Wifi size={13} />
            <span>Remote Access</span>
          </button>
        </div>

        <div className="modal-body">
          {activeTab === 'general' && (
            <>
              {saveNotice && (
                <div className="ai-notice" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <CheckCircle2 size={14} style={{ color: 'var(--diff-add-ink)', flexShrink: 0 }} />
                  <span>{saveNotice}</span>
                </div>
              )}

              {/* 1. Zero-Key Local CLIs & Model Servers */}
              <div className="field-group">
                <div className="ai-section-header">
                  <label className="field-label" style={{ margin: 0 }}>
                    Local CLIs &amp; Models{' '}
                    {readyCount > 0 ? `(${readyCount} ready on this machine)` : '(Zero API Keys)'}
                  </label>
                  <button
                    id="btn-rescan-local-tools"
                    type="button"
                    className="text-link-btn"
                    disabled={scanning}
                    onClick={() => void runScan()}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                  >
                    <RefreshCw size={11} />
                    <span>{scanning ? 'Scanning…' : 'Rescan'}</span>
                  </button>
                </div>

                <div className="local-tool-grid">
                  {localAiTools.map((tool) => {
                    const id = tool.id as AIProviderId;
                    const isSelected = active === id;
                    const isServer = tool.kind === 'ai-server';
                    return (
                      <button
                        key={id}
                        id={`btn-provider-${id}`}
                        type="button"
                        className={`local-tool-card ${isSelected ? 'is-active' : ''} ${
                          !tool.installed ? 'is-missing' : ''
                        }`}
                        onClick={() => selectProvider(id, tool.models)}
                      >
                        <div className="local-tool-top">
                          <span className="local-tool-name">
                            {isServer ? <Cpu size={13} /> : <Terminal size={13} />}
                            <span>{tool.label}</span>
                          </span>
                          <span
                            className={`local-tool-badge ${
                              tool.ready ? 'is-ready' : tool.installed ? 'is-installed' : 'is-missing'
                            }`}
                          >
                            {tool.ready && <span className="local-tool-dot" />}
                            <span>
                              {tool.ready ? 'Ready' : tool.installed ? 'Installed' : 'Not found'}
                            </span>
                          </span>
                        </div>
                        <span className="local-tool-sub">
                          {tool.ready && tool.models.length > 0 && isServer
                            ? `${tool.models.length} model${tool.models.length === 1 ? '' : 's'}: ${tool.models
                                .slice(0, 2)
                                .join(', ')}`
                            : tool.hint}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Detected Export & Workspace CLI Tools (pandoc, typst, git, gh) */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                    paddingTop: 6,
                  }}
                >
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11,
                      fontWeight: 500,
                      color: 'var(--ink-muted)',
                    }}
                  >
                    <Wrench size={11} />
                    <span>System Tools:</span>
                  </span>
                  {integrationTools.map((tool) => (
                    <span
                      key={tool.id}
                      title={tool.path ? `${tool.label}: ${tool.path}` : tool.hint}
                      className={`local-tool-badge ${
                        tool.ready ? 'is-ready' : tool.installed ? 'is-installed' : 'is-missing'
                      }`}
                    >
                      {tool.ready && <span className="local-tool-dot" />}
                      <span>
                        {tool.label}
                        {tool.version ? ` ${tool.version.split(' ')[0]}` : ''}
                      </span>
                    </span>
                  ))}
                </div>

                <span className="field-help">
                  {inTauri
                    ? 'CLIs run in an isolated read-only scratch directory with file tools disabled, preserving Cadence’s diff-first promise.'
                    : 'Launch the Cadence desktop app to auto-detect agy, Claude Code, Codex, Gemini CLI, Ollama, LM Studio, Pandoc, Typst, and Git.'}
                </span>
              </div>

              {/* 2. 1-Click Cloud OAuth (OpenRouter PKCE) */}
              <div className="field-group">
                <label className="field-label">One-Click Cloud Login (OAuth)</label>
                <div className={`oauth-connect-card ${active === 'openrouter' ? 'is-active' : ''}`}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong
                        style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-primary)' }}
                      >
                        OpenRouter
                      </strong>
                      {draft.openrouterConnected ? (
                        <span className="local-tool-badge is-ready">
                          <span className="local-tool-dot" />
                          <span>{draft.openrouterLabel || 'Connected via OAuth'}</span>
                        </span>
                      ) : (
                        <span className="local-tool-badge is-missing">Claude · Gemini · GPT</span>
                      )}
                    </div>
                    <span className="local-tool-sub">
                      Sign in once in your browser (PKCE) — no API key copying required.
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {draft.openrouterConnected ? (
                      <>
                        <button
                          id="btn-provider-openrouter"
                          type="button"
                          className={active === 'openrouter' ? 'primary-btn' : 'secondary-btn'}
                          onClick={() => selectProvider('openrouter')}
                        >
                          {active === 'openrouter' ? 'Active' : 'Use OpenRouter'}
                        </button>
                        <button
                          type="button"
                          className="secondary-btn"
                          disabled={oauthBusy}
                          onClick={() => void handleDisconnectOpenRouter()}
                          title="Disconnect OpenRouter"
                        >
                          <Unlink size={13} />
                        </button>
                      </>
                    ) : (
                      <button
                        id="btn-connect-openrouter"
                        type="button"
                        className="primary-btn"
                        disabled={oauthBusy}
                        onClick={() => void handleConnectOpenRouter()}
                      >
                        <ExternalLink size={13} />
                        <span>{oauthBusy ? 'Waiting for browser…' : 'Sign in with OpenRouter'}</span>
                      </button>
                    )}
                  </div>
                </div>
                {oauthNotice && (
                  <div className={oauthNotice.ok ? 'ai-notice' : 'ai-error'}>{oauthNotice.text}</div>
                )}
              </div>

              {/* 3. Direct API Keys & OpenAI-Compatible Endpoints (Collapsible BYOK) */}
              <div className="field-group">
                <button
                  type="button"
                  className="disclosure-toggle"
                  onClick={() => setShowByok((v) => !v)}
                >
                  {showByok ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <KeyRound size={12} />
                  <span>Direct API Keys &amp; Custom Endpoints (Gemini, Claude, OpenAI, Custom API)</span>
                </button>

                {showByok && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 4 }}>
                    <div className="provider-pills">
                      {BYOK_PROVIDERS.map((id) => (
                        <button
                          key={id}
                          id={`btn-provider-${id}`}
                          type="button"
                          className={`provider-pill ${active === id ? 'is-active' : ''}`}
                          onClick={() => selectProvider(id)}
                        >
                          <span>{PROVIDER_CATALOG[id].shortLabel}</span>
                          {draft.keychainStatus?.[id] && (
                            <Lock
                              size={10}
                              style={{ marginLeft: 5, opacity: 0.75, verticalAlign: '-1px' }}
                            />
                          )}
                        </button>
                      ))}
                    </div>

                    {active === 'openai-compat' && (
                      <div className="modal-form-grid-2">
                        <div className="field-group">
                          <label className="field-label" htmlFor="input-custom-base-url">
                            Custom Base URL
                          </label>
                          <input
                            id="input-custom-base-url"
                            type="url"
                            className="studio-input"
                            placeholder="https://api.deepseek.com/v1"
                            value={draft.customBaseUrl || ''}
                            onChange={(e) =>
                              updateDraft((prev) => ({
                                ...prev,
                                customBaseUrl: e.target.value,
                              }))
                            }
                          />
                        </div>

                        <div className="field-group">
                          <label className="field-label" htmlFor="input-compat-model-id">
                            Model ID
                          </label>
                          <input
                            id="input-compat-model-id"
                            type="text"
                            list="compat-model-presets"
                            className="studio-input"
                            placeholder="deepseek-chat, llama-3.3-70b-versatile…"
                            value={draft.customModel ?? draft.models['openai-compat'] ?? ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              updateDraft((prev) => ({
                                ...prev,
                                customModel: val,
                                models: { ...prev.models, 'openai-compat': val },
                              }));
                            }}
                          />
                          <datalist id="compat-model-presets">
                            {PROVIDER_CATALOG['openai-compat'].models.map((m) => (
                              <option key={m} value={m} />
                            ))}
                          </datalist>
                        </div>
                      </div>
                    )}

                    {BYOK_PROVIDERS.includes(active) && (
                      <div className="field-group">
                        <div className="ai-section-header">
                          <label className="field-label" htmlFor="input-api-key" style={{ margin: 0 }}>
                            {catalog.label} Key
                            {active === 'openai-compat' ? ' (optional for local servers)' : ''}
                          </label>
                          {activeKeyInKeychain && (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                              }}
                            >
                              <span className="local-tool-badge is-ready">
                                <Lock size={10} />
                                <span>
                                  {inTauri ? 'Stored in OS Keychain' : 'Saved in Session'}
                                </span>
                              </span>
                              <button
                                type="button"
                                className="text-link-btn"
                                onClick={() => void handleDeleteByokKey(active)}
                                title="Remove stored API key"
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                              >
                                <Trash2 size={11} />
                                <span>Remove</span>
                              </button>
                            </span>
                          )}
                        </div>
                        <input
                          id="input-api-key"
                          type="password"
                          className="studio-input"
                          placeholder={
                            activeKeyInKeychain
                              ? inTauri
                                ? 'Stored in OS Keychain — paste new key to replace'
                                : 'Saved — paste new key to replace'
                              : catalog.placeholder
                          }
                          value={draft.keys[active] || ''}
                          onChange={(e) =>
                            updateDraft((prev) => ({
                              ...prev,
                              keys: { ...prev.keys, [active]: e.target.value },
                            }))
                          }
                        />
                        <span className="field-help">
                          {inTauri
                            ? 'API keys are encrypted in your OS Keychain and never written to plain localStorage.'
                            : 'Browser preview keeps keys in session storage; use the desktop app for OS Keychain encryption.'}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 4. Active Provider Config + Test Connection */}
              <div className="active-ai-bar">
                <div className="ai-section-header">
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-primary)' }}>
                    Active Co-Editor: {catalog.label}
                    {resolvedActiveModel && resolvedActiveModel !== 'default'
                      ? ` · ${resolvedActiveModel}`
                      : ''}
                  </span>
                  {(catalog.kind === 'cli' || catalog.kind === 'local-server') && (
                    <button
                      type="button"
                      className="text-link-btn"
                      onClick={() => setShowAdvancedLocal((v) => !v)}
                    >
                      {showAdvancedLocal ? 'Hide path/endpoint' : 'Custom path/endpoint'}
                    </button>
                  )}
                </div>

                <div className="modal-form-grid-2">
                  {active !== 'openai-compat' ? (
                    <div className="field-group">
                      <label className="field-label" htmlFor="select-provider-model">
                        Model Preset
                      </label>
                      <select
                        id="select-provider-model"
                        className="studio-select"
                        value={draft.models[active] || modelOptions[0] || 'default'}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            models: { ...prev.models, [active]: e.target.value },
                          }))
                        }
                      >
                        {modelOptions.map((m) => (
                          <option key={m} value={m}>
                            {m === 'default' ? 'CLI default model' : m}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="field-group">
                      <label className="field-label" htmlFor="input-active-compat-model">
                        Active Model ID
                      </label>
                      <input
                        id="input-active-compat-model"
                        type="text"
                        className="studio-input"
                        placeholder="deepseek-chat"
                        value={draft.customModel ?? draft.models['openai-compat'] ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateDraft((prev) => ({
                            ...prev,
                            customModel: val,
                            models: { ...prev.models, 'openai-compat': val },
                          }));
                        }}
                      />
                    </div>
                  )}

                  <div className="field-group">
                    <label className="field-label" htmlFor="input-temp">
                      Temperature ({draft.temperature.toFixed(2)})
                    </label>
                    <input
                      id="input-temp"
                      type="range"
                      min={0.1}
                      max={1.0}
                      step={0.05}
                      value={draft.temperature}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          temperature: parseFloat(e.target.value),
                        }))
                      }
                    />
                  </div>
                </div>

                {/* Optional freeform Custom Model ID override for cloud/local-server providers */}
                {supportsCustomModel && active !== 'openai-compat' && (
                  <div className="field-group">
                    <label className="field-label" htmlFor="input-custom-model-override">
                      Custom Model ID{' '}
                      <span style={{ color: 'var(--ink-muted)', fontWeight: 400 }}>
                        (optional override for any late-2026+ model)
                      </span>
                    </label>
                    <input
                      id="input-custom-model-override"
                      type="text"
                      className="studio-input"
                      placeholder={`e.g. ${modelOptions[0] || 'custom-model-id'}`}
                      value={
                        catalog.models.includes(draft.models[active] || '') &&
                        !(detectedToolForActive?.models || []).includes(draft.models[active] || '')
                          ? ''
                          : modelOptions.includes(draft.models[active] || '') &&
                              (catalog.models.includes(draft.models[active] || '') ||
                                (detectedToolForActive?.models || []).includes(
                                  draft.models[active] || ''
                                ))
                            ? ''
                            : draft.models[active] || ''
                      }
                      onChange={(e) => {
                        const raw = e.target.value;
                        updateDraft((prev) => ({
                          ...prev,
                          models: {
                            ...prev.models,
                            [active]: raw.trim()
                              ? raw
                              : detectedToolForActive?.models?.[0] ||
                                catalog.models[0] ||
                                'default',
                          },
                        }));
                      }}
                    />
                  </div>
                )}

                {showAdvancedLocal && catalog.kind === 'cli' && (
                  <div className="field-group">
                    <label className="field-label" htmlFor="input-cli-path">
                      Custom Executable Path (optional override)
                    </label>
                    <input
                      id="input-cli-path"
                      type="text"
                      className="studio-input"
                      placeholder={detectedToolForActive?.path || '/opt/homebrew/bin/...'}
                      value={draft.cliPaths?.[active] || ''}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          cliPaths: { ...(prev.cliPaths || {}), [active]: e.target.value },
                        }))
                      }
                    />
                  </div>
                )}

                {showAdvancedLocal && catalog.kind === 'local-server' && (
                  <div className="field-group">
                    <label className="field-label" htmlFor="input-local-endpoint">
                      Local Server URL
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        id="input-local-endpoint"
                        type="text"
                        className="studio-input"
                        placeholder={
                          active === 'ollama'
                            ? 'http://127.0.0.1:11434'
                            : 'http://127.0.0.1:1234'
                        }
                        value={
                          active === 'ollama'
                            ? draft.localEndpoints?.ollama || 'http://127.0.0.1:11434'
                            : draft.localEndpoints?.lmstudio || 'http://127.0.0.1:1234'
                        }
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            localEndpoints: {
                              ...(prev.localEndpoints || {}),
                              [active === 'ollama' ? 'ollama' : 'lmstudio']: e.target.value,
                            },
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="secondary-btn"
                        disabled={scanning}
                        onClick={() => void runScan()}
                        style={{ flexShrink: 0 }}
                      >
                        <RefreshCw size={12} />
                        <span>Probe</span>
                      </button>
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    id="btn-test-ai"
                    type="button"
                    className="secondary-btn"
                    disabled={testing || savingAI}
                    onClick={() => void handleTest()}
                  >
                    <KeyRound size={13} />
                    <span>{testing ? 'Testing…' : 'Test Connection'}</span>
                  </button>
                  {testResult && (
                    <span
                      style={{
                        fontSize: 12,
                        color: testResult.ok ? 'var(--diff-add-ink)' : 'var(--diff-del-ink)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      {testResult.ok && <CheckCircle2 size={14} />}
                      {testResult.text}
                    </span>
                  )}
                </div>
              </div>

              <hr
                style={{
                  border: 'none',
                  borderTop: '1px solid var(--border-hairline)',
                  margin: '4px 0',
                }}
              />

              {/* 5. Theme & Typography */}
              <div className="field-group">
                <label className="field-label">Minimal Theme</label>
                <div className="theme-swatch-grid">
                  {(
                    [
                      { id: 'paper', label: 'Paper', bg: '#faf9f6', ink: '#1a1a18' },
                      { id: 'light', label: 'Light', bg: '#ffffff', ink: '#141414' },
                      { id: 'graphite', label: 'Graphite', bg: '#1a1a1a', ink: '#e8e8e5' },
                      { id: 'midnight', label: 'Midnight', bg: '#0d0d0d', ink: '#e0e0dc' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`theme-swatch-btn ${prefs.theme === t.id ? 'is-selected' : ''}`}
                      onClick={() => onUpdatePrefs({ theme: t.id })}
                    >
                      <span className="theme-swatch-chip" style={{ background: t.bg, color: t.ink }}>
                        Aa
                      </span>
                      <span className="theme-swatch-name">{t.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="field-group">
                <label className="field-label">Editor Typeface</label>
                <div className="provider-pills">
                  {FONT_OPTIONS.map((f) => (
                    <button
                      key={f.id}
                      id={`btn-settings-font-${f.id}`}
                      type="button"
                      className={`provider-pill ${prefs.font === f.id ? 'is-active' : ''}`}
                      onClick={() => onUpdatePrefs({ font: f.id })}
                      title={f.sample}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="modal-form-grid-2">
                <div className="field-group">
                  <label className="field-label" htmlFor="input-editor-font-size">
                    Editor Font Size ({prefs.fontSize}px)
                  </label>
                  <input
                    id="input-editor-font-size"
                    type="range"
                    min={13}
                    max={22}
                    step={1}
                    value={Math.min(22, Math.max(13, prefs.fontSize))}
                    onChange={(e) => onUpdatePrefs({ fontSize: parseInt(e.target.value, 10) })}
                  />
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="input-speaking-wpm">
                    AV Speaking Pace ({prefs.speakingWpm} WPM)
                  </label>
                  <input
                    id="input-speaking-wpm"
                    type="range"
                    min={110}
                    max={185}
                    step={5}
                    value={prefs.speakingWpm}
                    onChange={(e) => onUpdatePrefs({ speakingWpm: parseInt(e.target.value, 10) })}
                  />
                </div>
              </div>

              {/* Editor & Screenplay Craft Toggles */}
              <div
                className="modal-form-grid-2"
                style={{ fontSize: 12.5, rowGap: 10, paddingTop: 2 }}
              >
                <label
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}
                >
                  <input
                    id="chk-live-fountain-layout"
                    type="checkbox"
                    checked={prefs.liveFountainLayout ?? true}
                    onChange={(e) => onUpdatePrefs({ liveFountainLayout: e.target.checked })}
                  />
                  <span>Live Screenplay Margins</span>
                </label>

                <label
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}
                >
                  <input
                    id="chk-smart-typography"
                    type="checkbox"
                    checked={Boolean(prefs.smartTypography)}
                    onChange={(e) => onUpdatePrefs({ smartTypography: e.target.checked })}
                  />
                  <span>Smart Typography (—, …)</span>
                </label>

                <label
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}
                >
                  <input
                    id="chk-include-nonprinting-fountain"
                    type="checkbox"
                    checked={Boolean(prefs.includeNonPrintingFountain)}
                    onChange={(e) =>
                      onUpdatePrefs({ includeNonPrintingFountain: e.target.checked })
                    }
                  />
                  <span>Include Non-Printing Fountain Notes in Preview/Export</span>
                </label>

                <label
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}
                >
                  <input
                    type="checkbox"
                    checked={prefs.showAuthorship}
                    onChange={(e) => onUpdatePrefs({ showAuthorship: e.target.checked })}
                  />
                  <span>Show AI Authorship gutter marks</span>
                </label>

                <label
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}
                >
                  <input
                    type="checkbox"
                    checked={prefs.autoFadeChrome}
                    onChange={(e) => onUpdatePrefs({ autoFadeChrome: e.target.checked })}
                  />
                  <span>Fade toolbars while typing</span>
                </label>
              </div>
            </>
          )}

          {activeTab === 'connections' && (
            <ConnectionsTab
              connections={connections}
              onUpdateConnections={onUpdateConnections}
              ghTool={toolsReport?.tools.find((t) => t.id === 'gh')}
              onRescanTools={() => void runScan()}
            />
          )}

          {activeTab === 'backup' && (
            <BackupSettingsPanel
              rootPath={rootPath}
              backupConfig={backupConfig}
              connections={connections}
              gitStatus={gitStatus}
              onUpdateBackupConfig={onUpdateBackupConfig}
              onOpenConnections={() => handleSwitchTab('connections')}
              onOpenHistory={onOpenHistory}
            />
          )}

          {activeTab === 'remote' && (
            <RemoteAccessTab
              rootPath={rootPath}
              config={remoteConfig}
              onUpdateConfig={onUpdateRemoteConfig}
            />
          )}
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
            {aiDirty
              ? 'Changes save automatically when switching tabs or closing.'
              : inTauri
                ? 'BYOK keys are stored in OS Keychain.'
                : 'Settings sync locally.'}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="secondary-btn"
              disabled={savingAI}
              onClick={() => void handleCloseModal()}
            >
              Close
            </button>
            {(activeTab === 'general' || aiDirty) && (
              <button
                id="btn-save-settings"
                type="button"
                className="primary-btn"
                disabled={savingAI}
                onClick={() => {
                  void (async () => {
                    await persistAIDraft(draftRef.current);
                    onClose();
                  })();
                }}
              >
                {savingAI ? 'Saving…' : 'Save Settings'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Cpu,
  ExternalLink,
  KeyRound,
  Link2,
  RefreshCw,
  SlidersHorizontal,
  Terminal,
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
  LocalToolStatus,
  LocalToolsReport,
  RemoteServerConfig,
} from '../types';
import {
  PROVIDER_CATALOG,
  connectOpenRouterOAuth,
  detectLocalTools,
  disconnectOpenRouterOAuth,
  runAICompletion,
} from '../services/aiClient';
import { isTauriRuntime } from '../services/storage';
import { ConnectionsTab } from './ConnectionsTab';
import { BackupSettingsPanel } from './BackupSettingsPanel';
import { RemoteAccessTab } from './RemoteAccessTab';

export type SettingsTabId = 'general' | 'connections' | 'backup' | 'remote';

interface SettingsModalProps {
  rootPath: string;
  initialTab?: SettingsTabId;
  aiSettings: AIProviderSettings;
  prefs: AppPreferences;
  connections: ConnectionsState;
  backupConfig: BackupConfig;
  remoteConfig: RemoteServerConfig;
  onSaveAI: (next: AIProviderSettings) => void;
  onUpdatePrefs: (patch: Partial<AppPreferences>) => void;
  onUpdateConnections: (next: ConnectionsState) => void;
  onUpdateBackupConfig: (next: BackupConfig) => void;
  onUpdateRemoteConfig: (next: RemoteServerConfig) => void;
  onClose: () => void;
}

const BYOK_PROVIDERS: AIProviderId[] = ['gemini', 'anthropic', 'openai'];
const LOCAL_AI_IDS: AIProviderId[] = [
  'agy-cli',
  'claude-cli',
  'codex-cli',
  'gemini-cli',
  'ollama',
  'lmstudio',
];

export function SettingsModal({
  rootPath,
  initialTab = 'general',
  aiSettings,
  prefs,
  connections,
  backupConfig,
  remoteConfig,
  onSaveAI,
  onUpdatePrefs,
  onUpdateConnections,
  onUpdateBackupConfig,
  onUpdateRemoteConfig,
  onClose,
}: SettingsModalProps) {
  const inTauri = isTauriRuntime();
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [draft, setDraft] = useState<AIProviderSettings>(aiSettings);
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

  const runScan = async () => {
    setScanning(true);
    try {
      const report = await detectLocalTools();
      setToolsReport(report);
      // Sync Keychain-backed OpenRouter status into draft cleanly
      if (inTauri) {
        setDraft((prev) => ({
          ...prev,
          openrouterConnected: report.openrouterConnected,
          openrouterLabel: report.openrouterLabel || prev.openrouterLabel,
        }));
      }
    } catch {
      // Ignore scan error silently
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const report = await detectLocalTools();
        if (cancelled) return;
        setToolsReport(report);
        if (isTauriRuntime()) {
          setDraft((prev) => ({
            ...prev,
            openrouterConnected: report.openrouterConnected,
            openrouterLabel: report.openrouterLabel || prev.openrouterLabel,
          }));
        }
      } catch {
        // Ignore initial scan failure
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const active = draft.activeProvider;
  const catalog = PROVIDER_CATALOG[active];

  // Build dynamic model list (merges live Ollama/LM Studio models when detected)
  const detectedToolForActive = toolsReport?.tools.find((t) => t.id === active);
  const modelOptions = (() => {
    const base =
      detectedToolForActive?.models && detectedToolForActive.models.length > 0
        ? detectedToolForActive.models
        : catalog.models;
    const current = draft.models[active];
    if (current && !base.includes(current)) {
      return [current, ...base];
    }
    return base;
  })();

  const localAiTools: LocalToolStatus[] = (() => {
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
    // Sort ready/detected tools to the top so 1-click setup is immediate
    return items.sort((a, b) => {
      const score = (t: LocalToolStatus) => (t.ready ? 2 : t.installed ? 1 : 0);
      return score(b) - score(a);
    });
  })();

  const readyCount = localAiTools.filter((t) => t.ready).length;

  const selectProvider = (id: AIProviderId, discoveredModels?: string[]) => {
    setTestResult(null);
    setDraft((prev) => {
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

  const handleConnectOpenRouter = async () => {
    setOauthBusy(true);
    setOauthNotice(null);
    setTestResult(null);
    try {
      const res = await connectOpenRouterOAuth();
      const nextDraft: AIProviderSettings = {
        ...draft,
        activeProvider: 'openrouter',
        openrouterConnected: true,
        openrouterLabel: res.accountLabel,
      };
      setDraft(nextDraft);
      onSaveAI(nextDraft);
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
        ...draft,
        openrouterConnected: false,
        openrouterLabel: undefined,
        keys: { ...draft.keys, openrouter: '' },
      };
      setDraft(nextDraft);
      onSaveAI(nextDraft);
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
      const res = await runAICompletion(
        draft,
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
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ maxWidth: 780 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Cadence Settings"
      >
        <div className="modal-header">
          <h2 className="modal-title">Cadence Studio Settings</h2>
          <button className="icon-btn icon-only" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        {/* Quiet 4-tab navigation bar */}
        <div className="inspector-tabs" style={{ padding: '4px 20px 0', background: 'var(--bg-surface)' }}>
          <button
            id="tab-settings-general"
            className={`inspector-tab ${activeTab === 'general' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('general')}
          >
            <SlidersHorizontal size={13} />
            <span>AI &amp; Editor</span>
          </button>
          <button
            id="tab-settings-connections"
            className={`inspector-tab ${activeTab === 'connections' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('connections')}
          >
            <Link2 size={13} />
            <span>Connections</span>
          </button>
          <button
            id="tab-settings-backup"
            className={`inspector-tab ${activeTab === 'backup' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('backup')}
          >
            <Cloud size={13} />
            <span>Backup</span>
          </button>
          <button
            id="tab-settings-remote"
            className={`inspector-tab ${activeTab === 'remote' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('remote')}
          >
            <Wifi size={13} />
            <span>Remote Access</span>
          </button>
        </div>

        <div className="modal-body">
          {activeTab === 'general' && (
            <>
              {/* 1. Zero-Key Local CLIs & Model Servers */}
              <div className="field-group">
                <div className="ai-section-header">
                  <label className="field-label" style={{ margin: 0 }}>
                    Local CLIs &amp; Models {readyCount > 0 ? `(${readyCount} ready on this machine)` : '(Zero API Keys)'}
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
                <span className="field-help">
                  {inTauri
                    ? 'CLIs run in an isolated read-only scratch directory with file tools disabled, preserving Cadence’s diff-first promise.'
                    : 'Launch the Cadence desktop app to auto-detect agy, Claude Code, Codex, Gemini CLI, Ollama, and LM Studio.'}
                </span>
              </div>

              {/* 2. 1-Click Cloud OAuth (OpenRouter PKCE) */}
              <div className="field-group">
                <label className="field-label">One-Click Cloud Login (OAuth)</label>
                <div className={`oauth-connect-card ${active === 'openrouter' ? 'is-active' : ''}`}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-primary)' }}>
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

              {/* 3. Direct API Keys (Collapsible BYOK) */}
              <div className="field-group">
                <button
                  type="button"
                  className="disclosure-toggle"
                  onClick={() => setShowByok((v) => !v)}
                >
                  {showByok ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <KeyRound size={12} />
                  <span>Direct API Keys (Gemini, Anthropic, OpenAI)</span>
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
                          {PROVIDER_CATALOG[id].shortLabel}
                        </button>
                      ))}
                    </div>

                    {BYOK_PROVIDERS.includes(active) && (
                      <div className="field-group">
                        <label className="field-label" htmlFor="input-api-key">
                          {catalog.label} Key
                        </label>
                        <input
                          id="input-api-key"
                          type="password"
                          className="studio-input"
                          placeholder={catalog.placeholder}
                          value={draft.keys[active] || ''}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              keys: { ...prev.keys, [active]: e.target.value },
                            }))
                          }
                        />
                        <span className="field-help">
                          Keys stay locally on your device and go directly from Rust to the provider API.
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

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 12 }}>
                  <div className="field-group">
                    <label className="field-label" htmlFor="select-provider-model">
                      Model
                    </label>
                    <select
                      id="select-provider-model"
                      className="studio-select"
                      value={draft.models[active] || modelOptions[0] || 'default'}
                      onChange={(e) =>
                        setDraft((prev) => ({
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
                        setDraft((prev) => ({ ...prev, temperature: parseFloat(e.target.value) }))
                      }
                    />
                  </div>
                </div>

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
                        setDraft((prev) => ({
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
                    <input
                      id="input-local-endpoint"
                      type="text"
                      className="studio-input"
                      placeholder={active === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:1234'}
                      value={
                        active === 'ollama'
                          ? draft.localEndpoints?.ollama || 'http://127.0.0.1:11434'
                          : draft.localEndpoints?.lmstudio || 'http://127.0.0.1:1234'
                      }
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          localEndpoints: {
                            ...(prev.localEndpoints || {}),
                            [active === 'ollama' ? 'ollama' : 'lmstudio']: e.target.value,
                          },
                        }))
                      }
                    />
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    id="btn-test-ai"
                    type="button"
                    className="secondary-btn"
                    disabled={testing}
                    onClick={handleTest}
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

              <hr style={{ border: 'none', borderTop: '1px solid var(--border-hairline)', margin: '4px 0' }} />

              <div className="field-group">
                <label className="field-label">Minimal Theme</label>
                <div className="theme-swatch-grid">
                  {([
                    { id: 'paper', label: 'Paper', bg: '#faf9f6', ink: '#1a1a18' },
                    { id: 'light', label: 'Light', bg: '#ffffff', ink: '#141414' },
                    { id: 'graphite', label: 'Graphite', bg: '#1a1a1a', ink: '#e8e8e5' },
                    { id: 'midnight', label: 'Midnight', bg: '#0d0d0d', ink: '#e0e0dc' },
                  ] as const).map((t) => (
                    <button
                      key={t.id}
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

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                <div className="field-group">
                  <label className="field-label">Editor Font Size ({prefs.fontSize}px)</label>
                  <input
                    type="range"
                    min={14}
                    max={21}
                    step={1}
                    value={prefs.fontSize}
                    onChange={(e) => onUpdatePrefs({ fontSize: parseInt(e.target.value, 10) })}
                  />
                </div>

                <div className="field-group">
                  <label className="field-label">AV Speaking Pace ({prefs.speakingWpm} WPM)</label>
                  <input
                    type="range"
                    min={110}
                    max={185}
                    step={5}
                    value={prefs.speakingWpm}
                    onChange={(e) => onUpdatePrefs({ speakingWpm: parseInt(e.target.value, 10) })}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', gap: 20, fontSize: 12.5 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={prefs.showAuthorship}
                    onChange={(e) => onUpdatePrefs({ showAuthorship: e.target.checked })}
                  />
                  <span>Show AI Authorship gutter marks</span>
                </label>

                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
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
              onUpdateBackupConfig={onUpdateBackupConfig}
              onOpenConnections={() => setActiveTab('connections')}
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

        <div className="modal-footer">
          <button className="secondary-btn" onClick={onClose}>
            {activeTab === 'general' ? 'Cancel' : 'Close'}
          </button>
          {activeTab === 'general' && (
            <button
              id="btn-save-settings"
              className="primary-btn"
              onClick={() => {
                onSaveAI(draft);
                onClose();
              }}
            >
              Save Settings
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

import { useState } from 'react';
import { CheckCircle2, Cloud, KeyRound, Link2, SlidersHorizontal, Wifi, X } from 'lucide-react';
import type {
  AIProviderId,
  AIProviderSettings,
  AppPreferences,
  BackupConfig,
  ConnectionsState,
  RemoteServerConfig,
} from '../types';
import { PROVIDER_CATALOG, runAICompletion } from '../services/aiClient';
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

const PROVIDERS: AIProviderId[] = ['gemini', 'anthropic', 'openai'];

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
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [draft, setDraft] = useState<AIProviderSettings>(aiSettings);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const active = draft.activeProvider;
  const catalog = PROVIDER_CATALOG[active];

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
        text: `Connected to ${catalog.label} (${res.model}) — response: "${res.text.trim()}"`,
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
        style={{ maxWidth: 760 }}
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
              <div className="field-group">
                <label className="field-label">Active AI Provider (Bring Your Own Key)</label>
                <div className="provider-pills">
                  {PROVIDERS.map((id) => (
                    <button
                      key={id}
                      id={`btn-provider-${id}`}
                      className={`provider-pill ${active === id ? 'is-active' : ''}`}
                      onClick={() => {
                        setDraft((prev) => ({ ...prev, activeProvider: id }));
                        setTestResult(null);
                      }}
                    >
                      {PROVIDER_CATALOG[id].label}
                    </button>
                  ))}
                </div>
                <span className="field-help">
                  Keys stay locally on your device. In the Tauri desktop app, requests go directly from
                  Rust to the provider API with zero intermediary servers.
                </span>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="input-api-key">
                  {catalog.label} API Key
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
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 12 }}>
                <div className="field-group">
                  <label className="field-label" htmlFor="select-provider-model">
                    Model
                  </label>
                  <select
                    id="select-provider-model"
                    className="studio-select"
                    value={draft.models[active]}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        models: { ...prev.models, [active]: e.target.value },
                      }))
                    }
                  >
                    {catalog.models.map((m) => (
                      <option key={m} value={m}>
                        {m}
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

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  id="btn-test-ai"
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

import { useEffect, useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { McpSafetyMode, McpServerStatus } from '../types';
import {
  buildMcpClientConfig,
  getMcpStatus,
  loadMcpPreferences,
  regenerateMcpToken,
  saveMcpPreferences,
  setMcpSafetyMode,
  startMcpServer,
  stopMcpServer,
} from '../services/mcpClient';
import { isTauriRuntime } from '../services/storage';

export interface McpSettingsPanelProps {
  rootPath: string;
}

type ClientSnippetTab = 'claude-code' | 'cursor' | 'claude-desktop' | 'codex-cli' | 'windsurf';

const FALLBACK_STATUS: McpServerStatus = {
  running: false,
  port: 18422,
  url: 'http://127.0.0.1:18422/mcp',
  token: 'cad_demo_token_available_in_desktop_app',
  safetyMode: 'propose_only',
  workspaceRoot: '~/Documents/Cadence',
  binaryPath: '/Applications/Cadence.app/Contents/MacOS/cadence',
  requestCount: 0,
  lastActivityAt: null,
};

export function McpSettingsPanel({ rootPath }: McpSettingsPanelProps) {
  const inTauri = isTauriRuntime();
  const [status, setStatus] = useState<McpServerStatus>(() => ({
    ...FALLBACK_STATUS,
    workspaceRoot: rootPath || FALLBACK_STATUS.workspaceRoot,
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clientTab, setClientTab] = useState<ClientSnippetTab>('claude-code');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  useEffect(() => {
    if (!inTauri) return;
    let cancelled = false;
    void getMcpStatus()
      .then((s) => {
        if (!cancelled && s) setStatus(s);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not read MCP status.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [inTauri]);

  const handleToggleServer = async () => {
    if (!inTauri || busy) return;
    setBusy(true);
    setError(null);
    try {
      const prefs = loadMcpPreferences();
      if (status.running) {
        const next = await stopMcpServer();
        setStatus(next);
        saveMcpPreferences({ ...prefs, enabled: false });
      } else {
        const next = await startMcpServer(rootPath, prefs.port, prefs.safetyMode);
        setStatus(next);
        saveMcpPreferences({ ...prefs, enabled: true, port: next.port });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not toggle MCP server.');
    } finally {
      setBusy(false);
    }
  };

  const handleSafetyChange = async (mode: McpSafetyMode) => {
    const prefs = loadMcpPreferences();
    saveMcpPreferences({ ...prefs, safetyMode: mode });
    if (!inTauri) {
      setStatus((prev) => ({ ...prev, safetyMode: mode }));
      return;
    }
    try {
      const next = await setMcpSafetyMode(mode);
      setStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update safety mode.');
    }
  };

  const handleRotateToken = async () => {
    if (!inTauri || busy) return;
    setBusy(true);
    try {
      const next = await regenerateMcpToken();
      setStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rotate token.');
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const effectiveStatus: McpServerStatus = {
    ...status,
    workspaceRoot: status.workspaceRoot || rootPath || FALLBACK_STATUS.workspaceRoot,
  };
  const snippet = buildMcpClientConfig(clientTab, effectiveStatus);
  const currentSafety: McpSafetyMode =
    effectiveStatus.safetyMode === 'direct_with_snapshots'
      ? 'direct_with_snapshots'
      : 'propose_only';

  return (
    <div className="settings-section-stack">
      <div className="settings-pane-header">
        <div>
          <h3 className="settings-pane-title">Agents (MCP)</h3>
          <p className="settings-pane-desc">
            Let Claude Code, Cursor, Claude Desktop, or Antigravity read your vault, match your
            Voice Profiles, and propose inline Accept/Reject diffs directly inside Cadence.
          </p>
        </div>
      </div>

      {/* Status + Enable Card */}
      <div className="settings-card">
        <div className="settings-card-row">
          <div className="settings-card-info">
            <div className="settings-card-title">
              <Bot size={14} strokeWidth={1.6} />
              <span>Local MCP Server</span>
              <span
                className={`settings-status-pill ${effectiveStatus.running ? 'is-live' : ''}`}
              >
                {effectiveStatus.running ? `Live · :${effectiveStatus.port}` : 'Off'}
              </span>
            </div>
            <div className="settings-card-sub">
              {inTauri
                ? effectiveStatus.running
                  ? `Listening on ${effectiveStatus.url} · ${effectiveStatus.requestCount} requests`
                  : 'Localhost-only (127.0.0.1) with Keychain Bearer auth. Also supports headless `cadence --mcp` stdio.'
                : 'Available in the Cadence desktop app. Preview client setup configs below.'}
            </div>
          </div>

          <button
            id="btn-toggle-mcp-server"
            type="button"
            className={`btn ${effectiveStatus.running ? 'btn-ghost' : 'btn-primary'}`}
            disabled={!inTauri || busy}
            onClick={() => void handleToggleServer()}
          >
            {busy ? 'Working…' : effectiveStatus.running ? 'Stop Server' : 'Enable MCP'}
          </button>
        </div>

        {error && <div className="settings-inline-error">{error}</div>}
      </div>

      {/* Safety Mode */}
      <div className="settings-card">
        <div className="settings-card-title" style={{ marginBottom: 8 }}>
          <ShieldCheck size={14} strokeWidth={1.6} />
          <span>Agent Write Safety</span>
        </div>
        <div className="mcp-safety-grid" role="radiogroup" aria-label="MCP safety mode">
          <button
            type="button"
            role="radio"
            aria-checked={currentSafety === 'propose_only'}
            className={`mcp-safety-option ${currentSafety === 'propose_only' ? 'is-selected' : ''}`}
            onClick={() => void handleSafetyChange('propose_only')}
          >
            <div className="mcp-safety-title">Propose Diffs &amp; Comments Only</div>
            <div className="mcp-safety-sub">
              Recommended. Agents send live per-hunk diffs, margin notes, and shelf stashes without
              modifying files directly.
            </div>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={currentSafety === 'direct_with_snapshots'}
            className={`mcp-safety-option ${currentSafety === 'direct_with_snapshots' ? 'is-selected' : ''}`}
            onClick={() => void handleSafetyChange('direct_with_snapshots')}
          >
            <div className="mcp-safety-title">Allow Direct Edits (Auto-Snapshots)</div>
            <div className="mcp-safety-sub">
              Agents can create, edit, rename, and trash files. Every edit saves a recovery snapshot
              first; deletes always go to Trash.
            </div>
          </button>
        </div>
      </div>

      {/* One-Click Client Setup */}
      <div className="settings-card">
        <div className="settings-card-row" style={{ marginBottom: 8 }}>
          <div className="settings-card-title">
            <Terminal size={14} strokeWidth={1.6} />
            <span>Connect Your Agent Client</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            style={{ height: 26, fontSize: 11.5, padding: '0 9px' }}
            onClick={() => void copyText('snippet', snippet)}
          >
            {copiedId === 'snippet' ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedId === 'snippet' ? 'Copied' : 'Copy Config'}</span>
          </button>
        </div>

        <div className="provider-pills" style={{ marginBottom: 8 }}>
          {(
            [
              { id: 'claude-code', label: 'Claude Code' },
              { id: 'cursor', label: 'Cursor' },
              { id: 'claude-desktop', label: 'Claude Desktop' },
              { id: 'codex-cli', label: 'Codex CLI' },
              { id: 'windsurf', label: 'Windsurf' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              className={`provider-pill ${clientTab === t.id ? 'is-active' : ''}`}
              onClick={() => setClientTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <pre className="mcp-code-block">{snippet}</pre>
      </div>

      {/* Collapsed Advanced Credentials */}
      <div className="settings-disclosure">
        <button
          type="button"
          className="settings-disclosure-trigger"
          onClick={() => setShowAdvanced((v) => !v)}
          aria-expanded={showAdvanced}
        >
          <KeyRound size={12} />
          <span>{showAdvanced ? 'Hide Endpoint & Token' : 'Endpoint & Bearer Token'}</span>
        </button>

        {showAdvanced && (
          <div className="settings-disclosure-body">
            <div className="settings-kv-row">
              <span className="settings-kv-label">Endpoint</span>
              <code className="settings-kv-code">{effectiveStatus.url}</code>
              <button
                type="button"
                className="mini-action"
                onClick={() => void copyText('url', effectiveStatus.url)}
                title="Copy endpoint URL"
              >
                {copiedId === 'url' ? <Check size={11} /> : <Copy size={11} />}
              </button>
            </div>
            <div className="settings-kv-row">
              <span className="settings-kv-label">Bearer Token</span>
              <code className="settings-kv-code">
                {effectiveStatus.token.slice(0, 12)}••••••••
              </code>
              <button
                type="button"
                className="mini-action"
                onClick={() => void copyText('token', effectiveStatus.token)}
                title="Copy Bearer token"
              >
                {copiedId === 'token' ? <Check size={11} /> : <Copy size={11} />}
              </button>
              {inTauri && (
                <button
                  type="button"
                  className="mini-action"
                  onClick={() => void handleRotateToken()}
                  disabled={busy}
                  title="Regenerate token"
                >
                  <RefreshCw size={11} />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

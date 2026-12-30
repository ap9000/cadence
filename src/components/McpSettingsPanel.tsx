import { useEffect, useState } from 'react';
import {
  Bot,
  Brain,
  Check,
  Copy,
  Database,
  FolderGit2,
  FolderOpen,
  GitBranch,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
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
import {
  buildAgentMemoryProtocolSnippet,
  getMemoryHubStatus,
  initMemorySpace,
  linkGithubRepo,
  linkLocalRepo,
  rebuildMemoryIndex,
  searchMemoryHub,
  syncLinkedRepo,
  unlinkRepo,
  type MemoryHubStatus,
  type MemorySearchHit,
} from '../services/memoryHubClient';
import { isTauriRuntime, pickLocalFolder } from '../services/storage';

export interface McpSettingsPanelProps {
  rootPath: string;
  onRefreshWorkspace?: () => void;
  onOpenDoc?: (path: string) => void;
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

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function McpSettingsPanel({
  rootPath,
  onRefreshWorkspace,
  onOpenDoc,
}: McpSettingsPanelProps) {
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

  // Agent Memory & Multi-Repo Hub state
  const [hubStatus, setHubStatus] = useState<MemoryHubStatus | null>(null);
  const [hubBusy, setHubBusy] = useState(false);
  const [hubError, setHubError] = useState<string | null>(null);
  const [githubInput, setGithubInput] = useState('');
  const [syncingSlug, setSyncingSlug] = useState<string | null>(null);
  const [showMemorySearch, setShowMemorySearch] = useState(false);
  const [memoryQuery, setMemoryQuery] = useState('');
  const [memoryHits, setMemoryHits] = useState<MemorySearchHit[]>([]);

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
    if (rootPath) {
      void getMemoryHubStatus(rootPath)
        .then((hs) => {
          if (!cancelled && hs) setHubStatus(hs);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [inTauri, rootPath]);

  const refreshHub = async () => {
    if (!inTauri || !rootPath) return;
    const next = await getMemoryHubStatus(rootPath);
    if (next) setHubStatus(next);
  };

  const handleInitMemory = async () => {
    if (!inTauri || !rootPath || hubBusy) return;
    setHubBusy(true);
    setHubError(null);
    try {
      const next = await initMemorySpace(rootPath);
      setHubStatus(next);
      onRefreshWorkspace?.();
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Could not initialize Memory Space.');
    } finally {
      setHubBusy(false);
    }
  };

  const handleRebuildIndex = async () => {
    if (!inTauri || !rootPath || hubBusy) return;
    setHubBusy(true);
    setHubError(null);
    try {
      const next = await rebuildMemoryIndex(rootPath);
      setHubStatus(next);
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Could not rebuild SQLite index.');
    } finally {
      setHubBusy(false);
    }
  };

  const handleLinkLocalRepo = async () => {
    if (!inTauri || !rootPath || hubBusy) return;
    setHubError(null);
    const chosen = await pickLocalFolder();
    if (!chosen) return;
    setHubBusy(true);
    try {
      await linkLocalRepo(rootPath, chosen);
      await refreshHub();
      onRefreshWorkspace?.();
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Could not link local repository.');
    } finally {
      setHubBusy(false);
    }
  };

  const handleLinkGithubRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    const slug = githubInput.trim();
    if (!inTauri || !rootPath || !slug || hubBusy) return;
    setHubBusy(true);
    setHubError(null);
    try {
      await linkGithubRepo(rootPath, slug);
      setGithubInput('');
      await refreshHub();
      onRefreshWorkspace?.();
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Could not link GitHub repository.');
    } finally {
      setHubBusy(false);
    }
  };

  const handleSyncRepo = async (slug: string) => {
    if (!inTauri || !rootPath || syncingSlug) return;
    setSyncingSlug(slug);
    setHubError(null);
    try {
      await syncLinkedRepo(rootPath, slug);
      await refreshHub();
      onRefreshWorkspace?.();
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Could not sync repository.');
    } finally {
      setSyncingSlug(null);
    }
  };

  const handleUnlinkRepo = async (slug: string) => {
    if (!inTauri || !rootPath || hubBusy) return;
    setHubBusy(true);
    setHubError(null);
    try {
      await unlinkRepo(rootPath, slug);
      await refreshHub();
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Could not unlink repository.');
    } finally {
      setHubBusy(false);
    }
  };

  const handleMemorySearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inTauri || !rootPath || !memoryQuery.trim()) return;
    setHubError(null);
    try {
      const hits = await searchMemoryHub(rootPath, memoryQuery, { limit: 6 });
      setMemoryHits(hits);
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Search failed.');
    }
  };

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
          <h3 className="settings-pane-title">Agents (MCP) &amp; Memory Hub</h3>
          <p className="settings-pane-desc">
            Give Claude Code, Cursor, Codex, and Antigravity shared Markdown+Git persistent memory,
            a Rust SQLite FTS5 index, and cross-repo GitHub context over local MCP.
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

      {/* Agent Memory Space (Markdown + Git Source of Truth + Rust SQLite FTS5 Index) */}
      <div className="settings-card">
        <div className="settings-card-row">
          <div className="settings-card-info">
            <div className="settings-card-title">
              <Brain size={14} strokeWidth={1.6} />
              <span>Agent Memory Space</span>
              <span className={`settings-status-pill ${hubStatus?.initialized ? 'is-live' : ''}`}>
                {hubStatus?.initialized
                  ? `${hubStatus.memoryDocCount} notes · ${hubStatus.indexedChunkCount ?? hubStatus.indexedDocCount} chunks · ${hubStatus.graphEdgeCount ?? 0} edges`
                  : 'Optional'}
              </span>
            </div>
            <div className="settings-card-sub">
              Human-editable Markdown in <code>Memory/</code> backed by a rebuildable Rust SQLite
              v2 RRF engine (section BM25 + aliases + 2-hop graph + bi-temporal validity,{' '}
              {formatBytes(hubStatus?.indexSizeBytes || 0)}).
            </div>
          </div>

          <div className="memory-hub-actions">
            {hubStatus?.initialized ? (
              <>
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ height: 28, fontSize: 11.5 }}
                  disabled={!inTauri || hubBusy}
                  onClick={() => void handleRebuildIndex()}
                  title="Rebuild disposable SQLite FTS5 + graph index from Markdown files"
                >
                  <Database size={12} />
                  <span>{hubBusy ? 'Indexing…' : 'Rebuild Index'}</span>
                </button>
                {onOpenDoc && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ height: 28, fontSize: 11.5 }}
                    onClick={() => onOpenDoc('Memory/core/profile.md')}
                  >
                    Open Core
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                style={{ height: 28, fontSize: 11.5 }}
                disabled={!inTauri || hubBusy}
                onClick={() => void handleInitMemory()}
              >
                {hubBusy ? 'Initializing…' : 'Initialize Memory/'}
              </button>
            )}
          </div>
        </div>

        <div className="memory-hub-toolbar">
          <button
            type="button"
            className="btn btn-ghost"
            style={{ height: 26, fontSize: 11.5, padding: '0 9px' }}
            onClick={() => void copyText('protocol', buildAgentMemoryProtocolSnippet())}
          >
            {copiedId === 'protocol' ? <Check size={12} /> : <Copy size={12} />}
            <span>
              {copiedId === 'protocol' ? 'Copied Prompt' : 'Copy AGENTS.md Memory Protocol'}
            </span>
          </button>
          {inTauri && (
            <button
              type="button"
              className="btn btn-ghost"
              style={{ height: 26, fontSize: 11.5, padding: '0 9px' }}
              onClick={() => setShowMemorySearch((v) => !v)}
            >
              <Search size={12} />
              <span>{showMemorySearch ? 'Hide Search' : 'Test Hybrid RRF Search'}</span>
            </button>
          )}
        </div>

        {showMemorySearch && inTauri && (
          <div className="memory-search-box">
            <form className="memory-search-form" onSubmit={(e) => void handleMemorySearchSubmit(e)}>
              <input
                type="text"
                className="studio-input"
                placeholder="Search across Memory/, aliases, graph links, and repos…"
                value={memoryQuery}
                onChange={(e) => setMemoryQuery(e.target.value)}
              />
              <button type="submit" className="btn btn-primary" style={{ height: 30, fontSize: 11.5 }}>
                Search
              </button>
            </form>
            {memoryHits.length > 0 && (
              <div className="memory-hit-list">
                {memoryHits.map((hit, idx) => (
                  <button
                    key={`${hit.path}-${hit.section || idx}`}
                    type="button"
                    className="memory-hit-row"
                    onClick={() => {
                      if (!hit.path.startsWith('repo::') && onOpenDoc) {
                        onOpenDoc(hit.path);
                      }
                    }}
                  >
                    <div className="memory-hit-top">
                      <span className="memory-hit-title">
                        {hit.title}
                        {hit.section ? ` › ${hit.section}` : ''}
                      </span>
                      <span className="memory-hit-badge">
                        {hit.matchedBy && hit.matchedBy.length > 0
                          ? hit.matchedBy.join(' + ')
                          : hit.tier}
                      </span>
                    </div>
                    <div className="memory-hit-path">
                      {hit.path}
                      {hit.supersededFrom ? ` · updated from ${hit.supersededFrom}` : ''}
                    </div>
                    <div className="memory-hit-snippet">{hit.snippet}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Multi-Repo GitHub Bridge */}
      <div className="settings-card">
        <div className="settings-card-row" style={{ marginBottom: 10 }}>
          <div className="settings-card-info">
            <div className="settings-card-title">
              <FolderGit2 size={14} strokeWidth={1.6} />
              <span>Linked GitHub &amp; Local Repositories</span>
              <span className="settings-status-pill">
                {hubStatus?.linkedRepoCount || 0} linked
              </span>
            </div>
            <div className="settings-card-sub">
              Indexes only high-signal docs (<code>AGENTS.md</code>, <code>CLAUDE.md</code>,{' '}
              <code>README.md</code>, <code>docs/</code>) so agents share context across all your
              repos without cloning gigabytes of code.
            </div>
          </div>

          <button
            type="button"
            className="btn btn-ghost"
            style={{ height: 28, fontSize: 11.5 }}
            disabled={!inTauri || hubBusy}
            onClick={() => void handleLinkLocalRepo()}
            title="Link a local git repository folder on disk"
          >
            <FolderOpen size={12} />
            <span>Link Local Repo</span>
          </button>
        </div>

        <form className="repo-link-form" onSubmit={(e) => void handleLinkGithubRepo(e)}>
          <input
            type="text"
            className="studio-input"
            placeholder="owner/repo (e.g. ap9000/cadence) — uses gh CLI or GitHub API"
            value={githubInput}
            onChange={(e) => setGithubInput(e.target.value)}
            disabled={!inTauri || hubBusy}
          />
          <button
            type="submit"
            className="btn btn-primary"
            style={{ height: 30, fontSize: 11.5 }}
            disabled={!inTauri || hubBusy || !githubInput.trim()}
          >
            <Plus size={12} />
            <span>Link GitHub</span>
          </button>
        </form>

        {hubError && <div className="settings-inline-error">{hubError}</div>}

        {hubStatus && hubStatus.repos.length > 0 && (
          <div className="linked-repo-list">
            {hubStatus.repos.map((repo) => (
              <div key={repo.slug} className="linked-repo-row">
                <div className="linked-repo-info">
                  <div className="linked-repo-name">
                    <span>{repo.name}</span>
                    {repo.branch && (
                      <span className="linked-repo-branch">
                        <GitBranch size={10} />
                        {repo.branch}
                      </span>
                    )}
                  </div>
                  <div className="linked-repo-meta">
                    {repo.indexedDocs} docs indexed · {repo.localPath ? 'Local' : 'GitHub'} ·{' '}
                    <code>{repo.memoryFolder}</code>
                  </div>
                </div>
                <div className="linked-repo-actions">
                  {onOpenDoc && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ height: 24, fontSize: 11, padding: '0 8px' }}
                      onClick={() => onOpenDoc(`${repo.memoryFolder}/overview.md`)}
                    >
                      Memory
                    </button>
                  )}
                  <button
                    type="button"
                    className="mini-action"
                    disabled={syncingSlug === repo.slug}
                    onClick={() => void handleSyncRepo(repo.slug)}
                    title="Re-sync repository docs & index"
                    aria-label={`Sync ${repo.name}`}
                  >
                    <RefreshCw size={11} />
                  </button>
                  <button
                    type="button"
                    className="mini-action"
                    disabled={hubBusy}
                    onClick={() => void handleUnlinkRepo(repo.slug)}
                    title="Unlink repository (keeps Memory/ notes intact)"
                    aria-label={`Unlink ${repo.name}`}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Safety Mode */}
      <div className="settings-card">
        <div className="settings-card-title" style={{ marginBottom: 8 }}>
          <ShieldCheck size={14} strokeWidth={1.6} />
          <span>Agent Write Safety (Human Drafts)</span>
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
              Recommended. Agents can persist notes in <code>Memory/</code> while human drafts only
              receive reviewable diffs and margin notes.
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

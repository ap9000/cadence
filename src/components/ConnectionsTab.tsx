import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  GitBranch,
  Globe,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Unlink,
} from 'lucide-react';
import type { ConnectedAccount, ConnectionsState, LocalToolStatus, PublishProviderId } from '../types';
import {
  GithubSlowDownError,
  connectGithubCli,
  connectGoogleOAuth,
  disconnectProvider,
  parseGithubSlowDownError,
  pollGithubDeviceFlow,
  saveProviderSecret,
  startGithubDeviceFlow,
  type GithubDeviceChallenge,
} from '../services/publishing';
import { isTauriRuntime } from '../services/storage';

export interface ConnectionsTabProps {
  connections: ConnectionsState;
  onUpdateConnections: (next: ConnectionsState) => void;
  ghTool?: LocalToolStatus;
  onRescanTools?: () => void;
}

interface ProviderFeedback {
  ok: boolean;
  text: string;
}

function extractHost(url: string): string {
  try {
    const normalized = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    return new URL(normalized).host;
  } catch {
    return url.trim();
  }
}

function normalizeSiteUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function ConnectionsTab({
  connections,
  onUpdateConnections,
  ghTool,
  onRescanTools,
}: ConnectionsTabProps) {
  const inTauri = isTauriRuntime();

  // Ephemeral secret inputs (never persisted to localStorage)
  const [googleClientSecret, setGoogleClientSecret] = useState('');
  const [githubAuthMode, setGithubAuthMode] = useState<'cli' | 'device' | 'pat'>(() =>
    ghTool?.installed ? 'cli' : 'device'
  );
  const [githubPat, setGithubPat] = useState('');
  const [githubPatHandle, setGithubPatHandle] = useState(
    connections.github.accountLabel || ''
  );
  const [ghostAdminKey, setGhostAdminKey] = useState('');
  const [wpAppPassword, setWpAppPassword] = useState('');

  // GitHub Device Flow state
  const [deviceChallenge, setDeviceChallenge] = useState<GithubDeviceChallenge | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [pollingGithub, setPollingGithub] = useState(false);

  // Per-provider busy + feedback states
  const [busy, setBusy] = useState<Partial<Record<PublishProviderId, boolean>>>({});
  const [feedback, setFeedback] = useState<Partial<Record<PublishProviderId, ProviderFeedback>>>({});

  // Keep latest connections & challenge in refs for async polling callbacks
  const connectionsRef = useRef(connections);
  const challengeRef = useRef(deviceChallenge);
  useEffect(() => {
    connectionsRef.current = connections;
  }, [connections]);
  useEffect(() => {
    challengeRef.current = deviceChallenge;
  }, [deviceChallenge]);

  const updateProvider = (provider: PublishProviderId, patch: Partial<ConnectedAccount>) => {
    const current = connectionsRef.current;
    onUpdateConnections({
      ...current,
      [provider]: {
        ...current[provider],
        ...patch,
        provider,
      },
    });
  };

  const setProviderBusy = (provider: PublishProviderId, value: boolean) => {
    setBusy((prev) => ({ ...prev, [provider]: value }));
  };

  const setProviderFeedback = (provider: PublishProviderId, msg: ProviderFeedback | undefined) => {
    setFeedback((prev) => ({ ...prev, [provider]: msg }));
  };

  const checkGithubApproval = async (silentPending = false) => {
    const currentChallenge = challengeRef.current;
    if (!currentChallenge) return;
    const clientId = (connectionsRef.current.github.clientId || '').trim();
    if (!clientId) return;

    setPollingGithub(true);
    try {
      const result = await pollGithubDeviceFlow(clientId, currentChallenge.deviceCode);
      setDeviceChallenge(null);
      updateProvider('github', {
        connected: true,
        accountLabel: result.accountLabel,
        connectedAt: new Date().toISOString(),
      });
      setProviderFeedback('github', {
        ok: true,
        text: `Connected GitHub as @${result.accountLabel}. Token stored in OS Keychain.`,
      });
    } catch (err) {
      const slowDownSec =
        err instanceof GithubSlowDownError ? err.intervalSec : parseGithubSlowDownError(err);
      if (slowDownSec !== null) {
        const nextInterval = Math.max((currentChallenge.interval || 5) + 5, slowDownSec);
        setDeviceChallenge((prev) =>
          prev && prev.deviceCode === currentChallenge.deviceCode
            ? { ...prev, interval: nextInterval }
            : prev
        );
        setProviderFeedback('github', {
          ok: true,
          text: `GitHub requested slower polling — backing off to every ${nextInterval}s while waiting for approval.`,
        });
        return;
      }

      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toUpperCase().includes('PENDING') || msg.toLowerCase().includes('slow_down')) {
        if (msg.toLowerCase().includes('slow_down')) {
          const nextInterval = Math.max(10, (currentChallenge.interval || 5) + 5);
          setDeviceChallenge((prev) =>
            prev && prev.deviceCode === currentChallenge.deviceCode
              ? { ...prev, interval: nextInterval }
              : prev
          );
        }
        if (!silentPending) {
          setProviderFeedback('github', {
            ok: true,
            text: 'Waiting for approval in GitHub. Finish authorizing in your browser and check again.',
          });
        }
      } else {
        setDeviceChallenge(null);
        setProviderFeedback('github', { ok: false, text: msg });
      }
    } finally {
      setPollingGithub(false);
    }
  };

  // Auto-poll GitHub Device Flow while a challenge is active
  useEffect(() => {
    if (!deviceChallenge) return;
    const intervalMs = Math.max(5, deviceChallenge.interval || 5) * 1000;
    const timer = window.setInterval(() => {
      void checkGithubApproval(true);
    }, intervalMs);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceChallenge?.deviceCode, deviceChallenge?.interval]);

  const handleConnectGoogle = async () => {
    const clientId = (connections.google.clientId || '').trim();
    setProviderFeedback('google', undefined);
    if (!clientId) {
      setProviderFeedback('google', {
        ok: false,
        text: 'Enter your Google OAuth Desktop Client ID first.',
      });
      return;
    }
    setProviderBusy('google', true);
    try {
      const res = await connectGoogleOAuth(clientId, googleClientSecret);
      setGoogleClientSecret('');
      updateProvider('google', {
        connected: true,
        accountLabel: res.accountLabel,
        clientId,
        driveFolder: connections.google.driveFolder?.trim() || 'Cadence Drafts',
        connectedAt: new Date().toISOString(),
      });
      setProviderFeedback('google', {
        ok: true,
        text: `Connected to Google as ${res.accountLabel}. Refresh token saved in OS Keychain.`,
      });
    } catch (err) {
      setProviderFeedback('google', {
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProviderBusy('google', false);
    }
  };

  const handleStartGithubDevice = async () => {
    const clientId = (connections.github.clientId || '').trim();
    setProviderFeedback('github', undefined);
    if (!clientId) {
      setProviderFeedback('github', {
        ok: false,
        text: 'Enter your GitHub OAuth App Client ID first.',
      });
      return;
    }
    setProviderBusy('github', true);
    try {
      const challenge = await startGithubDeviceFlow(clientId);
      setDeviceChallenge(challenge);
      setProviderFeedback('github', {
        ok: true,
        text: 'Browser opened to GitHub. Enter the one-time code below to authorize Cadence.',
      });
    } catch (err) {
      setProviderFeedback('github', {
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProviderBusy('github', false);
    }
  };

  const handleConnectGithubCli = async () => {
    setProviderFeedback('github', undefined);
    setProviderBusy('github', true);
    try {
      const res = await connectGithubCli();
      updateProvider('github', {
        connected: true,
        accountLabel: res.accountLabel,
        branch: connections.github.branch?.trim() || 'main',
        targetPath: connections.github.targetPath?.trim() || 'content/posts',
        connectedAt: new Date().toISOString(),
      });
      setProviderFeedback('github', {
        ok: true,
        text: `Connected GitHub as @${res.accountLabel} via GitHub CLI (gh). Token stored securely in OS Keychain.`,
      });
    } catch (err) {
      setProviderFeedback('github', {
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProviderBusy('github', false);
    }
  };

  const handleSaveGithubPat = async () => {
    const token = githubPat.trim();
    setProviderFeedback('github', undefined);
    if (!token) {
      setProviderFeedback('github', {
        ok: false,
        text: 'Paste a GitHub Personal Access Token (with repo scope) to save.',
      });
      return;
    }
    setProviderBusy('github', true);
    try {
      await saveProviderSecret('oauth:github:access_token', token);
      setGithubPat('');
      const label = githubPatHandle.trim() || 'Personal Access Token';
      updateProvider('github', {
        connected: true,
        accountLabel: label,
        branch: connections.github.branch?.trim() || 'main',
        targetPath: connections.github.targetPath?.trim() || 'content/posts',
        connectedAt: new Date().toISOString(),
      });
      setProviderFeedback('github', {
        ok: true,
        text: inTauri
          ? 'GitHub token saved securely to OS Keychain.'
          : 'GitHub token stored in session memory (browser preview).',
      });
    } catch (err) {
      setProviderFeedback('github', {
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProviderBusy('github', false);
    }
  };

  const handleConnectGhost = async () => {
    const siteUrl = normalizeSiteUrl(connections.ghost.siteUrl || '');
    const key = ghostAdminKey.trim();
    setProviderFeedback('ghost', undefined);

    if (!siteUrl) {
      setProviderFeedback('ghost', { ok: false, text: 'Enter your Ghost Site URL.' });
      return;
    }
    if (!key && !connections.ghost.connected) {
      setProviderFeedback('ghost', {
        ok: false,
        text: 'Enter your Ghost Admin API Key (format: id:secret).',
      });
      return;
    }
    if (key && !key.includes(':')) {
      setProviderFeedback('ghost', {
        ok: false,
        text: 'Ghost Admin API Key must use the id:secret format from Ghost Settings → Integrations.',
      });
      return;
    }

    setProviderBusy('ghost', true);
    try {
      if (key) {
        await saveProviderSecret('secret:ghost:admin_key', key);
        setGhostAdminKey('');
      }
      updateProvider('ghost', {
        connected: true,
        siteUrl,
        accountLabel: extractHost(siteUrl),
        connectedAt: new Date().toISOString(),
      });
      setProviderFeedback('ghost', {
        ok: true,
        text: inTauri
          ? `Connected to ${extractHost(siteUrl)}. Admin API key stored in OS Keychain.`
          : `Saved ${extractHost(siteUrl)} in browser session memory.`,
      });
    } catch (err) {
      setProviderFeedback('ghost', {
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProviderBusy('ghost', false);
    }
  };

  const handleConnectWordPress = async () => {
    const siteUrl = normalizeSiteUrl(connections.wordpress.siteUrl || '');
    const username = (connections.wordpress.username || '').trim();
    const password = wpAppPassword.trim();
    setProviderFeedback('wordpress', undefined);

    if (!siteUrl || !username) {
      setProviderFeedback('wordpress', {
        ok: false,
        text: 'Enter both your WordPress Site URL and Username.',
      });
      return;
    }
    if (!password && !connections.wordpress.connected) {
      setProviderFeedback('wordpress', {
        ok: false,
        text: 'Enter your WordPress Application Password.',
      });
      return;
    }

    setProviderBusy('wordpress', true);
    try {
      if (password) {
        await saveProviderSecret('secret:wordpress:app_password', password);
        setWpAppPassword('');
      }
      const host = extractHost(siteUrl);
      updateProvider('wordpress', {
        connected: true,
        siteUrl,
        username,
        accountLabel: `${username}@${host}`,
        connectedAt: new Date().toISOString(),
      });
      setProviderFeedback('wordpress', {
        ok: true,
        text: inTauri
          ? `Connected to ${host} as ${username}. Application password saved in OS Keychain.`
          : `Saved WordPress credentials for ${host} in browser session memory.`,
      });
    } catch (err) {
      setProviderFeedback('wordpress', {
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProviderBusy('wordpress', false);
    }
  };

  const handleDisconnect = async (provider: PublishProviderId) => {
    setProviderBusy(provider, true);
    setProviderFeedback(provider, undefined);
    try {
      await disconnectProvider(provider);
      if (provider === 'github') {
        setDeviceChallenge(null);
      }
      updateProvider(provider, {
        connected: false,
        accountLabel: undefined,
        connectedAt: undefined,
      });
      setProviderFeedback(provider, {
        ok: true,
        text: 'Disconnected and removed credentials from secure storage.',
      });
    } catch (err) {
      setProviderFeedback(provider, {
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProviderBusy(provider, false);
    }
  };

  const handleCopyDeviceCode = async () => {
    if (!deviceChallenge) return;
    try {
      await navigator.clipboard.writeText(deviceChallenge.userCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const cardStyle: React.CSSProperties = {
    border: '1px solid var(--border-hairline)',
    borderRadius: 'var(--radius-md)',
    background: 'var(--bg-surface)',
    padding: '14px 16px',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
  };

  const cardHeaderStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    flexWrap: 'wrap',
  };

  const providerTitleRowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 9,
  };

  const providerIconWrapStyle: React.CSSProperties = {
    width: 30,
    height: 30,
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--border-hairline)',
    background: 'var(--bg-elevated)',
    color: 'var(--accent)',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  };

  const renderStatusBadge = (account: ConnectedAccount, provider: PublishProviderId) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
      {account.connected ? (
        <>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '3px 8px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 500,
              background: 'var(--diff-add-bg)',
              color: 'var(--diff-add-ink)',
            }}
          >
            <CheckCircle2 size={12} />
            <span>{account.accountLabel || 'Connected'}</span>
          </span>
          <button
            type="button"
            className="secondary-btn"
            style={{ height: 26, padding: '0 8px', fontSize: 11.5 }}
            disabled={Boolean(busy[provider])}
            onClick={() => void handleDisconnect(provider)}
          >
            <Unlink size={12} />
            <span>Disconnect</span>
          </button>
        </>
      ) : (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '3px 8px',
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 500,
            border: '1px solid var(--border-hairline)',
            background: 'var(--bg-elevated)',
            color: 'var(--ink-muted)',
          }}
        >
          Not connected
        </span>
      )}
    </div>
  );

  const renderFeedback = (provider: PublishProviderId) => {
    const item = feedback[provider];
    if (!item) return null;
    return <div className={item.ok ? 'ai-notice' : 'ai-error'}>{item.text}</div>;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Security / OS Keychain Banner */}
      <div
        className="ai-notice"
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: 10,
          padding: '10px 12px',
        }}
      >
        <ShieldCheck
          size={16}
          style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 1 }}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 12.5, fontWeight: 600 }}>
              {inTauri ? 'OS Keychain Protection Active' : 'Browser Preview Storage Mode'}
            </strong>
            <span
              className="diff-badge"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <Lock size={10} />
              {inTauri ? 'OS Keychain' : 'Session Only'}
            </span>
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--ink-secondary)', lineHeight: 1.45 }}>
            {inTauri
              ? 'OAuth tokens, Ghost Admin keys, and WordPress application passwords are stored directly in your system Keychain (macOS Keychain, Windows Credential Manager, or Linux Secret Service). Only non-secret labels, URLs, and folder names are saved in local preferences.'
              : 'You are viewing Cadence in browser preview. Secrets stay in temporary session memory only; launch the Cadence desktop app for OS Keychain encryption and native system-browser OAuth.'}
          </span>
        </div>
      </div>

      {/* 1. Google (Docs & Drive) */}
      <section style={cardStyle} aria-label="Google Docs and Drive Connection">
        <div style={cardHeaderStyle}>
          <div style={providerTitleRowStyle}>
            <div style={providerIconWrapStyle}>
              <FileText size={15} />
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-primary)' }}>
                Google Docs &amp; Drive
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                Push formatted prose, Courier screenplays, and 2-column AV tables directly to Google
                Docs.
              </div>
            </div>
          </div>
          {renderStatusBadge(connections.google, 'google')}
        </div>

        <div className="modal-form-grid-2">
          <div className="field-group">
            <label className="field-label" htmlFor="conn-google-client-id">
              OAuth Desktop Client ID
            </label>
            <input
              id="conn-google-client-id"
              type="text"
              className="studio-input"
              placeholder="1234567890-abc.apps.googleusercontent.com"
              value={connections.google.clientId || ''}
              onChange={(e) => updateProvider('google', { clientId: e.target.value })}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="conn-google-folder">
              Default Drive Folder
            </label>
            <input
              id="conn-google-folder"
              type="text"
              className="studio-input"
              placeholder="Cadence Drafts"
              value={connections.google.driveFolder || ''}
              onChange={(e) => updateProvider('google', { driveFolder: e.target.value })}
            />
          </div>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="conn-google-client-secret">
            OAuth Client Secret{' '}
            <span style={{ color: 'var(--ink-muted)', fontWeight: 400 }}>
              (optional — if required by your GCP Desktop client)
            </span>
          </label>
          <input
            id="conn-google-client-secret"
            type="password"
            className="studio-input"
            placeholder="GOCSPX-…"
            value={googleClientSecret}
            onChange={(e) => setGoogleClientSecret(e.target.value)}
          />
          <span className="field-help">
            Uses PKCE with an ephemeral localhost callback and minimal <code>drive.file</code> scope.
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <button
            id="btn-connect-google"
            type="button"
            className="primary-btn"
            disabled={Boolean(busy.google)}
            onClick={() => void handleConnectGoogle()}
          >
            <ExternalLink size={13} />
            <span>
              {busy.google
                ? 'Waiting for browser sign-in…'
                : connections.google.connected
                  ? 'Reconnect via System Browser (PKCE)'
                  : 'Connect via System Browser (PKCE)'}
            </span>
          </button>
        </div>

        {renderFeedback('google')}
      </section>

      {/* 2. GitHub */}
      <section style={cardStyle} aria-label="GitHub Connection">
        <div style={cardHeaderStyle}>
          <div style={providerTitleRowStyle}>
            <div style={providerIconWrapStyle}>
              <GitBranch size={15} />
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-primary)' }}>
                GitHub
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                Commit Markdown with YAML frontmatter, open Pull Requests, or back up your workspace
                privately.
              </div>
            </div>
          </div>
          {renderStatusBadge(connections.github, 'github')}
        </div>

        <div className="modal-form-grid-3">
          <div className="field-group">
            <label className="field-label" htmlFor="conn-github-repo">
              Default Blog Repository
            </label>
            <input
              id="conn-github-repo"
              type="text"
              className="studio-input"
              placeholder="owner/repo"
              value={connections.github.repo || ''}
              onChange={(e) => updateProvider('github', { repo: e.target.value })}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="conn-github-branch">
              Branch
            </label>
            <input
              id="conn-github-branch"
              type="text"
              className="studio-input"
              placeholder="main"
              value={connections.github.branch || ''}
              onChange={(e) => updateProvider('github', { branch: e.target.value })}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="conn-github-path">
              Target Path
            </label>
            <input
              id="conn-github-path"
              type="text"
              className="studio-input"
              placeholder="content/posts"
              value={connections.github.targetPath || ''}
              onChange={(e) => updateProvider('github', { targetPath: e.target.value })}
            />
          </div>
        </div>

        {/* Auth method switcher */}
        <div className="modal-form-grid-3">
          <button
            type="button"
            className={`provider-pill ${githubAuthMode === 'cli' ? 'is-active' : ''}`}
            style={{ padding: '7px 10px', fontSize: 12 }}
            onClick={() => setGithubAuthMode('cli')}
          >
            GitHub CLI (gh){ghTool?.ready ? ' · Ready' : ''}
          </button>
          <button
            type="button"
            className={`provider-pill ${githubAuthMode === 'device' ? 'is-active' : ''}`}
            style={{ padding: '7px 10px', fontSize: 12 }}
            onClick={() => setGithubAuthMode('device')}
          >
            OAuth Device Flow
          </button>
          <button
            type="button"
            className={`provider-pill ${githubAuthMode === 'pat' ? 'is-active' : ''}`}
            style={{ padding: '7px 10px', fontSize: 12 }}
            onClick={() => setGithubAuthMode('pat')}
          >
            Personal Access Token
          </button>
        </div>

        {githubAuthMode === 'cli' ? (
          <div className="oauth-connect-card">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-primary)' }}>
                  Local GitHub CLI (gh)
                </strong>
                <span
                  className={`local-tool-badge ${
                    ghTool?.ready ? 'is-ready' : ghTool?.installed ? 'is-installed' : 'is-missing'
                  }`}
                >
                  {ghTool?.ready && <span className="local-tool-dot" />}
                  <span>
                    {ghTool?.ready
                      ? `@${ghTool.accountLabel || 'signed-in'}`
                      : ghTool?.installed
                        ? 'Installed · Sign in required'
                        : 'Not detected'}
                  </span>
                </span>
              </div>
              <span className="local-tool-sub">
                {ghTool?.hint ||
                  'Reuses your local gh CLI login with zero OAuth App setup or manual token copying.'}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {onRescanTools && (
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={onRescanTools}
                  title="Rescan local gh CLI"
                >
                  <RefreshCw size={13} />
                </button>
              )}
              <button
                id="btn-connect-github-cli"
                type="button"
                className="primary-btn"
                disabled={Boolean(busy.github)}
                onClick={() => void handleConnectGithubCli()}
              >
                <Terminal size={13} />
                <span>
                  {busy.github
                    ? 'Connecting…'
                    : connections.github.connected
                      ? 'Sync from gh CLI'
                      : 'Connect via gh CLI'}
                </span>
              </button>
            </div>
          </div>
        ) : githubAuthMode === 'device' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="field-group">
              <label className="field-label" htmlFor="conn-github-client-id">
                GitHub OAuth App Client ID
              </label>
              <input
                id="conn-github-client-id"
                type="text"
                className="studio-input"
                placeholder="Ov23li…"
                value={connections.github.clientId || ''}
                onChange={(e) => updateProvider('github', { clientId: e.target.value })}
              />
              <span className="field-help">
                Enable &ldquo;Device Flow&rdquo; in your GitHub OAuth App settings (no client secret
                needed).
              </span>
            </div>

            {!deviceChallenge ? (
              <div>
                <button
                  id="btn-connect-github-device"
                  type="button"
                  className="primary-btn"
                  disabled={Boolean(busy.github)}
                  onClick={() => void handleStartGithubDevice()}
                >
                  <GitBranch size={13} />
                  <span>
                    {busy.github
                      ? 'Requesting device code…'
                      : connections.github.connected
                        ? 'Reconnect GitHub via Device Flow'
                        : 'Connect GitHub via Device Flow'}
                  </span>
                </button>
              </div>
            ) : (
              <div
                style={{
                  border: '1px solid var(--accent)',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-elevated)',
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        textTransform: 'uppercase',
                        letterSpacing: '0.06em',
                        color: 'var(--ink-muted)',
                      }}
                    >
                      GitHub One-Time Device Code
                    </div>
                    <div
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: 22,
                        fontWeight: 600,
                        letterSpacing: '0.12em',
                        color: 'var(--ink-primary)',
                        marginTop: 2,
                      }}
                    >
                      {deviceChallenge.userCode}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => void handleCopyDeviceCode()}
                    >
                      {copiedCode ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copiedCode ? 'Copied' : 'Copy Code'}</span>
                    </button>
                    <a
                      href={deviceChallenge.verificationUri}
                      target="_blank"
                      rel="noreferrer"
                      className="secondary-btn"
                      style={{ textDecoration: 'none' }}
                    >
                      <ExternalLink size={13} />
                      <span>Open GitHub</span>
                    </a>
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                    fontSize: 11.5,
                    color: 'var(--ink-secondary)',
                    borderTop: '1px solid var(--border-hairline)',
                    paddingTop: 8,
                  }}
                >
                  <span>
                    {pollingGithub
                      ? 'Checking approval with GitHub…'
                      : `Auto-polling every ${Math.max(5, deviceChallenge.interval || 5)}s until approved.`}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="primary-btn"
                      style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                      disabled={pollingGithub}
                      onClick={() => void checkGithubApproval(false)}
                    >
                      <RefreshCw size={12} />
                      <span>Check Approval</span>
                    </button>
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                      onClick={() => setDeviceChallenge(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="modal-form-grid-2">
              <div className="field-group">
                <label className="field-label" htmlFor="conn-github-pat">
                  Personal Access Token
                </label>
                <input
                  id="conn-github-pat"
                  type="password"
                  className="studio-input"
                  placeholder="ghp_… or github_pat_…"
                  value={githubPat}
                  onChange={(e) => setGithubPat(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="conn-github-handle">
                  Account Label
                </label>
                <input
                  id="conn-github-handle"
                  type="text"
                  className="studio-input"
                  placeholder="your-username"
                  value={githubPatHandle}
                  onChange={(e) => setGithubPatHandle(e.target.value)}
                />
              </div>
            </div>
            <span className="field-help">
              Grant <code>repo</code> scope (or fine-grained Contents &amp; Pull Requests write
              access).
            </span>
            <div>
              <button
                id="btn-save-github-pat"
                type="button"
                className="primary-btn"
                disabled={Boolean(busy.github)}
                onClick={() => void handleSaveGithubPat()}
              >
                <KeyRound size={13} />
                <span>{busy.github ? 'Saving…' : 'Save Token to Keychain'}</span>
              </button>
            </div>
          </div>
        )}

        {renderFeedback('github')}
      </section>

      {/* 3. Ghost */}
      <section style={cardStyle} aria-label="Ghost Connection">
        <div style={cardHeaderStyle}>
          <div style={providerTitleRowStyle}>
            <div style={providerIconWrapStyle}>
              <BookOpen size={15} />
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-primary)' }}>
                Ghost
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                Push semantic HTML drafts or live posts via Ghost Admin API (HS256 JWT signed
                locally).
              </div>
            </div>
          </div>
          {renderStatusBadge(connections.ghost, 'ghost')}
        </div>

        <div className="modal-form-grid-2">
          <div className="field-group">
            <label className="field-label" htmlFor="conn-ghost-url">
              Ghost Site URL
            </label>
            <input
              id="conn-ghost-url"
              type="url"
              className="studio-input"
              placeholder="https://yourblog.ghost.io"
              value={connections.ghost.siteUrl || ''}
              onChange={(e) => updateProvider('ghost', { siteUrl: e.target.value })}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="conn-ghost-key">
              Admin API Key
            </label>
            <input
              id="conn-ghost-key"
              type="password"
              className="studio-input"
              placeholder={
                connections.ghost.connected
                  ? 'Saved in Keychain — enter to rotate'
                  : '64charid:64charsecret'
              }
              value={ghostAdminKey}
              onChange={(e) => setGhostAdminKey(e.target.value)}
            />
          </div>
        </div>
        <span className="field-help">
          Create a Custom Integration in Ghost Settings → Integrations and paste the Admin API Key.
        </span>

        <div>
          <button
            id="btn-connect-ghost"
            type="button"
            className="primary-btn"
            disabled={Boolean(busy.ghost)}
            onClick={() => void handleConnectGhost()}
          >
            <KeyRound size={13} />
            <span>
              {busy.ghost
                ? 'Saving…'
                : connections.ghost.connected
                  ? 'Update Ghost Connection'
                  : 'Save & Connect Ghost'}
            </span>
          </button>
        </div>

        {renderFeedback('ghost')}
      </section>

      {/* 4. WordPress */}
      <section style={cardStyle} aria-label="WordPress Connection">
        <div style={cardHeaderStyle}>
          <div style={providerTitleRowStyle}>
            <div style={providerIconWrapStyle}>
              <Globe size={15} />
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-primary)' }}>
                WordPress
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                Publish drafts or updates to any self-hosted WordPress REST API site.
              </div>
            </div>
          </div>
          {renderStatusBadge(connections.wordpress, 'wordpress')}
        </div>

        <div className="modal-form-grid-2">
          <div className="field-group">
            <label className="field-label" htmlFor="conn-wp-url">
              Site URL
            </label>
            <input
              id="conn-wp-url"
              type="url"
              className="studio-input"
              placeholder="https://yoursite.com"
              value={connections.wordpress.siteUrl || ''}
              onChange={(e) => updateProvider('wordpress', { siteUrl: e.target.value })}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="conn-wp-user">
              Username
            </label>
            <input
              id="conn-wp-user"
              type="text"
              className="studio-input"
              placeholder="editor"
              value={connections.wordpress.username || ''}
              onChange={(e) => updateProvider('wordpress', { username: e.target.value })}
            />
          </div>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="conn-wp-pass">
            Application Password
          </label>
          <input
            id="conn-wp-pass"
            type="password"
            className="studio-input"
            placeholder={
              connections.wordpress.connected
                ? 'Saved in Keychain — enter to rotate'
                : 'xxxx xxxx xxxx xxxx xxxx xxxx'
            }
            value={wpAppPassword}
            onChange={(e) => setWpAppPassword(e.target.value)}
          />
          <span className="field-help">
            Generate one in WordPress under Users → Profile → Application Passwords.
          </span>
        </div>

        <div>
          <button
            id="btn-connect-wordpress"
            type="button"
            className="primary-btn"
            disabled={Boolean(busy.wordpress)}
            onClick={() => void handleConnectWordPress()}
          >
            <KeyRound size={13} />
            <span>
              {busy.wordpress
                ? 'Saving…'
                : connections.wordpress.connected
                  ? 'Update WordPress Connection'
                  : 'Save & Connect WordPress'}
            </span>
          </button>
        </div>

        {renderFeedback('wordpress')}
      </section>
    </div>
  );
}

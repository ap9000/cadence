import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Laptop,
  Power,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
} from 'lucide-react';
import QRCode from 'qrcode';
import type { RemoteServerConfig, RemoteServerStatus } from '../types';
import {
  getRemoteServerStatus,
  regeneratePairing,
  revokeAllRemoteDevices,
  revokeRemoteDevice,
  startRemoteServer,
  stopRemoteServer,
} from '../services/remoteClient';
import { isTauriRuntime } from '../services/storage';

type ExtendedRemoteServerStatus = RemoteServerStatus & {
  tailscaleActive?: boolean;
};

type CompanionQrMode = 'studio' | 'teleprompter' | 'capture';

export interface RemoteAccessTabProps {
  rootPath: string;
  config: RemoteServerConfig;
  onUpdateConfig: (next: RemoteServerConfig) => void;
}

const QR_MODES: Array<{ id: CompanionQrMode; label: string; hint: string }> = [
  { id: 'studio', label: 'Studio', hint: 'Scan to open full mobile Cadence Studio' },
  {
    id: 'teleprompter',
    label: 'Phone Teleprompter',
    hint: 'Scan to launch synced Phone Teleprompter',
  },
  { id: 'capture', label: 'Quick Capture', hint: 'Scan to open Quick Capture Inbox' },
];

function formatCountdown(expiresAt: string | null | undefined, nowMs: number): {
  expired: boolean;
  label: string;
} | null {
  if (!expiresAt) return null;
  const targetMs = Date.parse(expiresAt);
  if (Number.isNaN(targetMs)) return null;
  const remainingSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (remainingSec <= 0) {
    return { expired: true, label: 'Code expired' };
  }
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return {
    expired: false,
    label: `Expires in ${mins}:${secs.toString().padStart(2, '0')}`,
  };
}

export function RemoteAccessTab({
  rootPath,
  config,
  onUpdateConfig,
}: RemoteAccessTabProps) {
  const [status, setStatus] = useState<ExtendedRemoteServerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qrResult, setQrResult] = useState<{ url: string; dataUrl: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [qrMode, setQrMode] = useState<CompanionQrMode>('studio');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isDesktop = isTauriRuntime();

  // Initial fetch on mount
  useEffect(() => {
    let cancelled = false;
    getRemoteServerStatus()
      .then((next) => {
        if (!cancelled) setStatus(next as ExtendedRemoteServerStatus);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Unable to read server status');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll live status every 3s while mounted & running on desktop
  useEffect(() => {
    if (!isDesktop || !status?.running) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      getRemoteServerStatus()
        .then((next) => {
          if (!cancelled) {
            setStatus(next as ExtendedRemoteServerStatus);
          }
        })
        .catch(() => {
          // Ignore transient poll errors
        });
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isDesktop, status?.running]);

  // 1-second countdown ticker while pairing code has an expiry timestamp
  useEffect(() => {
    if (!status?.running || !status.pairingExpiresAt) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status?.running, status?.pairingExpiresAt]);

  const tailscaleActive = status?.tailscaleActive === true;

  const primaryRemoteUrl = useMemo(() => {
    if (!status) return '';
    if (status.tailscaleUrl && status.tailscaleActive === true) {
      return status.tailscaleUrl;
    }
    return status.lanUrl || status.localUrl;
  }, [status]);

  const pairingUrl = useMemo(() => {
    if (!status?.running || !status.pairingToken || !primaryRemoteUrl) return '';
    const base = primaryRemoteUrl.replace(/\/+$/, '');
    const params = new URLSearchParams();
    if (qrMode === 'teleprompter') {
      params.set('mode', 'teleprompter');
    } else if (qrMode === 'capture') {
      params.set('mode', 'capture');
    }
    params.set('pair', status.pairingToken);
    return `${base}/?${params.toString()}`;
  }, [status, primaryRemoteUrl, qrMode]);

  useEffect(() => {
    if (!pairingUrl) return;
    let cancelled = false;
    QRCode.toDataURL(pairingUrl, {
      width: 168,
      margin: 1,
      color: { dark: '#1a1a18', light: '#ffffff' },
    })
      .then((dataUrl) => {
        if (!cancelled) setQrResult({ url: pairingUrl, dataUrl });
      })
      .catch(() => {
        if (!cancelled) setQrResult(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pairingUrl]);

  const qrDataUrl = pairingUrl && qrResult?.url === pairingUrl ? qrResult.dataUrl : null;

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleToggleServer = async () => {
    setBusy(true);
    setError(null);
    try {
      if (status?.running) {
        const next = await stopRemoteServer();
        setStatus(next as ExtendedRemoteServerStatus);
        onUpdateConfig({ ...config, enabled: false });
      } else {
        const next = await startRemoteServer(rootPath, config.bindMode, config.port);
        setStatus(next as ExtendedRemoteServerStatus);
        onUpdateConfig({ ...config, enabled: true });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to toggle remote server');
    } finally {
      setBusy(false);
    }
  };

  const handleNewCode = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await regeneratePairing();
      setStatus(next as ExtendedRemoteServerStatus);
      setNowMs(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to regenerate pairing code');
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (id: string) => {
    setBusy(true);
    try {
      const next = await revokeRemoteDevice(id);
      setStatus(next as ExtendedRemoteServerStatus);
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeAll = async () => {
    setBusy(true);
    try {
      const next = await revokeAllRemoteDevices();
      setStatus(next as ExtendedRemoteServerStatus);
    } finally {
      setBusy(false);
    }
  };

  const formattedCode = status?.pairingCode
    ? `${status.pairingCode.slice(0, 3)} ${status.pairingCode.slice(3)}`
    : '—';

  const expiryInfo = formatCountdown(status?.pairingExpiresAt, nowMs);
  const activeQrMeta = QR_MODES.find((m) => m.id === qrMode) || QR_MODES[0];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {!isDesktop && (
        <div className="ai-notice">
          <strong>Desktop Companion Server.</strong> In the installed Cadence desktop app, turning
          this on boots an embedded Rust web server so you can write from your phone or another
          laptop over LAN, Tailscale HTTPS, or Cloudflare Tunnel. Preview mode simulates the
          pairing flow below.
        </div>
      )}

      {/* Server Control Header */}
      <div
        className="voice-summary-card"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          padding: '12px 14px',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Wifi size={14} />
            <strong>Remote Companion Server</strong>
            <span className="diff-badge">
              {status?.running ? `Running · ${status.connectedClients} live` : 'Stopped'}
            </span>
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
            Serves Cadence as a mobile-ready PWA. API keys &amp; OAuth tokens stay sealed in this
            desktop’s OS Keychain.
          </span>
        </div>

        <button
          id="btn-toggle-remote-server"
          type="button"
          className={status?.running ? 'secondary-btn' : 'primary-btn'}
          disabled={busy}
          onClick={() => void handleToggleServer()}
        >
          <Power size={13} />
          <span>{status?.running ? 'Stop Server' : 'Start Server'}</span>
        </button>
      </div>

      {/* Bind Mode & Port */}
      <div className="modal-form-grid-2">
        <div className="field-group">
          <label className="field-label" htmlFor="select-remote-bind">
            Network Exposure
          </label>
          <select
            id="select-remote-bind"
            className="studio-select"
            value={config.bindMode}
            disabled={status?.running}
            onChange={(e) =>
              onUpdateConfig({ ...config, bindMode: e.target.value as 'loopback' | 'lan' })
            }
          >
            <option value="lan">Local Wi-Fi (LAN) + Tailscale / Tunnel</option>
            <option value="loopback">
              Loopback Only (127.0.0.1 — Tailscale Serve / Tunnel only)
            </option>
          </select>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="input-remote-port">
            Port
          </label>
          <input
            id="input-remote-port"
            type="number"
            min={1024}
            max={65535}
            className="studio-input"
            disabled={status?.running}
            value={config.port}
            onChange={(e) =>
              onUpdateConfig({
                ...config,
                port: Math.max(1024, parseInt(e.target.value, 10) || 4789),
              })
            }
          />
        </div>
      </div>

      {error && <div className="ai-error">{error}</div>}

      {/* Running State: QR Pairing + Companion Mode Selector + URLs + Tailscale Serve */}
      {status?.running && (
        <div
          className="remote-pair-grid"
          style={{
            padding: 14,
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border-strong)',
            background: 'var(--bg-elevated)',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`Scan to pair phone with Cadence (${activeQrMeta.label})`}
                style={{
                  width: 168,
                  height: 168,
                  borderRadius: 6,
                  border: '1px solid var(--border-hairline)',
                  background: '#ffffff',
                }}
              />
            ) : (
              <div
                style={{
                  width: 168,
                  height: 168,
                  borderRadius: 6,
                  border: '1px solid var(--border-hairline)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 11,
                  color: 'var(--ink-muted)',
                }}
              >
                Generating QR…
              </div>
            )}
            <span style={{ fontSize: 11, color: 'var(--ink-muted)', textAlign: 'center' }}>
              {activeQrMeta.hint}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 11, minWidth: 0 }}>
            {/* Companion Mode QR Selector */}
            <div className="field-group">
              <span className="field-label">Companion QR Launch Mode</span>
              <div className="provider-pills">
                {QR_MODES.map((m) => (
                  <button
                    key={m.id}
                    id={`btn-qr-mode-${m.id}`}
                    type="button"
                    className={`provider-pill ${qrMode === m.id ? 'is-active' : ''}`}
                    style={{ fontSize: 11.5, padding: '5px 9px' }}
                    onClick={() => setQrMode(m.id)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="panel-label-row">
              <span className="panel-label">One-Time Pairing Code</span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                {expiryInfo && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 11,
                      fontFamily: 'var(--font-mono)',
                      color: expiryInfo.expired ? 'var(--diff-del-ink)' : 'var(--ink-muted)',
                    }}
                  >
                    <Clock size={11} />
                    <span>{expiryInfo.label}</span>
                  </span>
                )}
                <button
                  id="btn-refresh-pairing"
                  type="button"
                  className="text-link-btn"
                  disabled={busy}
                  onClick={() => void handleNewCode()}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  <RefreshCw size={11} />
                  <span>New Code</span>
                </button>
              </div>
            </div>

            <div
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 22,
                fontWeight: 600,
                letterSpacing: '0.16em',
                color: expiryInfo?.expired ? 'var(--ink-muted)' : 'var(--ink-primary)',
                opacity: expiryInfo?.expired ? 0.55 : 1,
              }}
            >
              {formattedCode}
            </div>

            <div className="field-group">
              <span className="field-label">Reachable Addresses</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {status.tailscaleUrl && (
                  <div className="workspace-path-pill">
                    <span className="workspace-path-text">
                      Tailscale{tailscaleActive ? ' (QR Active)' : ' (Inactive)'}:{' '}
                      {status.tailscaleUrl}
                    </span>
                    <button
                      type="button"
                      className="mini-action"
                      onClick={() => copyText('ts-url', status.tailscaleUrl!)}
                      title="Copy Tailscale URL"
                    >
                      {copiedKey === 'ts-url' ? <Check size={11} /> : <Copy size={11} />}
                    </button>
                  </div>
                )}
                {status.lanUrl && (
                  <div className="workspace-path-pill">
                    <span className="workspace-path-text">
                      Wi-Fi LAN{!tailscaleActive ? ' (QR Active)' : ''}: {status.lanUrl}
                    </span>
                    <button
                      type="button"
                      className="mini-action"
                      onClick={() => copyText('lan-url', status.lanUrl!)}
                      title="Copy LAN URL"
                    >
                      {copiedKey === 'lan-url' ? <Check size={11} /> : <Copy size={11} />}
                    </button>
                  </div>
                )}
                <div className="workspace-path-pill">
                  <span className="workspace-path-text">Local: {status.localUrl}</span>
                  <button
                    type="button"
                    className="mini-action"
                    onClick={() => copyText('local-url', status.localUrl)}
                    title="Copy local URL"
                  >
                    {copiedKey === 'local-url' ? <Check size={11} /> : <Copy size={11} />}
                  </button>
                </div>
              </div>
            </div>

            <div className="field-group">
              <span className="field-label">Access From Anywhere (Tailscale HTTPS)</span>
              <div className="workspace-path-pill">
                <span className="workspace-path-text">{status.tailscaleCommand}</span>
                <button
                  type="button"
                  className="mini-action"
                  onClick={() => copyText('ts-cmd', status.tailscaleCommand)}
                  title="Copy Tailscale Serve command"
                >
                  {copiedKey === 'ts-cmd' ? <Check size={11} /> : <Copy size={11} />}
                </button>
              </div>
              <span className="field-help">
                {tailscaleActive
                  ? 'Tailscale Serve is active — QR codes automatically target your private HTTPS Tailscale URL.'
                  : 'Run once in terminal to expose Cadence over private WireGuard HTTPS for cellular phone access & iOS/Android “Add to Home Screen”.'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Paired Devices Security List */}
      <div className="panel-block">
        <div className="panel-label-row">
          <span
            className="panel-label"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            <ShieldCheck size={12} />
            Paired Devices ({status?.devices.length || 0})
          </span>
          {status && status.devices.length > 0 && (
            <button
              type="button"
              className="text-link-btn"
              disabled={busy}
              onClick={() => void handleRevokeAll()}
            >
              Revoke All
            </button>
          )}
        </div>

        {!status || status.devices.length === 0 ? (
          <div className="voice-summary-card">
            No remote devices paired yet. Start the server and scan the QR code or enter the
            6-digit code on your phone or secondary laptop.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {status.devices.map((dev) => {
              const isPhone = /iphone|android|mobile/i.test(dev.userAgent + dev.label);
              return (
                <div
                  key={dev.id}
                  className="voice-summary-card"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                    {isPhone ? <Smartphone size={14} /> : <Laptop size={14} />}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 500, color: 'var(--ink-primary)' }}>{dev.label}</div>
                      <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                        Last active {new Date(dev.lastSeenAt).toLocaleString()}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ height: 26, fontSize: 11.5, padding: '0 9px' }}
                    disabled={busy}
                    onClick={() => void handleRevoke(dev.id)}
                  >
                    <Trash2 size={11} />
                    <span>Revoke</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

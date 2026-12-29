import { useCallback, useEffect, useRef, useState } from 'react';
import { Lock, RefreshCw, Smartphone, WifiOff } from 'lucide-react';
import { checkRemoteSession, pairRemoteDevice } from '../services/remoteClient';

export interface RemotePairGateProps {
  onPaired: () => void;
}

function isNetworkFailure(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('econnrefused') ||
    msg.includes('offline')
  );
}

export function RemotePairGate({ onPaired }: RemotePairGateProps) {
  const [code, setCode] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [networkDropped, setNetworkDropped] = useState<boolean>(
    () => typeof navigator !== 'undefined' && navigator.onLine === false
  );

  // Guard against React StrictMode double-invoking the ?pair= auto-consume effect
  const consumedTokenRef = useRef<string | null>(null);
  const failedTokenRef = useRef<string | null>(null);
  const onPairedRef = useRef(onPaired);
  useEffect(() => {
    onPairedRef.current = onPaired;
  }, [onPaired]);

  // Monitor browser online/offline transitions
  useEffect(() => {
    const handleOffline = () => {
      setNetworkDropped(true);
    };
    const handleOnline = () => {
      setNetworkDropped(false);
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  // Auto-consume ?pair=<token> ONCE when arriving from a scanned QR code
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('pair');
    if (!token) return;
    if (consumedTokenRef.current === token) return;
    consumedTokenRef.current = token;

    // Immediately clean only `pair` from URL while preserving ?mode=teleprompter / ?mode=capture
    params.delete('pair');
    const remaining = params.toString();
    const cleanUrl = remaining
      ? `${window.location.pathname}?${remaining}`
      : window.location.pathname;
    window.history.replaceState({}, '', cleanUrl);

    setBusy(true);
    setError(null);
    pairRemoteDevice({ token })
      .then(() => {
        failedTokenRef.current = null;
        onPairedRef.current();
      })
      .catch((err) => {
        if (isNetworkFailure(err)) {
          failedTokenRef.current = token;
          setNetworkDropped(true);
          setError('Unable to reach your desktop Cadence server. Check Wi-Fi or Tailscale and retry.');
        } else {
          failedTokenRef.current = null;
          setError(err instanceof Error ? err.message : 'QR pairing link expired.');
        }
        setBusy(false);
      });
  }, []);

  const handleRetryReconnect = useCallback(async () => {
    setReconnecting(true);
    setError(null);
    try {
      const health = await fetch('/api/health', { cache: 'no-store' });
      if (!health.ok) {
        throw new Error('Desktop server returned an unavailable status.');
      }
      setNetworkDropped(false);

      // If this device already has a valid session cookie, enter immediately
      const session = await checkRemoteSession();
      if (session.authenticated) {
        onPairedRef.current();
        return;
      }

      // If a QR token failed strictly due to a network drop, retry pairing with it once
      if (failedTokenRef.current) {
        const retryToken = failedTokenRef.current;
        failedTokenRef.current = null;
        await pairRemoteDevice({ token: retryToken });
        onPairedRef.current();
        return;
      }
    } catch (err) {
      if (isNetworkFailure(err)) {
        setNetworkDropped(true);
        setError('Still unable to reach the Cadence desktop server. Confirm it is running and on the same network.');
      } else {
        setNetworkDropped(false);
        setError(err instanceof Error ? err.message : 'Reconnection failed — enter the 6-digit pairing code.');
      }
    } finally {
      setReconnecting(false);
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = code.replace(/\D/g, '');
    if (cleaned.length !== 6) {
      setError('Enter the 6-digit pairing code shown on your desktop Cadence app.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await pairRemoteDevice({
        code: cleaned,
        deviceLabel: deviceLabel.trim() || undefined,
      });
      setNetworkDropped(false);
      onPaired();
    } catch (err) {
      if (isNetworkFailure(err)) {
        setNetworkDropped(true);
        setError('Network connection dropped while pairing. Check your connection and retry.');
      } else {
        setError(err instanceof Error ? err.message : 'Pairing failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="studio-shell"
      style={{
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        className="modal-panel"
        style={{ maxWidth: 400, padding: '26px 24px', gap: 18 }}
        role="main"
        aria-label="Pair Device with Cadence"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="brand-dot" />
            <span style={{ fontSize: 13, fontWeight: 600 }}>Cadence Remote</span>
          </div>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600, letterSpacing: '-0.02em' }}>
            Pair this device
          </h1>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
            Enter the 6-digit pairing code from <strong>Settings → Remote Access</strong> on your
            desktop, or scan its QR code.
          </p>
        </div>

        {networkDropped && (
          <div
            className="ai-error"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              padding: '12px 14px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
              <WifiOff size={14} style={{ flexShrink: 0 }} />
              <span>Connection to desktop lost</span>
            </div>
            <span style={{ fontSize: 12, lineHeight: 1.45 }}>
              Make sure Cadence is open on your desktop and your phone is on the same Wi-Fi or
              Tailscale network.
            </span>
            <div>
              <button
                id="btn-retry-pair-reconnect"
                type="button"
                className="secondary-btn"
                disabled={reconnecting || busy}
                onClick={() => void handleRetryReconnect()}
              >
                <RefreshCw size={13} />
                <span>{reconnecting ? 'Reconnecting…' : 'Retry / Reconnect'}</span>
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="field-group">
            <label className="field-label" htmlFor="input-pair-code">
              6-Digit Pairing Code
            </label>
            <input
              id="input-pair-code"
              className="studio-input"
              inputMode="numeric"
              autoFocus
              maxLength={7}
              placeholder="482 910"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 20,
                letterSpacing: '0.18em',
                textAlign: 'center',
                padding: '10px 12px',
              }}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="input-device-label">
              Device Name (optional)
            </label>
            <input
              id="input-device-label"
              className="studio-input"
              placeholder="e.g. Alex’s iPhone"
              value={deviceLabel}
              onChange={(e) => setDeviceLabel(e.target.value)}
            />
          </div>

          {error && !networkDropped && <div className="ai-error">{error}</div>}
          {error && networkDropped && (
            <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>{error}</div>
          )}

          <button
            id="btn-submit-pair"
            type="submit"
            className="primary-btn"
            disabled={busy || reconnecting}
            style={{ height: 36, marginTop: 4 }}
          >
            <Smartphone size={14} />
            <span>{busy ? 'Pairing…' : 'Connect to Desktop Workspace'}</span>
          </button>
        </form>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11,
            color: 'var(--ink-muted)',
          }}
        >
          <Lock size={11} />
          <span>Signed HttpOnly session · API &amp; OAuth keys stay on desktop</span>
        </div>
      </div>
    </div>
  );
}

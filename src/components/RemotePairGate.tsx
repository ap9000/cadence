import { useEffect, useState } from 'react';
import { Lock, Smartphone } from 'lucide-react';
import { pairRemoteDevice } from '../services/remoteClient';

interface RemotePairGateProps {
  onPaired: () => void;
}

export function RemotePairGate({ onPaired }: RemotePairGateProps) {
  const [code, setCode] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Auto-consume ?pair=<token> when arriving from a scanned QR code
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('pair');
    if (!token) return;

    // Immediately clean token from address bar history
    window.history.replaceState({}, '', window.location.pathname);

    setBusy(true);
    pairRemoteDevice({ token })
      .then(() => onPaired())
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'QR pairing link expired.');
        setBusy(false);
      });
  }, [onPaired]);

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
      onPaired();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pairing failed.');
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

          {error && <div className="ai-error">{error}</div>}

          <button
            id="btn-submit-pair"
            type="submit"
            className="primary-btn"
            disabled={busy}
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

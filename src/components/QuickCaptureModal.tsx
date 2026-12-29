import { useEffect, useRef, useState } from 'react';
import { Check, Hash, Inbox, Send, X } from 'lucide-react';

export interface QuickCaptureModalProps {
  open: boolean;
  onClose: () => void;
  onCapture: (text: string, tag?: string) => Promise<void>;
}

const QUICK_TAGS = ['#idea', '#dialogue', '#hook', '#b-roll', '#research'] as const;

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return true;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function QuickCaptureModal({ open, onClose, onCapture }: QuickCaptureModalProps) {
  if (!open) return null;
  return <QuickCaptureModalInner onClose={onClose} onCapture={onCapture} />;
}

function QuickCaptureModalInner({
  onClose,
  onCapture,
}: Omit<QuickCaptureModalProps, 'open'>) {
  const [text, setText] = useState('');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const autoCloseTimerRef = useRef<number | null>(null);

  const isMac = isMacPlatform();

  useEffect(() => {
    const id = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 20);
    return () => {
      window.clearTimeout(id);
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
      }
    };
  }, []);

  const handleSubmit = async () => {
    const trimmed = text.trim();
    if (!trimmed || saving) return;

    setSaving(true);
    setErrorMsg(null);
    try {
      await onCapture(trimmed, selectedTag || undefined);
      setText('');
      setSelectedTag('');
      setSavedToast('Captured to Notes/Inbox.md');
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
      }
      autoCloseTimerRef.current = window.setTimeout(() => {
        autoCloseTimerRef.current = null;
        setSavedToast(null);
        onClose();
      }, 850);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save capture.');
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && !saving) {
      e.preventDefault();
      onClose();
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const wordCount = text.trim() ? text.trim().split(/\s+/).filter(Boolean).length : 0;

  return (
    <div
      className="modal-backdrop capture-backdrop"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        className="capture-panel"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        role="dialog"
        aria-modal="true"
        aria-label="Quick Capture to Inbox"
      >
        <div className="capture-header">
          <div className="capture-title-row">
            <Inbox size={14} className="capture-icon" />
            <h2 className="capture-title">Quick Capture</h2>
            <span className="capture-dest">Notes/Inbox.md</span>
          </div>
          <button
            type="button"
            className="icon-btn icon-only"
            onClick={onClose}
            disabled={saving}
            title="Close (Esc)"
            aria-label="Close Quick Capture"
          >
            <X size={14} />
          </button>
        </div>

        <div className="capture-body">
          <textarea
            ref={textareaRef}
            id="input-quick-capture"
            className="capture-textarea"
            rows={5}
            placeholder="Capture a line, scene fragment, hook, or B-roll idea…"
            value={text}
            disabled={saving}
            onChange={(e) => {
              setText(e.target.value);
              if (savedToast) {
                setSavedToast(null);
                if (autoCloseTimerRef.current !== null) {
                  window.clearTimeout(autoCloseTimerRef.current);
                  autoCloseTimerRef.current = null;
                }
              }
              if (errorMsg) setErrorMsg(null);
            }}
          />

          <div className="capture-tags" role="group" aria-label="Optional quick tag">
            <span className="capture-tags-label">
              <Hash size={11} />
              Tag
            </span>
            {QUICK_TAGS.map((tag) => {
              const active = selectedTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  className={`capture-tag-pill ${active ? 'is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => setSelectedTag((prev) => (prev === tag ? '' : tag))}
                >
                  {tag}
                </button>
              );
            })}
          </div>

          {errorMsg && (
            <div className="capture-error" role="alert">
              {errorMsg}
            </div>
          )}

          {savedToast && (
            <div className="capture-toast" role="status" aria-live="polite">
              <Check size={13} />
              <span>{savedToast}</span>
            </div>
          )}
        </div>

        <div className="capture-footer">
          <span className="capture-meta">
            {wordCount > 0 ? `${wordCount} ${wordCount === 1 ? 'word' : 'words'}` : 'Timestamped on save'}
            {' · '}
            {isMac ? '⌘↵' : 'Ctrl+Enter'} to save · Esc
          </span>
          <div className="capture-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="button"
              className="icon-btn is-active capture-submit-btn"
              onClick={() => void handleSubmit()}
              disabled={saving || !text.trim()}
            >
              <Send size={12} />
              <span>{saving ? 'Saving…' : 'Save to Inbox'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

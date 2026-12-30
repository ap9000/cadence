import { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  CheckSquare,
  FilePlus2,
  FileText,
  Hash,
  Inbox,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type { NoteTemplate } from '../services/pkmEngine';

export type QuickCaptureDestination = 'inbox' | 'daily' | 'active' | 'new';

export interface QuickCapturePayload {
  text: string;
  destination: QuickCaptureDestination;
  tag?: string;
  asTask?: boolean;
  newTitle?: string;
  templateId?: string;
}

export interface QuickCaptureModalProps {
  open: boolean;
  onClose: () => void;
  onCapture: (payload: QuickCapturePayload) => Promise<string | void>;
  activeDocTitle?: string;
  templates?: NoteTemplate[];
}

const QUICK_TAGS = ['#idea', '#dialogue', '#hook', '#b-roll', '#research'] as const;

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return true;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function QuickCaptureModal({
  open,
  onClose,
  onCapture,
  activeDocTitle,
  templates,
}: QuickCaptureModalProps) {
  if (!open) return null;
  return (
    <QuickCaptureModalInner
      onClose={onClose}
      onCapture={onCapture}
      activeDocTitle={activeDocTitle}
      templates={templates}
    />
  );
}

function QuickCaptureModalInner({
  onClose,
  onCapture,
  activeDocTitle,
  templates = [],
}: Omit<QuickCaptureModalProps, 'open'>) {
  const [text, setText] = useState('');
  const [destination, setDestination] = useState<QuickCaptureDestination>('inbox');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [asTask, setAsTask] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [templateId, setTemplateId] = useState('');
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

  const destLabel =
    destination === 'inbox'
      ? 'Notes/Inbox.md'
      : destination === 'daily'
        ? "Today's Daily Note"
        : destination === 'active'
          ? activeDocTitle || 'Active Document'
          : newTitle.trim()
            ? `${newTitle.trim()}.md`
            : 'New Note';

  const canSubmit =
    !saving && (Boolean(text.trim()) || (destination === 'new' && Boolean(templateId || newTitle.trim())));

  const handleSubmit = async () => {
    if (!canSubmit) return;

    setSaving(true);
    setErrorMsg(null);
    try {
      const resultLabel = await onCapture({
        text: text.trim(),
        destination,
        tag: selectedTag || undefined,
        asTask: destination === 'new' ? false : asTask,
        newTitle: destination === 'new' ? newTitle.trim() || undefined : undefined,
        templateId: destination === 'new' && templateId ? templateId : undefined,
      });
      setText('');
      setSelectedTag('');
      setNewTitle('');
      setSavedToast(resultLabel || `Saved to ${destLabel}`);
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
      }
      autoCloseTimerRef.current = window.setTimeout(() => {
        autoCloseTimerRef.current = null;
        setSavedToast(null);
        onClose();
      }, 650);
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
        aria-label="Quick Capture"
      >
        <div className="capture-header">
          <div className="capture-title-row">
            <Inbox size={14} className="capture-icon" />
            <h2 className="capture-title">Quick Capture</h2>
            <span className="capture-dest">{destLabel}</span>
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
          {/* Destination selector pills */}
          <div className="capture-dest-row" role="tablist" aria-label="Capture destination">
            <button
              type="button"
              role="tab"
              aria-selected={destination === 'inbox'}
              className={`capture-dest-pill ${destination === 'inbox' ? 'is-active' : ''}`}
              onClick={() => setDestination('inbox')}
            >
              <Inbox size={11} />
              <span>Inbox</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={destination === 'daily'}
              className={`capture-dest-pill ${destination === 'daily' ? 'is-active' : ''}`}
              onClick={() => setDestination('daily')}
            >
              <Calendar size={11} />
              <span>Today</span>
            </button>
            {activeDocTitle && (
              <button
                type="button"
                role="tab"
                aria-selected={destination === 'active'}
                className={`capture-dest-pill ${destination === 'active' ? 'is-active' : ''}`}
                onClick={() => setDestination('active')}
              >
                <FileText size={11} />
                <span>Active Doc</span>
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={destination === 'new'}
              className={`capture-dest-pill ${destination === 'new' ? 'is-active' : ''}`}
              onClick={() => setDestination('new')}
            >
              <FilePlus2 size={11} />
              <span>New Note</span>
            </button>
          </div>

          {destination === 'new' && (
            <div className="capture-new-meta">
              <input
                type="text"
                className="studio-input capture-title-input"
                placeholder="Note title (optional)…"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                disabled={saving}
              />
              {templates.length > 0 && (
                <label className="capture-template-select-wrap">
                  <Sparkles size={11} />
                  <select
                    className="capture-template-select"
                    value={templateId}
                    onChange={(e) => setTemplateId(e.target.value)}
                    disabled={saving}
                    aria-label="Optional template"
                  >
                    <option value="">Blank note</option>
                    {templates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                        {tpl.source === 'workspace' ? ' (Templates/)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          <textarea
            ref={textareaRef}
            id="input-quick-capture"
            className="capture-textarea"
            rows={5}
            placeholder={
              asTask && destination !== 'new'
                ? 'Capture a task (each line becomes a - [ ] checkbox)…'
                : 'Capture a thought, quote, scene fragment, or link…'
            }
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

          <div className="capture-tags" role="group" aria-label="Capture options and tags">
            {destination !== 'new' && (
              <button
                type="button"
                className={`capture-tag-pill capture-task-toggle ${asTask ? 'is-active' : ''}`}
                aria-pressed={asTask}
                onClick={() => setAsTask((v) => !v)}
                title="Save as actionable Markdown checkbox (- [ ])"
              >
                <CheckSquare size={11} />
                <span>Task</span>
              </button>
            )}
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
            {wordCount > 0 ? `${wordCount} ${wordCount === 1 ? 'word' : 'words'}` : 'Ready'}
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
              disabled={!canSubmit}
            >
              <Send size={12} />
              <span>
                {saving
                  ? 'Saving…'
                  : destination === 'new'
                    ? 'Create Note'
                    : destination === 'daily'
                      ? 'Add to Today'
                      : destination === 'active'
                        ? 'Append to Doc'
                        : 'Save to Inbox'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

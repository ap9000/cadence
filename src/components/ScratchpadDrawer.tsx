import { useEffect, useRef } from 'react';
import { CornerDownLeft, FilePlus2, NotebookPen, Trash2, X } from 'lucide-react';

export interface ScratchpadDrawerProps {
  open: boolean;
  value: string;
  onChange: (next: string) => void;
  onClose: () => void;
  onInsertIntoActiveDoc?: (text: string) => void;
  onPromoteToNote?: (text: string) => void;
}

export function ScratchpadDrawer({
  open,
  value,
  onChange,
  onClose,
  onInsertIntoActiveDoc,
  onPromoteToNote,
}: ScratchpadDrawerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => textareaRef.current?.focus(), 20);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  const words = value.trim() ? value.trim().split(/\s+/).filter(Boolean).length : 0;

  return (
    <aside
      className="scratchpad-drawer"
      aria-label="Persistent Scratchpad"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="scratchpad-header">
        <div className="scratchpad-title">
          <NotebookPen size={13} strokeWidth={1.6} />
          <span>Scratchpad</span>
          <span className="scratchpad-meta">Stays pinned across docs</span>
        </div>
        <div className="scratchpad-header-actions">
          {value.trim() && (
            <button
              type="button"
              className="mini-action"
              onClick={() => onChange('')}
              title="Clear scratchpad"
              aria-label="Clear scratchpad"
            >
              <Trash2 size={11} />
            </button>
          )}
          <button
            type="button"
            className="mini-action"
            onClick={onClose}
            title="Hide Scratchpad (Esc)"
            aria-label="Hide Scratchpad"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      <textarea
        ref={textareaRef}
        className="scratchpad-textarea"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Park half-formed lines, research snippets, or quotes while you switch between documents…"
      />

      <div className="scratchpad-footer">
        <span className="scratchpad-words">
          {words} {words === 1 ? 'word' : 'words'}
        </span>
        <div className="scratchpad-footer-actions">
          {onInsertIntoActiveDoc && (
            <button
              type="button"
              className="scratchpad-action-btn"
              disabled={!value.trim()}
              onClick={() => onInsertIntoActiveDoc(value.trim())}
              title="Append scratchpad text into current document"
            >
              <CornerDownLeft size={11} />
              <span>Insert</span>
            </button>
          )}
          {onPromoteToNote && (
            <button
              type="button"
              className="scratchpad-action-btn is-primary"
              disabled={!value.trim()}
              onClick={() => onPromoteToNote(value.trim())}
              title="Turn scratchpad into a new note"
            >
              <FilePlus2 size={11} />
              <span>Promote to Note</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}

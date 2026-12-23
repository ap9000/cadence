import { useMemo, useState } from 'react';
import type { WorkspaceDocument } from '../types';

interface QuickSwitcherProps {
  documents: WorkspaceDocument[];
  activePath: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}

export function QuickSwitcher({
  documents,
  activePath,
  onSelect,
  onClose,
}: QuickSwitcherProps) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter(
      (d) =>
        d.path.toLowerCase().includes(q) ||
        d.content.toLowerCase().includes(q)
    );
  }, [documents, query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIndex((i) => Math.min(matches.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && matches[index]) {
      onSelect(matches[index].path);
      onClose();
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="switcher-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Quick Document Switcher"
      >
        <input
          id="input-quick-switcher"
          autoFocus
          className="switcher-input"
          placeholder="Search documents by title, folder, or text…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={handleKeyDown}
        />
        <div className="switcher-list">
          {matches.length === 0 ? (
            <div style={{ padding: '14px 12px', fontSize: 12.5, color: 'var(--ink-muted)' }}>
              No matching documents in workspace.
            </div>
          ) : (
            matches.map((doc, i) => (
              <button
                key={doc.path}
                className={`switcher-item ${i === index ? 'is-active' : ''}`}
                onClick={() => {
                  onSelect(doc.path);
                  onClose();
                }}
              >
                <span>
                  {doc.name.replace(/\.(av\.md|fountain|md|txt)$/i, '')}
                  {doc.path === activePath && (
                    <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--accent)' }}>
                      Open
                    </span>
                  )}
                </span>
                <span className="outline-detail">{doc.folder || 'Root'}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

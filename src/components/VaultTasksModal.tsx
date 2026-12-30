import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Check, CheckSquare, Search, Square, X } from 'lucide-react';
import type { WorkspaceDocument } from '../types';
import { scanVaultTasks, type VaultTaskItem } from '../services/pkmEngine';

export interface VaultTasksModalProps {
  open: boolean;
  onClose: () => void;
  rootPath: string;
  documents: WorkspaceDocument[];
  onToggleTask: (docPath: string, lineNumber: number) => void;
  onJumpToTask: (docPath: string, lineNumber: number) => void;
}

type TaskFilter = 'open' | 'done' | 'all';

export function VaultTasksModal({
  open,
  onClose,
  rootPath,
  documents,
  onToggleTask,
  onJumpToTask,
}: VaultTasksModalProps) {
  const [scanState, setScanState] = useState<{ key: string; items: VaultTaskItem[] }>({
    key: '',
    items: [],
  });
  const [filter, setFilter] = useState<TaskFilter>('open');
  const [query, setQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);

  const scanKey = open ? `${rootPath}:${documents.length}:${documents.map((d) => d.updatedAt).join(',')}` : '';
  const tasks = scanState.items;
  const loading = open && scanState.key !== scanKey && tasks.length === 0;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void scanVaultTasks(rootPath, documents).then((items) => {
      if (!cancelled) {
        setScanState({ key: scanKey, items });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, rootPath, documents, scanKey]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of tasks) {
      if (filter === 'open' && t.checked) continue;
      if (filter === 'done' && !t.checked) continue;
      for (const tag of t.tags) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
  }, [tasks, filter]);

  const openCount = useMemo(() => tasks.filter((t) => !t.checked).length, [tasks]);
  const doneCount = useMemo(() => tasks.filter((t) => t.checked).length, [tasks]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = tasks.filter((t) => {
      if (filter === 'open' && t.checked) return false;
      if (filter === 'done' && !t.checked) return false;
      if (selectedTag && !t.tags.includes(selectedTag)) return false;
      if (q && !t.text.toLowerCase().includes(q) && !t.docTitle.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    const map = new Map<string, { docPath: string; docTitle: string; items: VaultTaskItem[] }>();
    for (const item of filtered) {
      const existing = map.get(item.docPath);
      if (existing) {
        existing.items.push(item);
      } else {
        map.set(item.docPath, {
          docPath: item.docPath,
          docTitle: item.docTitle,
          items: [item],
        });
      }
    }
    return Array.from(map.values());
  }, [tasks, filter, query, selectedTag]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="vault-tasks-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Vault Tasks Rollup"
      >
        <div className="vault-tasks-header">
          <div className="vault-tasks-title-row">
            <CheckSquare size={15} strokeWidth={1.6} />
            <h2>Tasks Across Notes</h2>
            <span className="vault-tasks-count">{openCount} open</span>
          </div>
          <button
            type="button"
            className="icon-btn icon-only"
            onClick={onClose}
            aria-label="Close Tasks"
          >
            <X size={14} />
          </button>
        </div>

        <div className="vault-tasks-controls">
          <div className="segmented-row" role="tablist" aria-label="Task status filter">
            <button
              type="button"
              className={`segmented-btn ${filter === 'open' ? 'is-selected' : ''}`}
              onClick={() => setFilter('open')}
            >
              Open ({openCount})
            </button>
            <button
              type="button"
              className={`segmented-btn ${filter === 'done' ? 'is-selected' : ''}`}
              onClick={() => setFilter('done')}
            >
              Done ({doneCount})
            </button>
            <button
              type="button"
              className={`segmented-btn ${filter === 'all' ? 'is-selected' : ''}`}
              onClick={() => setFilter('all')}
            >
              All ({tasks.length})
            </button>
          </div>

          <div className="vault-tasks-search">
            <Search size={12} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter tasks or note title…"
              aria-label="Filter tasks"
            />
          </div>
        </div>

        {allTags.length > 0 && (
          <div className="vault-tasks-tags">
            {allTags.map(([tag, count]) => (
              <button
                key={tag}
                type="button"
                className={`capture-tag-pill ${selectedTag === tag ? 'is-active' : ''}`}
                onClick={() => setSelectedTag((prev) => (prev === tag ? null : tag))}
              >
                {tag} ({count})
              </button>
            ))}
          </div>
        )}

        <div className="vault-tasks-list">
          {loading && tasks.length === 0 ? (
            <div className="vault-tasks-empty">Scanning notes…</div>
          ) : grouped.length === 0 ? (
            <div className="vault-tasks-empty">
              {filter === 'open'
                ? 'All caught up — no open checkboxes found.'
                : 'No matching tasks found. Use - [ ] in any note to add tasks.'}
            </div>
          ) : (
            grouped.map((group) => (
              <div key={group.docPath} className="vault-tasks-group">
                <div className="vault-tasks-group-header">
                  <span>{group.docTitle}</span>
                  <span className="vault-tasks-group-path">{group.docPath}</span>
                </div>
                {group.items.map((item) => (
                  <div
                    key={`${item.docPath}:${item.lineNumber}`}
                    className={`vault-task-row ${item.checked ? 'is-checked' : ''}`}
                  >
                    <button
                      type="button"
                      className="vault-task-check-btn"
                      onClick={() => onToggleTask(item.docPath, item.lineNumber)}
                      aria-label={item.checked ? 'Mark incomplete' : 'Mark complete'}
                    >
                      {item.checked ? (
                        <Check size={13} strokeWidth={2.2} />
                      ) : (
                        <Square size={13} strokeWidth={1.6} />
                      )}
                    </button>
                    <span className="vault-task-text">{item.text}</span>
                    <button
                      type="button"
                      className="mini-action vault-task-jump"
                      onClick={() => {
                        onJumpToTask(item.docPath, item.lineNumber);
                        onClose();
                      }}
                      title={`Jump to line ${item.lineNumber} in ${item.docPath}`}
                      aria-label={`Jump to ${item.docTitle} line ${item.lineNumber}`}
                    >
                      <ArrowUpRight size={12} />
                    </button>
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, Tag, X } from 'lucide-react';
import {
  parseFrontmatter,
  updateFrontmatterEntries,
  type FrontmatterEntry,
} from '../services/pkmEngine';

export interface FrontmatterBarProps {
  content: string;
  onChangeContent: (nextContent: string) => void;
  onSelectTag?: (tag: string) => void;
}

export function FrontmatterBar({
  content,
  onChangeContent,
  onSelectTag,
}: FrontmatterBarProps) {
  const parsed = useMemo(() => parseFrontmatter(content), [content]);
  const [expanded, setExpanded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newVal, setNewVal] = useState('');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  if (!parsed || parsed.entries.length === 0) return null;

  const commitEntries = (next: FrontmatterEntry[]) => {
    onChangeContent(updateFrontmatterEntries(content, next));
  };

  const handleRemoveKey = (key: string) => {
    commitEntries(parsed.entries.filter((e) => e.key !== key));
  };

  const handleStartEdit = (entry: FrontmatterEntry) => {
    setEditingKey(entry.key);
    setEditDraft(Array.isArray(entry.value) ? entry.value.join(', ') : entry.value);
  };

  const handleCommitEdit = (key: string) => {
    const clean = editDraft.trim();
    const next = parsed.entries.map((entry) => {
      if (entry.key !== key) return entry;
      const isListKey =
        Array.isArray(entry.value) ||
        key.toLowerCase() === 'tags' ||
        key.toLowerCase() === 'aliases';
      if (isListKey) {
        return {
          key,
          value: clean
            .split(',')
            .map((v) => v.trim().replace(/^#/, ''))
            .filter(Boolean),
        };
      }
      return { key, value: clean };
    });
    setEditingKey(null);
    commitEntries(next);
  };

  const handleAddProperty = (e: React.FormEvent) => {
    e.preventDefault();
    const k = newKey.trim().replace(/[^A-Za-z0-9_-]/g, '');
    const v = newVal.trim();
    if (!k) return;
    const isList = k.toLowerCase() === 'tags' || k.toLowerCase() === 'aliases' || v.includes(',');
    const val: string | string[] = isList
      ? v
          .split(',')
          .map((item) => item.trim().replace(/^#/, ''))
          .filter(Boolean)
      : v;
    const existingIdx = parsed.entries.findIndex((entry) => entry.key === k);
    const next =
      existingIdx >= 0
        ? parsed.entries.map((entry, idx) => (idx === existingIdx ? { key: k, value: val } : entry))
        : [...parsed.entries, { key: k, value: val }];
    commitEntries(next);
    setNewKey('');
    setNewVal('');
    setAdding(false);
  };

  return (
    <div className="frontmatter-bar" aria-label="Document Properties">
      <div className="frontmatter-bar-row">
        <button
          type="button"
          className="frontmatter-toggle-btn"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          title="Toggle YAML frontmatter properties"
        >
          {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span>Properties</span>
          <span className="frontmatter-count">{parsed.entries.length}</span>
        </button>

        {!expanded && (
          <div className="frontmatter-summary-pills">
            {parsed.entries.slice(0, 4).map((entry) => {
              if (Array.isArray(entry.value)) {
                return entry.value.slice(0, 4).map((tag) => (
                  <button
                    key={`${entry.key}-${tag}`}
                    type="button"
                    className="frontmatter-chip is-tag"
                    onClick={() => {
                      if (entry.key.toLowerCase() === 'tags' && onSelectTag) {
                        onSelectTag(`#${tag.replace(/^#/, '')}`);
                      } else {
                        setExpanded(true);
                      }
                    }}
                    title={`${entry.key}: ${tag}`}
                  >
                    {entry.key.toLowerCase() === 'tags' && <Tag size={9} />}
                    <span>
                      {entry.key.toLowerCase() === 'tags' ? `#${tag.replace(/^#/, '')}` : tag}
                    </span>
                  </button>
                ));
              }
              return (
                <button
                  key={entry.key}
                  type="button"
                  className="frontmatter-chip"
                  onClick={() => setExpanded(true)}
                  title={`${entry.key}: ${entry.value}`}
                >
                  <span className="frontmatter-chip-key">{entry.key}</span>
                  <span className="frontmatter-chip-val">{entry.value || '—'}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {expanded && (
        <div className="frontmatter-expanded-list">
          {parsed.entries.map((entry) => {
            const isEditing = editingKey === entry.key;
            return (
              <div key={entry.key} className="frontmatter-prop-row">
                <span className="frontmatter-prop-key">{entry.key}</span>
                {isEditing ? (
                  <form
                    className="frontmatter-inline-edit"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleCommitEdit(entry.key);
                    }}
                  >
                    <input
                      autoFocus
                      className="frontmatter-input"
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      onBlur={() => handleCommitEdit(entry.key)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setEditingKey(null);
                      }}
                    />
                  </form>
                ) : (
                  <button
                    type="button"
                    className="frontmatter-prop-val"
                    onClick={() => handleStartEdit(entry)}
                    title="Click to edit"
                  >
                    {Array.isArray(entry.value)
                      ? entry.value.length > 0
                        ? entry.value.join(', ')
                        : 'empty'
                      : entry.value || 'empty'}
                  </button>
                )}
                <button
                  type="button"
                  className="mini-action frontmatter-remove-btn"
                  onClick={() => handleRemoveKey(entry.key)}
                  title={`Remove ${entry.key}`}
                  aria-label={`Remove property ${entry.key}`}
                >
                  <X size={10} />
                </button>
              </div>
            );
          })}

          {adding ? (
            <form className="frontmatter-add-form" onSubmit={handleAddProperty}>
              <input
                autoFocus
                className="frontmatter-input"
                placeholder="key (e.g. status)"
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                style={{ width: 115 }}
              />
              <input
                className="frontmatter-input"
                placeholder="value (comma-separated for list)"
                value={newVal}
                onChange={(e) => setNewVal(e.target.value)}
                style={{ flex: 1 }}
              />
              <button type="submit" className="secondary-btn" style={{ height: 24, fontSize: 11 }}>
                Add
              </button>
              <button
                type="button"
                className="mini-action"
                onClick={() => setAdding(false)}
                aria-label="Cancel adding property"
              >
                <X size={11} />
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="frontmatter-add-trigger"
              onClick={() => setAdding(true)}
            >
              <Plus size={11} />
              <span>Add property</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clapperboard,
  Command,
  FilePlus2,
  FileText,
  Search,
  Video,
} from 'lucide-react';
import type { DocKind, DocMeta, WorkspaceDocument } from '../types';
import { extractInlineTags } from '../services/markdown';

export interface QuickSwitcherCommand {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  keywords?: string;
  run: () => void;
}

export interface QuickSwitcherProps {
  documents: WorkspaceDocument[];
  activePath: string;
  onSelect: (path: string) => void;
  onClose: () => void;
  commands?: QuickSwitcherCommand[];
  onCreateFromQuery?: (title: string, kind: DocKind) => void;
  docMeta?: Record<string, DocMeta>;
}

interface ContentSnippet {
  prefix: string;
  match: string;
  suffix: string;
}

interface ScoredDoc {
  doc: WorkspaceDocument;
  title: string;
  score: number;
  matchedTags: string[];
  snippet: ContentSnippet | null;
}

interface ScoredCommand {
  command: QuickSwitcherCommand;
  score: number;
}

type PaletteEntry =
  | { type: 'doc'; key: string; item: ScoredDoc }
  | { type: 'command'; key: string; item: ScoredCommand }
  | { type: 'create'; key: string; title: string };

function stripDocExtension(name: string): string {
  return name.replace(/\.(av\.md|fountain|md|txt)$/i, '');
}

/**
 * Lightweight fuzzy subsequence scorer returning 0 for no match or a positive score
 * favoring exact matches, prefixes, word-boundary hits, and contiguous runs.
 */
function fuzzyScore(needle: string, haystack: string): number {
  const n = needle.toLowerCase();
  const h = haystack.toLowerCase();
  if (!n) return 1;
  if (h === n) return 1200;
  if (h.startsWith(n)) return 950 - Math.min(100, h.length - n.length);

  const subIdx = h.indexOf(n);
  if (subIdx !== -1) {
    const prevCh = subIdx > 0 ? h[subIdx - 1] : ' ';
    const wordBoundary = /[\s/_.-]/.test(prevCh);
    return (wordBoundary ? 780 : 620) - Math.min(120, subIdx * 2);
  }

  // Subsequence fuzzy match
  let ni = 0;
  let score = 0;
  let streak = 0;
  let firstHit = -1;

  for (let hi = 0; hi < h.length && ni < n.length; hi++) {
    if (h[hi] === n[ni]) {
      if (firstHit === -1) firstHit = hi;
      streak++;
      const boundary = hi === 0 || /[\s/_.-]/.test(h[hi - 1]);
      score += 18 + streak * 10 + (boundary ? 22 : 0);
      ni++;
    } else {
      streak = 0;
    }
  }

  if (ni < n.length) return 0;
  const compactnessPenalty = Math.min(150, Math.max(0, h.length - n.length));
  return Math.max(10, score - compactnessPenalty - Math.min(80, firstHit));
}

function extractContentSnippet(content: string, query: string): ContentSnippet | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const lower = content.toLowerCase();

  let matchIdx = lower.indexOf(q);
  let matchLen = q.length;

  // Fall back to first matching token for multi-word queries
  if (matchIdx === -1) {
    const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
    for (const tok of tokens) {
      const idx = lower.indexOf(tok);
      if (idx !== -1) {
        matchIdx = idx;
        matchLen = tok.length;
        break;
      }
    }
  }

  if (matchIdx === -1) return null;

  const radiusBefore = 36;
  const radiusAfter = 64;
  const rawStart = Math.max(0, matchIdx - radiusBefore);
  const rawEnd = Math.min(content.length, matchIdx + matchLen + radiusAfter);

  const clean = (s: string) => s.replace(/\s+/g, ' ');
  const prefix = (rawStart > 0 ? '…' : '') + clean(content.slice(rawStart, matchIdx));
  const match = clean(content.slice(matchIdx, matchIdx + matchLen));
  const suffix = clean(content.slice(matchIdx + matchLen, rawEnd)) + (rawEnd < content.length ? '…' : '');

  return { prefix, match, suffix };
}

function DocKindIcon({ kind }: { kind: DocKind }) {
  if (kind === 'fountain') return <Clapperboard size={13} className="switcher-row-icon" />;
  if (kind === 'av') return <Video size={13} className="switcher-row-icon" />;
  return <FileText size={13} className="switcher-row-icon" />;
}

export function QuickSwitcher({
  documents,
  activePath,
  onSelect,
  onClose,
  commands = [],
  onCreateFromQuery,
  docMeta,
}: QuickSwitcherProps) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  const itemRefs = useRef<Array<HTMLElement | null>>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const trimmedRaw = query.trim();
  const isCommandMode = trimmedRaw.startsWith('>');
  const effectiveQuery = isCommandMode ? trimmedRaw.slice(1).trim() : trimmedRaw;

  // Pre-extract tags per document so scoring stays snappy
  const docTagIndex = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const doc of documents) {
      const merged = new Set<string>();
      const metaTags = docMeta?.[doc.path]?.tags || [];
      for (const t of metaTags) {
        merged.add(t.replace(/^#/, ''));
      }
      for (const t of extractInlineTags(doc.content)) {
        merged.add(t.replace(/^#/, ''));
      }
      map.set(doc.path, Array.from(merged));
    }
    return map;
  }, [documents, docMeta]);

  const scoredDocs = useMemo<ScoredDoc[]>(() => {
    if (isCommandMode) return [];

    if (!effectiveQuery) {
      return [...documents]
        .sort((a, b) => {
          if (a.path === activePath) return -1;
          if (b.path === activePath) return 1;
          const aFav = docMeta?.[a.path]?.favorite ? 1 : 0;
          const bFav = docMeta?.[b.path]?.favorite ? 1 : 0;
          if (aFav !== bFav) return bFav - aFav;
          return (b.updatedAt || '').localeCompare(a.updatedAt || '');
        })
        .map((doc) => ({
          doc,
          title: stripDocExtension(doc.name),
          score: 1,
          matchedTags: [],
          snippet: null,
        }));
    }

    const qLower = effectiveQuery.toLowerCase();
    const tokens = qLower.split(/\s+/).filter(Boolean);
    const results: ScoredDoc[] = [];

    for (const doc of documents) {
      const title = stripDocExtension(doc.name);
      const tags = docTagIndex.get(doc.path) || [];

      const titleScore = fuzzyScore(effectiveQuery, title) * 2.2;
      const pathScore = fuzzyScore(effectiveQuery, doc.path) * 1.3;

      const matchedTags: string[] = [];
      let tagScore = 0;
      const cleanTagQuery = qLower.replace(/^#/, '');
      for (const tag of tags) {
        const ts = fuzzyScore(cleanTagQuery, tag);
        if (ts > 0) {
          matchedTags.push(tag);
          tagScore = Math.max(tagScore, ts * 1.6);
        }
      }

      let contentScore = 0;
      let snippet: ContentSnippet | null = null;
      const lowerContent = doc.content.toLowerCase();
      if (lowerContent.includes(qLower)) {
        contentScore = 460;
        snippet = extractContentSnippet(doc.content, effectiveQuery);
      } else if (tokens.length > 1 && tokens.every((tok) => lowerContent.includes(tok))) {
        contentScore = 340;
        snippet = extractContentSnippet(doc.content, effectiveQuery);
      }

      const bestScore = Math.max(titleScore, pathScore, tagScore, contentScore);
      if (bestScore > 0) {
        const favBoost = docMeta?.[doc.path]?.favorite ? 30 : 0;
        // If matched via content (even if title also weakly matched), still surface snippet when query is in body
        if (!snippet && contentScore > 0) {
          snippet = extractContentSnippet(doc.content, effectiveQuery);
        }
        results.push({
          doc,
          title,
          score: bestScore + favBoost,
          matchedTags: matchedTags.slice(0, 3),
          snippet: titleScore >= 1200 ? null : snippet,
        });
      }
    }

    results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    return results;
  }, [isCommandMode, effectiveQuery, documents, activePath, docMeta, docTagIndex]);

  const scoredCommands = useMemo<ScoredCommand[]>(() => {
    if (commands.length === 0) return [];
    if (!effectiveQuery) {
      return commands
        .slice(0, isCommandMode ? commands.length : 6)
        .map((command) => ({ command, score: 1 }));
    }

    const results: ScoredCommand[] = [];
    for (const command of commands) {
      const labelScore = fuzzyScore(effectiveQuery, command.label) * 2.0;
      const catScore = fuzzyScore(effectiveQuery, `${command.category} ${command.label}`) * 1.4;
      const kwScore = command.keywords
        ? fuzzyScore(effectiveQuery, command.keywords) * 1.2
        : 0;
      const best = Math.max(labelScore, catScore, kwScore);
      if (best > 0) {
        results.push({ command, score: best });
      }
    }
    results.sort((a, b) => b.score - a.score || a.command.label.localeCompare(b.command.label));
    return isCommandMode ? results : results.slice(0, 6);
  }, [commands, effectiveQuery, isCommandMode]);

  const hasExactDocTitle = useMemo(() => {
    if (!effectiveQuery || isCommandMode) return false;
    const norm = stripDocExtension(effectiveQuery).toLowerCase();
    return documents.some((d) => stripDocExtension(d.name).toLowerCase() === norm);
  }, [documents, effectiveQuery, isCommandMode]);

  const showCreateAffordance = Boolean(
    onCreateFromQuery && !isCommandMode && effectiveQuery.length > 0 && !hasExactDocTitle
  );

  const visibleDocs = useMemo(
    () => (effectiveQuery ? scoredDocs.slice(0, 12) : scoredDocs),
    [effectiveQuery, scoredDocs]
  );

  const entries = useMemo<PaletteEntry[]>(() => {
    const list: PaletteEntry[] = [];
    for (const item of visibleDocs) {
      list.push({ type: 'doc', key: `doc:${item.doc.path}`, item });
    }
    for (const item of scoredCommands) {
      list.push({ type: 'command', key: `cmd:${item.command.id}`, item });
    }
    if (showCreateAffordance) {
      list.push({
        type: 'create',
        key: `create:${effectiveQuery}`,
        title: stripDocExtension(effectiveQuery),
      });
    }
    return list;
  }, [visibleDocs, scoredCommands, showCreateAffordance, effectiveQuery]);

  // Clamp active index when result count shrinks
  const clampedIndex = entries.length === 0 ? 0 : Math.min(index, entries.length - 1);

  // Smoothly scroll keyboard-selected item into view
  useEffect(() => {
    const el = itemRefs.current[clampedIndex];
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [clampedIndex, entries.length]);

  const runCreate = (title: string, kind: DocKind) => {
    if (!onCreateFromQuery) return;
    onCreateFromQuery(title, kind);
    onClose();
  };

  const executeEntry = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    if (entry.type === 'doc') {
      onSelect(entry.item.doc.path);
      onClose();
    } else if (entry.type === 'command') {
      onClose();
      entry.item.command.run();
    } else if (entry.type === 'create') {
      runCreate(entry.title, 'markdown');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIndex((i) => Math.min(Math.max(0, entries.length - 1), i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      executeEntry(entries[clampedIndex]);
    }
  };

  const docOffset = 0;
  const cmdOffset = visibleDocs.length;
  const createIndex = visibleDocs.length + scoredCommands.length;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="switcher-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Command and Document Palette"
      >
        <div className="switcher-input-wrap">
          {isCommandMode ? (
            <Command size={14} className="switcher-input-icon" />
          ) : (
            <Search size={14} className="switcher-input-icon" />
          )}
          <input
            ref={inputRef}
            id="input-quick-switcher"
            autoFocus
            className="switcher-input"
            placeholder={
              commands.length > 0
                ? 'Search documents, #tags, text, or type > for commands…'
                : 'Search documents by title, folder, #tags, or text…'
            }
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={handleKeyDown}
          />
          {commands.length > 0 && !isCommandMode && (
            <button
              type="button"
              className="switcher-mode-hint"
              onClick={() => {
                setQuery('>');
                setIndex(0);
                inputRef.current?.focus();
              }}
              title="Switch to Command Mode (>)"
            >
              &gt; Commands
            </button>
          )}
        </div>

        <div className="switcher-list" role="listbox">
          {entries.length === 0 ? (
            <div className="switcher-empty">
              {isCommandMode
                ? 'No matching commands.'
                : 'No matching documents or commands in workspace.'}
            </div>
          ) : (
            <>
              {visibleDocs.length > 0 && (
                <div className="switcher-group">
                  <div className="switcher-group-label">Documents</div>
                  {visibleDocs.map((scored, i) => {
                    const entryIdx = docOffset + i;
                    const isActive = entryIdx === clampedIndex;
                    const { doc, title, matchedTags, snippet } = scored;

                    return (
                      <button
                        key={doc.path}
                        ref={(el) => {
                          itemRefs.current[entryIdx] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        className={`switcher-item ${isActive ? 'is-active' : ''}`}
                        onMouseEnter={() => setIndex(entryIdx)}
                        onClick={() => {
                          onSelect(doc.path);
                          onClose();
                        }}
                      >
                        <div className="switcher-item-main">
                          <div className="switcher-item-top">
                            <DocKindIcon kind={doc.kind} />
                            <span className="switcher-item-title">{title}</span>
                            {doc.path === activePath && (
                              <span className="switcher-open-badge">Open</span>
                            )}
                            {matchedTags.map((t) => (
                              <span key={t} className="switcher-tag-badge">
                                #{t}
                              </span>
                            ))}
                          </div>
                          {snippet && (
                            <div className="switcher-snippet">
                              <span>{snippet.prefix}</span>
                              <mark className="switcher-mark">{snippet.match}</mark>
                              <span>{snippet.suffix}</span>
                            </div>
                          )}
                        </div>
                        <span className="outline-detail">{doc.folder || 'Root'}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {scoredCommands.length > 0 && (
                <div className="switcher-group">
                  <div className="switcher-group-label">Commands</div>
                  {scoredCommands.map(({ command }, i) => {
                    const entryIdx = cmdOffset + i;
                    const isActive = entryIdx === clampedIndex;

                    return (
                      <button
                        key={command.id}
                        ref={(el) => {
                          itemRefs.current[entryIdx] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        className={`switcher-item switcher-cmd-item ${isActive ? 'is-active' : ''}`}
                        onMouseEnter={() => setIndex(entryIdx)}
                        onClick={() => {
                          onClose();
                          command.run();
                        }}
                      >
                        <div className="switcher-cmd-main">
                          <span className="switcher-cmd-category">{command.category}</span>
                          <span className="switcher-item-title">{command.label}</span>
                        </div>
                        {command.shortcut && (
                          <kbd className="switcher-kbd">{command.shortcut}</kbd>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {showCreateAffordance && (
                <div
                  ref={(el) => {
                    itemRefs.current[createIndex] = el;
                  }}
                  className={`switcher-create-footer ${createIndex === clampedIndex ? 'is-active' : ''}`}
                  onMouseEnter={() => setIndex(createIndex)}
                >
                  <button
                    type="button"
                    className="switcher-create-primary"
                    onClick={() => runCreate(stripDocExtension(effectiveQuery), 'markdown')}
                  >
                    <FilePlus2 size={13} />
                    <span>
                      Create <strong>&ldquo;{stripDocExtension(effectiveQuery)}.md&rdquo;</strong>
                    </span>
                  </button>
                  <div className="switcher-create-kinds">
                    <button
                      type="button"
                      className="switcher-kind-pill"
                      onClick={() => runCreate(stripDocExtension(effectiveQuery), 'fountain')}
                      title={`Create "${stripDocExtension(effectiveQuery)}.fountain"`}
                    >
                      .fountain
                    </button>
                    <button
                      type="button"
                      className="switcher-kind-pill"
                      onClick={() => runCreate(stripDocExtension(effectiveQuery), 'av')}
                      title={`Create "${stripDocExtension(effectiveQuery)}.av.md"`}
                    >
                      .av.md
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="switcher-footer-hints">
          <span>↑↓ Navigate</span>
          <span>↵ Open</span>
          {commands.length > 0 && <span>&gt; Commands</span>}
          <span>Esc Close</span>
        </div>
      </div>
    </div>
  );
}

import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clapperboard,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Mic,
  Pin,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import type { DocKind, SidecarMetadata, WorkspaceDocument } from '../types';

interface SidebarProps {
  rootPath: string;
  runtimeMode: 'tauri' | 'remote' | 'browser';
  folders: string[];
  documents: WorkspaceDocument[];
  activePath: string;
  meta: SidecarMetadata;
  onSelectDoc: (path: string) => void;
  onCreateDoc: (kind: DocKind, folder?: string) => void;
  onCreateFolder: (name: string) => void;
  onDeleteDoc: (path: string) => void;
  onToggleFavorite: (path: string) => void;
  onToggleContextPin: (path: string) => void;
  onOpenFolderDialog: () => void;
  onOpenQuickSwitcher: () => void;
}

type LibraryFilter = 'all' | 'favorites' | 'scripts';

export function Sidebar({
  rootPath,
  runtimeMode,
  folders,
  documents,
  activePath,
  meta,
  onSelectDoc,
  onCreateDoc,
  onCreateFolder,
  onDeleteDoc,
  onToggleFavorite,
  onToggleContextPin,
  onOpenFolderDialog,
  onOpenQuickSwitcher,
}: SidebarProps) {
  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const filteredDocs = useMemo(() => {
    return documents.filter((doc) => {
      if (filter === 'favorites') return Boolean(meta.docs[doc.path]?.favorite);
      if (filter === 'scripts') return doc.kind === 'fountain' || doc.kind === 'av';
      return true;
    });
  }, [documents, filter, meta.docs]);

  const grouped = useMemo(() => {
    const map = new Map<string, WorkspaceDocument[]>();
    if (filter === 'all') {
      folders.forEach((f) => map.set(f, []));
    }
    filteredDocs.forEach((doc) => {
      const list = map.get(doc.folder) || [];
      list.push(doc);
      map.set(doc.folder, list);
    });
    return map;
  }, [filteredDocs, folders, filter]);

  const rootDocs = grouped.get('') || [];
  const folderNames = Array.from(grouped.keys())
    .filter((k) => k !== '')
    .sort();

  const toggleFolder = (name: string) => {
    setCollapsed((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const handleFolderSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (newFolderName.trim()) {
      onCreateFolder(newFolderName.trim());
      setNewFolderName('');
      setCreatingFolder(false);
    }
  };

  const renderDocIcon = (kind: DocKind) => {
    if (kind === 'fountain') return <Clapperboard size={13} />;
    if (kind === 'av') return <Mic size={13} />;
    return <FileText size={13} />;
  };

  const renderDocRow = (doc: WorkspaceDocument, isRoot = false) => {
    const docMeta = meta.docs[doc.path] || {};
    const isSelected = doc.path === activePath;
    const cleanName = doc.name.replace(/\.(av\.md|fountain|md|txt)$/i, '');

    return (
      <div
        key={doc.path}
        className={`doc-row ${isSelected ? 'is-selected' : ''} ${isRoot ? 'root-level' : ''}`}
        onClick={() => onSelectDoc(doc.path)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onSelectDoc(doc.path);
        }}
      >
        <div className="doc-row-main">
          {renderDocIcon(doc.kind)}
          <span className="doc-row-name" title={doc.path}>
            {cleanName}
          </span>
          {doc.kind !== 'markdown' && (
            <span className="doc-kind-tag">{doc.kind === 'fountain' ? 'FTN' : 'AV'}</span>
          )}
        </div>

        <div
          className={`doc-row-actions ${docMeta.pinnedContext || docMeta.favorite ? 'has-pin' : ''}`}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            className={`mini-action ${docMeta.pinnedContext ? 'is-pinned' : ''}`}
            onClick={() => onToggleContextPin(doc.path)}
            title={docMeta.pinnedContext ? 'Pinned as AI Context' : 'Pin as AI Context'}
          >
            <Pin size={11} />
          </button>
          <button
            className={`mini-action ${docMeta.favorite ? 'is-pinned' : ''}`}
            onClick={() => onToggleFavorite(doc.path)}
            title={docMeta.favorite ? 'Remove favorite' : 'Favorite'}
          >
            <Star size={11} fill={docMeta.favorite ? 'currentColor' : 'none'} />
          </button>
          {documents.length > 1 && (
            <button
              className="mini-action"
              onClick={() => onDeleteDoc(doc.path)}
              title="Delete document"
            >
              <Trash2 size={11} />
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <aside className="sidebar" aria-label="Document Library">
      <div className="sidebar-brand">
        <div className="brand-mark">
          <span className="brand-dot" />
          <span>Cadence</span>
        </div>
        <button
          id="btn-new-folder"
          className="mini-action"
          onClick={() => setCreatingFolder((v) => !v)}
          title="New folder"
        >
          <FolderPlus size={14} />
        </button>
      </div>

      <button
        id="btn-quick-switcher"
        className="sidebar-search-btn"
        onClick={onOpenQuickSwitcher}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Search size={12} />
          <span>Jump to doc…</span>
        </span>
        <span className="kbd-hint">⌘K</span>
      </button>

      <div className="sidebar-filters">
        <button
          className={`filter-tab ${filter === 'all' ? 'is-active' : ''}`}
          onClick={() => setFilter('all')}
        >
          All ({documents.length})
        </button>
        <button
          className={`filter-tab ${filter === 'scripts' ? 'is-active' : ''}`}
          onClick={() => setFilter('scripts')}
        >
          Scripts
        </button>
        <button
          className={`filter-tab ${filter === 'favorites' ? 'is-active' : ''}`}
          onClick={() => setFilter('favorites')}
        >
          Starred
        </button>
      </div>

      {creatingFolder && (
        <form onSubmit={handleFolderSubmit} style={{ padding: '0 10px 8px' }}>
          <input
            autoFocus
            className="studio-input"
            placeholder="Folder name, press Enter…"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onBlur={() => {
              if (!newFolderName.trim()) setCreatingFolder(false);
            }}
          />
        </form>
      )}

      <div className="sidebar-scroll">
        {rootDocs.map((doc) => renderDocRow(doc, true))}

        {folderNames.map((folder) => {
          const docs = grouped.get(folder) || [];
          const isCollapsed = Boolean(collapsed[folder]);
          return (
            <div key={folder} style={{ marginTop: 4 }}>
              <button className="folder-header" onClick={() => toggleFolder(folder)}>
                <span className="folder-header-left">
                  {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  <Folder size={13} />
                  <span>{folder}</span>
                </span>
                <span style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>{docs.length}</span>
              </button>
              {!isCollapsed && (
                <div>
                  {docs.length === 0 ? (
                    <div
                      style={{
                        padding: '4px 18px',
                        fontSize: 11,
                        color: 'var(--ink-muted)',
                        fontStyle: 'italic',
                      }}
                    >
                      Empty folder
                    </div>
                  ) : (
                    docs.map((doc) => renderDocRow(doc, false))
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="sidebar-footer">
        <div className="new-doc-bar">
          <button
            id="btn-new-md"
            className="new-doc-btn"
            onClick={() => onCreateDoc('markdown')}
            title="New Markdown Prose (.md)"
          >
            <FileText size={11} />
            <span>Prose</span>
          </button>
          <button
            id="btn-new-fountain"
            className="new-doc-btn"
            onClick={() => onCreateDoc('fountain', 'Scripts')}
            title="New Fountain Screenplay (.fountain)"
          >
            <Clapperboard size={11} />
            <span>Script</span>
          </button>
          <button
            id="btn-new-av"
            className="new-doc-btn"
            onClick={() => onCreateDoc('av', 'Scripts')}
            title="New Spoken AV Video Script (.av.md)"
          >
            <Mic size={11} />
            <span>AV</span>
          </button>
        </div>

        <button
          id="btn-open-local-folder"
          className="workspace-path-pill"
          onClick={onOpenFolderDialog}
          title={
            runtimeMode === 'tauri'
              ? `Open another local folder (current: ${rootPath})`
              : 'Running in browser preview mode. Use Tauri desktop app to mount any folder on disk.'
          }
        >
          <span className="workspace-path-text">{rootPath}</span>
          <FolderOpen size={12} style={{ flexShrink: 0 }} />
        </button>
      </div>
    </aside>
  );
}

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
  PanelLeft,
  Pin,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import type { DocKind, SidecarMetadata, WorkspaceDocument } from '../types';

interface SidebarProps {
  rootPath: string;
  runtimeMode: 'tauri' | 'remote' | 'browser';
  isMacDesktop: boolean;
  folders: string[];
  documents: WorkspaceDocument[];
  activePath: string;
  meta: SidecarMetadata;
  onToggleSidebar: () => void;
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
  isMacDesktop,
  folders,
  documents,
  activePath,
  meta,
  onToggleSidebar,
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
    if (kind === 'fountain') return <Clapperboard size={13} strokeWidth={1.5} />;
    if (kind === 'av') return <Mic size={13} strokeWidth={1.5} />;
    return <FileText size={13} strokeWidth={1.5} />;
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
          <span className="doc-row-icon">{renderDocIcon(doc.kind)}</span>
          <span className="doc-row-name" title={doc.path}>
            {cleanName}
          </span>
          {doc.kind !== 'markdown' && (
            <span className="doc-kind-tag">{doc.kind === 'fountain' ? 'FTN' : 'AV'}</span>
          )}
        </div>

        {/* Quiet resting indicator (max 1 subtle mark, hidden when hovering to reveal actions) */}
        {(docMeta.pinnedContext || docMeta.favorite) && (
          <span className="doc-row-resting-badge" aria-hidden="true">
            {docMeta.pinnedContext ? (
              <Pin size={10} strokeWidth={1.7} />
            ) : (
              <Star size={10} fill="currentColor" strokeWidth={1.5} />
            )}
          </span>
        )}

        <div className="doc-row-actions" onClick={(e) => e.stopPropagation()}>
          <button
            className={`mini-action ${docMeta.pinnedContext ? 'is-pinned' : ''}`}
            onClick={() => onToggleContextPin(doc.path)}
            title={docMeta.pinnedContext ? 'Pinned as AI Context' : 'Pin as AI Context'}
          >
            <Pin size={11} strokeWidth={1.6} />
          </button>
          <button
            className={`mini-action ${docMeta.favorite ? 'is-pinned' : ''}`}
            onClick={() => onToggleFavorite(doc.path)}
            title={docMeta.favorite ? 'Remove favorite' : 'Favorite'}
          >
            <Star size={11} fill={docMeta.favorite ? 'currentColor' : 'none'} strokeWidth={1.6} />
          </button>
          {documents.length > 1 && (
            <button
              className="mini-action"
              onClick={() => onDeleteDoc(doc.path)}
              title="Delete document"
            >
              <Trash2 size={11} strokeWidth={1.6} />
            </button>
          )}
        </div>
      </div>
    );
  };

  const folderBasename = rootPath.split('/').filter(Boolean).pop() || 'Workspace';

  return (
    <aside className="sidebar chrome-fade-soft" aria-label="Document Library">
      {/* Native full-height macOS titlebar zone: traffic lights sit cleanly on the left */}
      <div
        className={`sidebar-titlebar ${isMacDesktop ? 'mac-inset' : ''}`}
        data-tauri-drag-region
      >
        {!isMacDesktop && (
          <div className="brand-mark" data-tauri-drag-region>
            <span className="brand-dot" />
            <span>Cadence</span>
          </div>
        )}
        <div className="sidebar-titlebar-actions">
          <button
            id="btn-new-folder"
            className="icon-btn icon-only"
            onClick={() => setCreatingFolder((v) => !v)}
            title="New folder"
            aria-label="New folder"
          >
            <FolderPlus size={14} strokeWidth={1.5} />
          </button>
          <button
            id="btn-toggle-sidebar"
            className="icon-btn icon-only"
            onClick={onToggleSidebar}
            title="Hide Library (⌘\)"
            aria-label="Hide Library"
          >
            <PanelLeft size={15} strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <button
        id="btn-quick-switcher"
        className="sidebar-search-btn"
        onClick={onOpenQuickSwitcher}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Search size={12} strokeWidth={1.6} />
          <span>Search…</span>
        </span>
        <span className="kbd-hint">⌘K</span>
      </button>

      <div className="sidebar-filters">
        <button
          className={`filter-tab ${filter === 'all' ? 'is-active' : ''}`}
          onClick={() => setFilter('all')}
        >
          All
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
        <form onSubmit={handleFolderSubmit} style={{ padding: '4px 10px 8px' }}>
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
            <div key={folder} style={{ marginTop: 6 }}>
              <button className="folder-header" onClick={() => toggleFolder(folder)}>
                <span className="folder-header-left">
                  {isCollapsed ? (
                    <ChevronRight size={12} strokeWidth={1.6} />
                  ) : (
                    <ChevronDown size={12} strokeWidth={1.6} />
                  )}
                  <Folder size={12} strokeWidth={1.5} />
                  <span>{folder}</span>
                </span>
                <span className="folder-count">{docs.length}</span>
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
            <FileText size={11} strokeWidth={1.5} />
            <span>Prose</span>
          </button>
          <button
            id="btn-new-fountain"
            className="new-doc-btn"
            onClick={() => onCreateDoc('fountain', 'Scripts')}
            title="New Fountain Screenplay (.fountain)"
          >
            <Clapperboard size={11} strokeWidth={1.5} />
            <span>Script</span>
          </button>
          <button
            id="btn-new-av"
            className="new-doc-btn"
            onClick={() => onCreateDoc('av', 'Scripts')}
            title="New Spoken AV Video Script (.av.md)"
          >
            <Mic size={11} strokeWidth={1.5} />
            <span>AV</span>
          </button>
        </div>

        <button
          id="btn-open-local-folder"
          className="workspace-path-pill"
          onClick={onOpenFolderDialog}
          title={
            runtimeMode === 'tauri'
              ? `Open another local folder (${rootPath})`
              : rootPath
          }
        >
          <span className="workspace-path-text">{folderBasename}</span>
          <FolderOpen size={12} strokeWidth={1.5} style={{ flexShrink: 0 }} />
        </button>
      </div>
    </aside>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowUpDown,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Columns2,
  Copy,
  Edit3,
  ExternalLink,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Hash,
  Layers,
  Mic,
  MoreHorizontal,
  NotebookPen,
  PanelLeft,
  Pin,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DocKind,
  GitRepoStatus,
  SidecarMetadata,
  WorkspaceDocument,
} from '../types';
import { extractInlineTags } from '../services/markdown';
import {
  formatActionShortcut,
  formatTooltipWithShortcut,
  type ShortcutActionId,
} from '../services/shortcuts';
import { revealInFileManager } from '../services/storage';
import { countWords } from '../services/styleEngine';

export interface SidebarProps {
  rootPath: string;
  runtimeMode: 'tauri' | 'remote' | 'browser';
  isMacDesktop: boolean;
  isFullscreen?: boolean;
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
  // Upgraded optional props (100% backwards-compatible)
  keybindings?: Record<string, string>;
  splitDocPath?: string | null;
  trashCount?: number;
  gitStatus?: GitRepoStatus | null;
  onOpenSplitDoc?: (path: string) => void;
  onRenameDoc?: (oldPath: string, newPath: string) => void;
  onRenameFolder?: (oldPath: string, newPath: string) => void;
  onTrashFolder?: (folderPath: string) => void;
  onCompileFolder?: (folderPath: string) => void;
  onDuplicateDoc?: (path: string) => void;
  onMoveDoc?: (oldPath: string, targetFolder: string) => void;
  onToggleMaterial?: (path: string) => void;
  onTrashDoc?: (path: string) => void;
  onOpenTrash?: () => void;
  onGitCommit?: (message: string) => Promise<void> | void;
  onOpenDailyNote?: () => void;
  onOpenVaultTasks?: () => void;
  onToggleScratchpad?: () => void;
  scratchpadOpen?: boolean;
  externalTagFilter?: { tag: string; seq: number } | null;
  updateBanner?: {
    version: string;
    installing: boolean;
    progressLabel?: string;
    onInstall: () => void;
  } | null;
}

type LibraryFilter = 'all' | 'favorites' | 'prose' | 'scripts' | 'av' | 'material' | 'memory';
type SortOrder = 'recent' | 'alpha' | 'type';

interface FolderNode {
  path: string;
  name: string;
  depth: number;
  children: FolderNode[];
  docs: WorkspaceDocument[];
}

interface TagTreeNode {
  fullTag: string;
  segment: string;
  depth: number;
  count: number;
  children: TagTreeNode[];
}

const DOC_EXT_RE = /(\.av\.md|\.fountain|\.md|\.txt)$/i;

function splitFileName(name: string): { stem: string; ext: string } {
  const m = name.match(DOC_EXT_RE);
  if (!m) return { stem: name, ext: '' };
  return { stem: name.slice(0, -m[0].length), ext: m[0] };
}

function detectIsMac(isMacDesktop: boolean): boolean {
  if (isMacDesktop) return true;
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

function buildContentSnippet(content: string, query: string): string | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const lower = content.toLowerCase();
  const idx = lower.indexOf(q);
  if (idx === -1) return null;
  const start = Math.max(0, idx - 26);
  const end = Math.min(content.length, idx + q.length + 54);
  const raw = content.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${raw}${end < content.length ? '…' : ''}`;
}

function sortDocuments(docs: WorkspaceDocument[], sortOrder: SortOrder): WorkspaceDocument[] {
  const copy = [...docs];
  if (sortOrder === 'alpha') {
    copy.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  } else if (sortOrder === 'type') {
    const rank: Record<DocKind, number> = { markdown: 0, fountain: 1, av: 2 };
    copy.sort(
      (a, b) =>
        rank[a.kind] - rank[b.kind] ||
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    );
  } else {
    copy.sort((a, b) => {
      const ta = Date.parse(a.updatedAt || '') || 0;
      const tb = Date.parse(b.updatedAt || '') || 0;
      return tb - ta || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
  }
  return copy;
}

const SORT_LABELS: Record<SortOrder, string> = {
  recent: 'Recent',
  alpha: 'A–Z',
  type: 'Type',
};

const FILTER_OPTIONS: { id: LibraryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'favorites', label: 'Starred' },
  { id: 'prose', label: 'Prose' },
  { id: 'scripts', label: 'Scripts' },
  { id: 'av', label: 'AV' },
  { id: 'material', label: 'Material' },
];

export function Sidebar({
  rootPath,
  runtimeMode,
  isMacDesktop,
  isFullscreen = false,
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
  keybindings,
  splitDocPath,
  trashCount = 0,
  gitStatus,
  onOpenSplitDoc,
  onRenameDoc,
  onRenameFolder,
  onTrashFolder,
  onCompileFolder,
  onDuplicateDoc,
  onMoveDoc,
  onToggleMaterial,
  onTrashDoc,
  onOpenTrash,
  onGitCommit,
  onOpenDailyNote,
  onOpenVaultTasks,
  onToggleScratchpad,
  scratchpadOpen = false,
  externalTagFilter,
  updateBanner,
}: SidebarProps) {
  const isMac = useMemo(() => detectIsMac(isMacDesktop), [isMacDesktop]);
  const sc = (id: ShortcutActionId) => formatActionShortcut(id, { keybindings }, isMac);
  const scTip = (label: string, id: ShortcutActionId) =>
    formatTooltipWithShortcut(label, id, { keybindings }, isMac);
  const revealLabel = isMac ? 'Reveal in Finder' : 'Show in File Manager';

  const handleRevealPath = (relPath?: string) => {
    if (runtimeMode !== 'tauri') return;
    void revealInFileManager(rootPath, relPath).catch(() => {});
  };

  const handleCopyAbsolutePath = (relPath?: string) => {
    const base = rootPath.replace(/[\\/]+$/, '');
    const full = relPath ? `${base}/${relPath}` : base;
    void navigator.clipboard?.writeText(full).catch(() => {});
  };
  const optKey = isMac ? '⌥' : 'Alt+';

  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<SortOrder>('recent');
  const [viewsOpen, setViewsOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);

  const [lastAppliedTagSeq, setLastAppliedTagSeq] = useState<number>(0);
  if (externalTagFilter?.tag && externalTagFilter.seq !== lastAppliedTagSeq) {
    setLastAppliedTagSeq(externalTagFilter.seq);
    setSelectedTag(externalTagFilter.tag.toLowerCase());
    setTagsOpen(true);
  }

  const expandedStorageKey = `cadence.sidebar.expanded.${rootPath || 'default'}`;
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(`cadence.sidebar.expanded.${rootPath || 'default'}`);
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });
  const [starredOpen, setStarredOpen] = useState(true);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(expandedStorageKey);
      setExpandedFolders(raw ? (JSON.parse(raw) as Record<string, boolean>) : {});
    } catch {
      setExpandedFolders({});
    }
  }, [expandedStorageKey]);

  const updateExpandedFolders = (
    updater: (prev: Record<string, boolean>) => Record<string, boolean>
  ) => {
    setExpandedFolders((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(expandedStorageKey, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };

  const expandFolder = (folderPath: string) => {
    if (!folderPath) return;
    const parts = folderPath.split('/').filter(Boolean);
    updateExpandedFolders((prev) => {
      const next = { ...prev };
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        next[acc] = true;
      }
      return next;
    });
  };

  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  // Inline rename state (documents & folders)
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renamingFolderPath, setRenamingFolderPath] = useState<string | null>(null);
  const [renameFolderValue, setRenameFolderValue] = useState('');
  const folderRenameDoneRef = useRef(false);

  // Inline nested subfolder creation
  const [creatingSubfolderIn, setCreatingSubfolderIn] = useState<string | null>(null);
  const [newSubfolderName, setNewSubfolderName] = useState('');

  // Per-row action / context menu
  const [openMenuPath, setOpenMenuPath] = useState<string | null>(null);
  const [moveSubmenuOpen, setMoveSubmenuOpen] = useState(false);

  // Per-folder quick-create menu & folder context menu
  const [folderCreateTarget, setFolderCreateTarget] = useState<string | null>(null);
  const [openFolderMenuPath, setOpenFolderMenuPath] = useState<string | null>(null);

  // Empty sidebar background right-click menu
  const [bgContextMenu, setBgContextMenu] = useState<{ x: number; y: number } | null>(null);

  // Drag-and-drop state
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null);

  // Git quick commit popover
  const [gitPopoverOpen, setGitPopoverOpen] = useState(false);
  const [gitCommitMsg, setGitCommitMsg] = useState('');
  const [gitCommitting, setGitCommitting] = useState(false);
  const [gitFeedback, setGitFeedback] = useState<string | null>(null);

  // Browser-mode workspace path info notice
  const [showBrowserHint, setShowBrowserHint] = useState(false);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const folderCreateRef = useRef<HTMLDivElement | null>(null);
  const folderMenuRef = useRef<HTMLDivElement | null>(null);
  const bgMenuRef = useRef<HTMLDivElement | null>(null);
  const gitRef = useRef<HTMLDivElement | null>(null);

  // Close menus on outside click / Escape
  useEffect(() => {
    if (
      !openMenuPath &&
      !folderCreateTarget &&
      !openFolderMenuPath &&
      !bgContextMenu &&
      !gitPopoverOpen
    ) {
      return;
    }
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (openMenuPath && menuRef.current && !menuRef.current.contains(target)) {
        setOpenMenuPath(null);
        setMoveSubmenuOpen(false);
      }
      if (folderCreateTarget && folderCreateRef.current && !folderCreateRef.current.contains(target)) {
        setFolderCreateTarget(null);
      }
      if (openFolderMenuPath && folderMenuRef.current && !folderMenuRef.current.contains(target)) {
        setOpenFolderMenuPath(null);
      }
      if (bgContextMenu && bgMenuRef.current && !bgMenuRef.current.contains(target)) {
        setBgContextMenu(null);
      }
      if (gitPopoverOpen && gitRef.current && !gitRef.current.contains(target)) {
        setGitPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenuPath(null);
        setMoveSubmenuOpen(false);
        setFolderCreateTarget(null);
        setOpenFolderMenuPath(null);
        setBgContextMenu(null);
        setGitPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuPath, folderCreateTarget, openFolderMenuPath, bgContextMenu, gitPopoverOpen]);

  // Combine metadata tags + inline #nested/tags for every document
  const docTagsMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const doc of documents) {
      const seen = new Set<string>();
      const tags: string[] = [];
      const addTag = (raw: string) => {
        const cleaned = raw.replace(/^#+/, '').trim();
        if (!cleaned) return;
        const key = cleaned.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          tags.push(cleaned);
        }
      };
      const metaTags = meta.docs[doc.path]?.tags || [];
      metaTags.forEach(addTag);
      extractInlineTags(doc.content).forEach(addTag);
      map.set(doc.path, tags);
    }
    return map;
  }, [documents, meta.docs]);

  // Build hierarchical nested #tag tree
  const tagTree = useMemo(() => {
    const docSetsByPrefix = new Map<string, Set<string>>();
    const canonicalByLower = new Map<string, string>();

    for (const [docPath, tags] of docTagsMap.entries()) {
      for (const tag of tags) {
        const parts = tag.split('/').filter(Boolean);
        let acc = '';
        for (const part of parts) {
          acc = acc ? `${acc}/${part}` : part;
          const lower = acc.toLowerCase();
          if (!canonicalByLower.has(lower)) canonicalByLower.set(lower, acc);
          let set = docSetsByPrefix.get(lower);
          if (!set) {
            set = new Set<string>();
            docSetsByPrefix.set(lower, set);
          }
          set.add(docPath);
        }
      }
    }

    const nodeMap = new Map<string, TagTreeNode>();
    const roots: TagTreeNode[] = [];

    const sortedKeys = Array.from(docSetsByPrefix.keys()).sort((a, b) => a.localeCompare(b));
    for (const key of sortedKeys) {
      const fullTag = canonicalByLower.get(key) || key;
      const parts = fullTag.split('/');
      const node: TagTreeNode = {
        fullTag,
        segment: parts[parts.length - 1],
        depth: parts.length - 1,
        count: docSetsByPrefix.get(key)?.size || 0,
        children: [],
      };
      nodeMap.set(key, node);
      if (parts.length === 1) {
        roots.push(node);
      } else {
        const parentKey = parts.slice(0, -1).join('/').toLowerCase();
        const parent = nodeMap.get(parentKey);
        if (parent) {
          parent.children.push(node);
        } else {
          roots.push(node);
        }
      }
    }

    return roots;
  }, [docTagsMap]);

  // Total workspace word count excluding Material docs
  const projectWordCount = useMemo(() => {
    let total = 0;
    for (const doc of documents) {
      if (meta.docs[doc.path]?.material) continue;
      total += countWords(doc.content, doc.kind);
    }
    return total;
  }, [documents, meta.docs]);

  const hasMemoryDocs = useMemo(
    () => documents.some((doc) => doc.path.startsWith('Memory/')),
    [documents]
  );

  const visibleFilterOptions = useMemo(
    () =>
      hasMemoryDocs
        ? [...FILTER_OPTIONS, { id: 'memory' as const, label: 'Memory' }]
        : FILTER_OPTIONS,
    [hasMemoryDocs]
  );

  // Filtered & sorted documents
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredDocs = useMemo(() => {
    const matched = documents.filter((doc) => {
      const docMeta = meta.docs[doc.path] || {};
      if (filter === 'favorites' && !docMeta.favorite) return false;
      if (filter === 'prose' && doc.kind !== 'markdown') return false;
      if (filter === 'scripts' && doc.kind !== 'fountain') return false;
      if (filter === 'av' && doc.kind !== 'av') return false;
      if (filter === 'material' && !docMeta.material) return false;
      if (filter === 'memory' && !doc.path.startsWith('Memory/')) return false;

      if (selectedTag) {
        const selLower = selectedTag.toLowerCase();
        const tags = docTagsMap.get(doc.path) || [];
        const hasTag = tags.some((t) => {
          const tl = t.toLowerCase();
          return tl === selLower || tl.startsWith(`${selLower}/`);
        });
        if (!hasTag) return false;
      }

      if (normalizedQuery) {
        const tags = docTagsMap.get(doc.path) || [];
        const inTitle = doc.name.toLowerCase().includes(normalizedQuery);
        const inFolder = doc.folder.toLowerCase().includes(normalizedQuery);
        const inTags = tags.some((t) => t.toLowerCase().includes(normalizedQuery));
        const inContent = doc.content.toLowerCase().includes(normalizedQuery);
        if (!inTitle && !inFolder && !inTags && !inContent) return false;
      }

      return true;
    });
    return sortDocuments(matched, sortOrder);
  }, [documents, filter, selectedTag, normalizedQuery, meta.docs, docTagsMap, sortOrder]);

  // All unique folder paths (for Move submenu & nested tree)
  const allFolderPaths = useMemo(() => {
    const set = new Set<string>();
    const addWithAncestors = (folderPath: string) => {
      const clean = folderPath.replace(/^\/+|\/+$/g, '');
      if (!clean) return;
      const parts = clean.split('/').filter(Boolean);
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        set.add(acc);
      }
    };
    folders.forEach(addWithAncestors);
    documents.forEach((d) => addWithAncestors(d.folder));
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [folders, documents]);

  // Build nested folder tree
  const { rootDocs, folderTree } = useMemo(() => {
    const docsByFolder = new Map<string, WorkspaceDocument[]>();
    for (const doc of filteredDocs) {
      const key = doc.folder.replace(/^\/+|\/+$/g, '');
      const list = docsByFolder.get(key) || [];
      list.push(doc);
      docsByFolder.set(key, list);
    }

    const showEmptyFolders = filter === 'all' && !selectedTag && !normalizedQuery;
    const activeFolderSet = new Set<string>();

    const addFolderAndParents = (folderPath: string) => {
      if (!folderPath) return;
      const parts = folderPath.split('/').filter(Boolean);
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        activeFolderSet.add(acc);
      }
    };

    if (showEmptyFolders) {
      allFolderPaths.forEach(addFolderAndParents);
    } else {
      for (const key of docsByFolder.keys()) {
        if (key) addFolderAndParents(key);
      }
    }

    const nodeMap = new Map<string, FolderNode>();
    const roots: FolderNode[] = [];
    const sorted = Array.from(activeFolderSet).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' })
    );

    for (const folderPath of sorted) {
      const parts = folderPath.split('/');
      const node: FolderNode = {
        path: folderPath,
        name: parts[parts.length - 1],
        depth: parts.length - 1,
        children: [],
        docs: docsByFolder.get(folderPath) || [],
      };
      nodeMap.set(folderPath, node);
      if (parts.length === 1) {
        roots.push(node);
      } else {
        const parentPath = parts.slice(0, -1).join('/');
        const parent = nodeMap.get(parentPath);
        if (parent) {
          parent.children.push(node);
        } else {
          roots.push(node);
        }
      }
    }

    return {
      rootDocs: docsByFolder.get('') || [],
      folderTree: roots,
    };
  }, [filteredDocs, allFolderPaths, filter, selectedTag, normalizedQuery]);

  const starredDocs = useMemo(
    () => filteredDocs.filter((doc) => Boolean(meta.docs[doc.path]?.favorite)),
    [filteredDocs, meta.docs]
  );

  const countFolderTreeDocs = (node: FolderNode): number =>
    node.docs.length + node.children.reduce((sum, child) => sum + countFolderTreeDocs(child), 0);

  const toggleFolder = (name: string) => {
    updateExpandedFolders((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const collapseAllFolders = () => {
    updateExpandedFolders(() => ({}));
  };

  const expandAllFolders = () => {
    updateExpandedFolders(() => {
      const next: Record<string, boolean> = {};
      for (const p of allFolderPaths) next[p] = true;
      return next;
    });
  };

  const hasAnyExpandedFolder = useMemo(
    () => allFolderPaths.some((p) => Boolean(expandedFolders[p])),
    [allFolderPaths, expandedFolders]
  );

  const handleFolderSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (newFolderName.trim()) {
      onCreateFolder(newFolderName.trim());
      setNewFolderName('');
      setCreatingFolder(false);
    }
  };

  const cycleSortOrder = () => {
    setSortOrder((prev) => (prev === 'recent' ? 'alpha' : prev === 'alpha' ? 'type' : 'recent'));
  };

  const startRename = (doc: WorkspaceDocument) => {
    const { stem } = splitFileName(doc.name);
    setRenamingPath(doc.path);
    setRenameValue(stem);
    setOpenMenuPath(null);
    setMoveSubmenuOpen(false);
  };

  const commitRename = (doc: WorkspaceDocument) => {
    const trimmed = renameValue.trim().replace(/[\\/]/g, '-');
    setRenamingPath(null);
    if (!trimmed) return;
    const { ext } = splitFileName(doc.name);
    const nextFileName = `${trimmed}${ext}`;
    const nextPath = doc.folder ? `${doc.folder}/${nextFileName}` : nextFileName;
    if (nextPath !== doc.path) {
      onRenameDoc?.(doc.path, nextPath);
    }
  };

  const cancelRename = () => {
    setRenamingPath(null);
    setRenameValue('');
  };

  const startRenameFolder = (node: FolderNode) => {
    folderRenameDoneRef.current = false;
    setRenamingFolderPath(node.path);
    setRenameFolderValue(node.name);
    setOpenFolderMenuPath(null);
    setFolderCreateTarget(null);
    setBgContextMenu(null);
  };

  const commitRenameFolder = (node: FolderNode) => {
    if (folderRenameDoneRef.current) return;
    folderRenameDoneRef.current = true;
    const trimmed = renameFolderValue.trim().replace(/[\\/]/g, '-');
    setRenamingFolderPath(null);
    if (!trimmed) return;
    const slashIdx = node.path.lastIndexOf('/');
    const parent = slashIdx >= 0 ? node.path.slice(0, slashIdx) : '';
    const nextPath = parent ? `${parent}/${trimmed}` : trimmed;
    if (nextPath !== node.path) {
      onRenameFolder?.(node.path, nextPath);
    }
  };

  const cancelRenameFolder = () => {
    folderRenameDoneRef.current = true;
    setRenamingFolderPath(null);
    setRenameFolderValue('');
  };

  const startCreateSubfolder = (folderPath: string) => {
    setOpenFolderMenuPath(null);
    setFolderCreateTarget(null);
    setBgContextMenu(null);
    expandFolder(folderPath);
    setCreatingSubfolderIn(folderPath);
    setNewSubfolderName('');
  };

  const handleSubfolderSubmit = (e: React.FormEvent, parentPath: string) => {
    e.preventDefault();
    const trimmed = newSubfolderName.trim().replace(/^\/+|\/+$/g, '');
    if (trimmed) {
      onCreateFolder(`${parentPath}/${trimmed}`);
    }
    setNewSubfolderName('');
    setCreatingSubfolderIn(null);
  };

  const handleTrashAction = (path: string) => {
    setOpenMenuPath(null);
    setMoveSubmenuOpen(false);
    if (onTrashDoc) {
      onTrashDoc(path);
    } else {
      onDeleteDoc(path);
    }
  };

  const handleDropOnFolder = (targetFolder: string, e: React.DragEvent) => {
    e.preventDefault();
    const dragged = draggingPath || e.dataTransfer.getData('text/plain');
    setDropTargetFolder(null);
    setDraggingPath(null);
    if (!dragged || !onMoveDoc) return;
    const doc = documents.find((d) => d.path === dragged);
    if (!doc) return;
    if (doc.folder === targetFolder) return;
    onMoveDoc(doc.path, targetFolder);
  };

  const handleGitCommitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const msg = gitCommitMsg.trim();
    if (!msg || !onGitCommit || gitCommitting) return;
    setGitCommitting(true);
    setGitFeedback(null);
    try {
      await onGitCommit(msg);
      setGitCommitMsg('');
      setGitFeedback('Committed');
      setTimeout(() => {
        setGitFeedback(null);
        setGitPopoverOpen(false);
      }, 900);
    } catch (err) {
      setGitFeedback(err instanceof Error ? err.message : 'Commit failed');
    } finally {
      setGitCommitting(false);
    }
  };

  const handleWorkspacePillClick = () => {
    if (runtimeMode === 'browser') {
      setShowBrowserHint((v) => !v);
      return;
    }
    onOpenFolderDialog();
  };

  const renderDocIcon = (kind: DocKind) => {
    if (kind === 'fountain') return <Clapperboard size={13} strokeWidth={1.5} />;
    if (kind === 'av') return <Mic size={13} strokeWidth={1.5} />;
    return <FileText size={13} strokeWidth={1.5} />;
  };

  const renderTagNode = (node: TagTreeNode) => {
    const isActive = selectedTag?.toLowerCase() === node.fullTag.toLowerCase();
    return (
      <div key={node.fullTag} className="sidebar-tag-branch">
        <button
          className={`sidebar-tag-pill ${isActive ? 'is-active' : ''}`}
          style={{ marginLeft: node.depth * 10 }}
          onClick={() => setSelectedTag(isActive ? null : node.fullTag)}
          title={`Filter by #${node.fullTag}`}
        >
          <Hash size={10} strokeWidth={1.6} />
          <span className="sidebar-tag-label">{node.segment}</span>
          <span className="sidebar-tag-count">{node.count}</span>
        </button>
        {node.children.length > 0 && (
          <div className="sidebar-tag-children">
            {node.children.map((child) => renderTagNode(child))}
          </div>
        )}
      </div>
    );
  };

  const renderDocRow = (
    doc: WorkspaceDocument,
    depth = 0,
    isRoot = false,
    sectionPrefix?: 'starred'
  ) => {
    const docMeta = meta.docs[doc.path] || {};
    const isStarred = Boolean(docMeta.favorite);
    const isSelected = doc.path === activePath;
    const isSplit = Boolean(splitDocPath && splitDocPath === doc.path);
    const isMaterial = Boolean(docMeta.material);
    const isRenaming = renamingPath === doc.path && !sectionPrefix;
    const menuKey = sectionPrefix ? `${sectionPrefix}:${doc.path}` : doc.path;
    const isMenuOpen = openMenuPath === menuKey;
    const { stem: cleanName } = splitFileName(doc.name);
    const snippet =
      normalizedQuery && !cleanName.toLowerCase().includes(normalizedQuery)
        ? buildContentSnippet(doc.content, searchQuery)
        : null;
    const folderSubtitle = sectionPrefix === 'starred' && doc.folder ? doc.folder : null;

    const paddingLeft = isRoot ? 8 : 26 + depth * 14;

    return (
      <div
        key={menuKey}
        className={`doc-row-wrap ${isMenuOpen ? 'has-open-menu' : ''}`}
      >
        <div
          className={`doc-row ${isSelected ? 'is-selected' : ''} ${isSplit ? 'is-split' : ''} ${isRoot ? 'root-level' : ''} ${isMaterial ? 'is-material' : ''} ${draggingPath === doc.path ? 'is-dragging' : ''}`}
          style={{ paddingLeft }}
          draggable={!isRenaming && !sectionPrefix && Boolean(onMoveDoc)}
          onDragStart={(e) => {
            if (isRenaming || sectionPrefix) return;
            setDraggingPath(doc.path);
            e.dataTransfer.setData('text/plain', doc.path);
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragEnd={() => {
            setDraggingPath(null);
            setDropTargetFolder(null);
          }}
          onClick={(e) => {
            if (isRenaming) return;
            if (e.altKey && onOpenSplitDoc) {
              e.preventDefault();
              onOpenSplitDoc(doc.path);
              return;
            }
            onSelectDoc(doc.path);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOpenFolderMenuPath(null);
            setFolderCreateTarget(null);
            setBgContextMenu(null);
            setOpenMenuPath(menuKey);
            setMoveSubmenuOpen(false);
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (isRenaming) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (e.altKey && onOpenSplitDoc) {
                onOpenSplitDoc(doc.path);
              } else {
                onSelectDoc(doc.path);
              }
            }
          }}
          title={
            onOpenSplitDoc
              ? `${doc.path} (${optKey}Click to open in Split)`
              : doc.path
          }
        >
          <div className="doc-row-body">
            <div className="doc-row-main">
              <span className="doc-row-icon">{renderDocIcon(doc.kind)}</span>
              {isRenaming ? (
                <input
                  autoFocus
                  className="doc-rename-input"
                  value={renameValue}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={() => commitRename(doc)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitRename(doc);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelRename();
                    }
                  }}
                />
              ) : (
                <span className="doc-row-name">{cleanName}</span>
              )}
              {!isRenaming && doc.kind !== 'markdown' && (
                <span className="doc-kind-tag">{doc.kind === 'fountain' ? 'FTN' : 'AV'}</span>
              )}
              {!isRenaming && isMaterial && (
                <span className="doc-material-tag" title="Excluded from export and project word count">
                  Material
                </span>
              )}
            </div>
            {folderSubtitle && !snippet && !isRenaming && (
              <div className="doc-row-folder-hint">{folderSubtitle}</div>
            )}
            {snippet && !isRenaming && <div className="doc-row-snippet">{snippet}</div>}
          </div>

          {!isRenaming && (
            <div className="doc-row-trailing" onClick={(e) => e.stopPropagation()}>
              {(docMeta.pinnedContext || (isStarred && sectionPrefix !== 'starred')) && !isMenuOpen && (
                <span className="doc-row-resting-badge" aria-hidden="true">
                  {docMeta.pinnedContext ? (
                    <Pin size={10} strokeWidth={1.7} />
                  ) : (
                    <Star size={10} fill="currentColor" strokeWidth={1.5} />
                  )}
                </span>
              )}
              <button
                type="button"
                className={`mini-action doc-row-star-btn ${isStarred ? 'is-starred' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFavorite(doc.path);
                }}
                title={
                  doc.path === activePath
                    ? scTip(isStarred ? 'Unstar document' : 'Star document', 'toggle-star-doc')
                    : isStarred
                      ? 'Unstar document'
                      : 'Star document'
                }
                aria-label={isStarred ? `Unstar ${cleanName}` : `Star ${cleanName}`}
              >
                <Star size={11.5} fill={isStarred ? 'currentColor' : 'none'} strokeWidth={1.6} />
              </button>
              <button
                className={`mini-action doc-row-menu-btn ${isMenuOpen ? 'is-active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setMoveSubmenuOpen(false);
                  setOpenFolderMenuPath(null);
                  setFolderCreateTarget(null);
                  setBgContextMenu(null);
                  setOpenMenuPath((cur) => (cur === menuKey ? null : menuKey));
                }}
                title="Document actions"
                aria-label={`Actions for ${cleanName}`}
                aria-expanded={isMenuOpen}
              >
                <MoreHorizontal size={13} strokeWidth={1.6} />
              </button>
            </div>
          )}
        </div>

        {isMenuOpen && (
          <div
            ref={menuRef}
            className="doc-context-menu"
            role="menu"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="doc-menu-item"
              role="menuitem"
              onClick={() => {
                setOpenMenuPath(null);
                onToggleFavorite(doc.path);
              }}
            >
              <Star size={12} fill={isStarred ? 'currentColor' : 'none'} strokeWidth={1.5} />
              <span>{isStarred ? 'Unstar' : 'Star'}</span>
              {doc.path === activePath && sc('toggle-star-doc') && (
                <span className="doc-menu-kbd">{sc('toggle-star-doc')}</span>
              )}
            </button>

            {onOpenSplitDoc && (
              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => {
                  setOpenMenuPath(null);
                  onOpenSplitDoc(doc.path);
                }}
              >
                <Columns2 size={12} strokeWidth={1.5} />
                <span>Open in Split</span>
                <span className="doc-menu-kbd">{optKey}Click</span>
              </button>
            )}

            {onRenameDoc && (
              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => startRename(doc)}
              >
                <Edit3 size={12} strokeWidth={1.5} />
                <span>Rename</span>
              </button>
            )}

            {onDuplicateDoc && (
              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => {
                  setOpenMenuPath(null);
                  onDuplicateDoc(doc.path);
                }}
              >
                <Copy size={12} strokeWidth={1.5} />
                <span>Duplicate</span>
              </button>
            )}

            {onMoveDoc && (
              <div className="doc-menu-submenu-wrap">
                <button
                  className="doc-menu-item"
                  role="menuitem"
                  onClick={() => setMoveSubmenuOpen((v) => !v)}
                  aria-expanded={moveSubmenuOpen}
                >
                  <FolderInput size={12} strokeWidth={1.5} />
                  <span>Move to Folder…</span>
                  <ChevronRight size={11} strokeWidth={1.6} style={{ marginLeft: 'auto' }} />
                </button>
                {moveSubmenuOpen && (
                  <div className="doc-move-folder-list">
                    {doc.folder !== '' && (
                      <button
                        className="doc-menu-item is-sub"
                        onClick={() => {
                          setOpenMenuPath(null);
                          setMoveSubmenuOpen(false);
                          onMoveDoc(doc.path, '');
                        }}
                      >
                        <FolderOpen size={11} strokeWidth={1.5} />
                        <span>Workspace Root</span>
                      </button>
                    )}
                    {allFolderPaths
                      .filter((f) => f !== doc.folder)
                      .map((f) => (
                        <button
                          key={f}
                          className="doc-menu-item is-sub"
                          onClick={() => {
                            setOpenMenuPath(null);
                            setMoveSubmenuOpen(false);
                            onMoveDoc(doc.path, f);
                          }}
                        >
                          <Folder size={11} strokeWidth={1.5} />
                          <span>{f}</span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}

            <div className="doc-menu-divider" />

            {onToggleMaterial && (
              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => {
                  setOpenMenuPath(null);
                  onToggleMaterial(doc.path);
                }}
              >
                <Layers size={12} strokeWidth={1.5} />
                <span>{isMaterial ? 'Remove Material Tag' : 'Mark as Material'}</span>
              </button>
            )}

            <button
              className="doc-menu-item"
              role="menuitem"
              onClick={() => {
                setOpenMenuPath(null);
                onToggleContextPin(doc.path);
              }}
            >
              <Pin size={12} strokeWidth={1.5} />
              <span>{docMeta.pinnedContext ? 'Unpin AI Context' : 'Pin as AI Context'}</span>
            </button>

            <div className="doc-menu-divider" />

            {runtimeMode === 'tauri' && (
              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => {
                  setOpenMenuPath(null);
                  handleRevealPath(doc.path);
                }}
              >
                <ExternalLink size={12} strokeWidth={1.5} />
                <span>{revealLabel}</span>
              </button>
            )}

            <button
              className="doc-menu-item"
              role="menuitem"
              onClick={() => {
                setOpenMenuPath(null);
                handleCopyAbsolutePath(doc.path);
              }}
            >
              <Copy size={12} strokeWidth={1.5} />
              <span>Copy Path</span>
            </button>

            {(documents.length > 1 || Boolean(onTrashDoc)) && (
              <>
                <div className="doc-menu-divider" />
                <button
                  className="doc-menu-item is-danger"
                  role="menuitem"
                  onClick={() => handleTrashAction(doc.path)}
                >
                  <Trash2 size={12} strokeWidth={1.5} />
                  <span>Move to Trash</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderFolderNode = (node: FolderNode) => {
    const forceExpand = Boolean(normalizedQuery || selectedTag || filter !== 'all');
    const isCollapsed = !expandedFolders[node.path] && !forceExpand;
    const totalCount = countFolderTreeDocs(node);
    const isDropTarget = dropTargetFolder === node.path;
    const isCreateOpen = folderCreateTarget === node.path;
    const isFolderMenuOpen = openFolderMenuPath === node.path;
    const isRenamingFolder = renamingFolderPath === node.path;
    const isCreatingSubfolder = creatingSubfolderIn === node.path;

    return (
      <div key={node.path} className="folder-tree-branch" style={{ marginTop: node.depth === 0 ? 6 : 2 }}>
        <div
          className={`folder-header-row ${isDropTarget ? 'is-drop-target' : ''} ${isCreateOpen || isFolderMenuOpen ? 'has-open-menu' : ''}`}
          style={{ paddingLeft: node.depth * 14 }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOpenMenuPath(null);
            setMoveSubmenuOpen(false);
            setFolderCreateTarget(null);
            setBgContextMenu(null);
            setOpenFolderMenuPath(node.path);
          }}
          onDragOver={(e) => {
            if (!onMoveDoc) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (dropTargetFolder !== node.path) setDropTargetFolder(node.path);
          }}
          onDragLeave={() => {
            if (dropTargetFolder === node.path) setDropTargetFolder(null);
          }}
          onDrop={(e) => handleDropOnFolder(node.path, e)}
        >
          {isRenamingFolder ? (
            <div className="folder-header" onClick={(e) => e.stopPropagation()}>
              <span className="folder-header-left" style={{ flex: 1, minWidth: 0 }}>
                {isCollapsed ? (
                  <ChevronRight size={12} strokeWidth={1.6} />
                ) : (
                  <ChevronDown size={12} strokeWidth={1.6} />
                )}
                <Folder size={12} strokeWidth={1.5} />
                <input
                  autoFocus
                  className="folder-rename-input"
                  value={renameFolderValue}
                  aria-label={`Rename folder ${node.name}`}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setRenameFolderValue(e.target.value)}
                  onFocus={(e) => e.currentTarget.select()}
                  onBlur={() => commitRenameFolder(node)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitRenameFolder(node);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelRenameFolder();
                    }
                  }}
                />
              </span>
            </div>
          ) : (
            <button
              className="folder-header"
              onClick={() => toggleFolder(node.path)}
              aria-expanded={!isCollapsed}
            >
              <span className="folder-header-left">
                {isCollapsed ? (
                  <ChevronRight size={12} strokeWidth={1.6} />
                ) : (
                  <ChevronDown size={12} strokeWidth={1.6} />
                )}
                <Folder size={12} strokeWidth={1.5} />
                <span className="folder-header-name">{node.name}</span>
              </span>
              <span className="folder-count">{totalCount}</span>
            </button>
          )}

          {!isRenamingFolder && (
            <div className="folder-header-actions" ref={isCreateOpen ? folderCreateRef : undefined}>
              <button
                className={`mini-action folder-add-btn ${isCreateOpen ? 'is-active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenMenuPath(null);
                  setOpenFolderMenuPath(null);
                  setBgContextMenu(null);
                  setFolderCreateTarget((cur) => (cur === node.path ? null : node.path));
                }}
                title={`New document in ${node.path}`}
                aria-label={`New document in ${node.name}`}
              >
                <Plus size={12} strokeWidth={1.7} />
              </button>

              <button
                className={`mini-action folder-add-btn ${isFolderMenuOpen ? 'is-active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenMenuPath(null);
                  setFolderCreateTarget(null);
                  setBgContextMenu(null);
                  setOpenFolderMenuPath((cur) => (cur === node.path ? null : node.path));
                }}
                title={`Folder actions for ${node.name}`}
                aria-label={`Folder actions for ${node.name}`}
                aria-expanded={isFolderMenuOpen}
              >
                <MoreHorizontal size={12} strokeWidth={1.6} />
              </button>

              {isCreateOpen && (
                <div className="folder-create-menu" role="menu">
                  <button
                    className="doc-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setFolderCreateTarget(null);
                      expandFolder(node.path);
                      onCreateDoc('markdown', node.path);
                    }}
                  >
                    <FileText size={12} strokeWidth={1.5} />
                    <span>Prose (.md)</span>
                  </button>
                  <button
                    className="doc-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setFolderCreateTarget(null);
                      expandFolder(node.path);
                      onCreateDoc('fountain', node.path);
                    }}
                  >
                    <Clapperboard size={12} strokeWidth={1.5} />
                    <span>Script (.fountain)</span>
                  </button>
                  <button
                    className="doc-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setFolderCreateTarget(null);
                      expandFolder(node.path);
                      onCreateDoc('av', node.path);
                    }}
                  >
                    <Mic size={12} strokeWidth={1.5} />
                    <span>AV Script (.av.md)</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {isFolderMenuOpen && (
            <div
              ref={folderMenuRef}
              className="doc-context-menu"
              role="menu"
              aria-label={`Actions for folder ${node.name}`}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => {
                  setOpenFolderMenuPath(null);
                  expandFolder(node.path);
                  onCreateDoc('markdown', node.path);
                }}
              >
                <FileText size={12} strokeWidth={1.5} />
                <span>New Prose (.md)</span>
              </button>
              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => {
                  setOpenFolderMenuPath(null);
                  expandFolder(node.path);
                  onCreateDoc('fountain', node.path);
                }}
              >
                <Clapperboard size={12} strokeWidth={1.5} />
                <span>New Script (.fountain)</span>
              </button>
              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => {
                  setOpenFolderMenuPath(null);
                  expandFolder(node.path);
                  onCreateDoc('av', node.path);
                }}
              >
                <Mic size={12} strokeWidth={1.5} />
                <span>New AV Script (.av.md)</span>
              </button>
              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => startCreateSubfolder(node.path)}
              >
                <FolderPlus size={12} strokeWidth={1.5} />
                <span>New Subfolder…</span>
              </button>

              <div className="doc-menu-divider" />

              {runtimeMode === 'tauri' && (
                <button
                  className="doc-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setOpenFolderMenuPath(null);
                    handleRevealPath(node.path);
                  }}
                >
                  <ExternalLink size={12} strokeWidth={1.5} />
                  <span>{revealLabel}</span>
                </button>
              )}

              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => {
                  setOpenFolderMenuPath(null);
                  handleCopyAbsolutePath(node.path);
                }}
              >
                <Copy size={12} strokeWidth={1.5} />
                <span>Copy Path</span>
              </button>

              {(onCompileFolder || onRenameFolder || onTrashFolder) && (
                <div className="doc-menu-divider" />
              )}

              {onCompileFolder && (
                <button
                  className="doc-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setOpenFolderMenuPath(null);
                    onCompileFolder(node.path);
                  }}
                >
                  <Layers size={12} strokeWidth={1.5} />
                  <span>Compile Folder…</span>
                </button>
              )}

              {onRenameFolder && (
                <button
                  className="doc-menu-item"
                  role="menuitem"
                  onClick={() => startRenameFolder(node)}
                >
                  <Edit3 size={12} strokeWidth={1.5} />
                  <span>Rename Folder</span>
                </button>
              )}

              {onTrashFolder && (
                <button
                  className="doc-menu-item is-danger"
                  role="menuitem"
                  onClick={() => {
                    setOpenFolderMenuPath(null);
                    onTrashFolder(node.path);
                  }}
                >
                  <Trash2 size={12} strokeWidth={1.5} />
                  <span>Move Folder to Trash</span>
                </button>
              )}
            </div>
          )}
        </div>

        {!isCollapsed && (
          <div className="folder-children">
            {isCreatingSubfolder && (
              <form
                className="subfolder-create-row"
                style={{ paddingLeft: 26 + node.depth * 14 }}
                onSubmit={(e) => handleSubfolderSubmit(e, node.path)}
              >
                <input
                  autoFocus
                  className="studio-input"
                  placeholder="Subfolder name, Enter…"
                  aria-label={`New subfolder in ${node.name}`}
                  value={newSubfolderName}
                  onChange={(e) => setNewSubfolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setNewSubfolderName('');
                      setCreatingSubfolderIn(null);
                    }
                  }}
                  onBlur={() => {
                    if (!newSubfolderName.trim()) setCreatingSubfolderIn(null);
                  }}
                />
              </form>
            )}
            {node.docs.map((doc) => renderDocRow(doc, node.depth, false))}
            {node.children.map((child) => renderFolderNode(child))}
            {node.docs.length === 0 && node.children.length === 0 && !isCreatingSubfolder && (
              <div
                className="folder-empty-hint"
                style={{ paddingLeft: 26 + node.depth * 14 }}
              >
                Empty folder
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const folderBasename = rootPath.split('/').filter(Boolean).pop() || 'Workspace';
  const activeDoc = documents.find((d) => d.path === activePath);
  const draggingDoc = draggingPath ? documents.find((d) => d.path === draggingPath) : null;

  return (
    <aside className="sidebar chrome-fade-soft" aria-label="Document Library">
      {/* Native full-height macOS titlebar zone: traffic lights sit cleanly on the left */}
      <div
        className={`sidebar-titlebar ${isMacDesktop && !isFullscreen ? 'mac-inset' : ''}`}
        data-tauri-drag-region
      >
        {(!isMacDesktop || isFullscreen) && (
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
            title={scTip('Hide Library', 'toggle-sidebar')}
            aria-label="Hide Library"
          >
            <PanelLeft size={15} strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Compact full-text search bar + Quick Switcher trigger */}
      <div className="sidebar-search-bar">
        <Search size={12} strokeWidth={1.6} className="sidebar-search-icon" />
        <input
          id="input-sidebar-search"
          className="sidebar-search-input"
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Filter title, #tag, text…"
          title={scTip('Search Library', 'search-library')}
          aria-label="Filter library documents"
        />
        {searchQuery ? (
          <button
            className="mini-action"
            onClick={() => setSearchQuery('')}
            title="Clear search"
            aria-label="Clear search"
          >
            <X size={11} strokeWidth={1.7} />
          </button>
        ) : (
          <button
            id="btn-quick-switcher"
            className="kbd-hint sidebar-kbd-btn"
            onClick={onOpenQuickSwitcher}
            title={scTip('Quick Switcher', 'quick-switcher')}
          >
            {sc('quick-switcher') || 'Jump'}
          </button>
        )}
      </div>

      {/* Collapsible Smart Views & Sort */}
      <div className="sidebar-smart-header">
        <button
          className="sidebar-smart-toggle"
          onClick={() => setViewsOpen((v) => !v)}
          aria-expanded={viewsOpen}
        >
          {viewsOpen ? <ChevronDown size={11} strokeWidth={1.6} /> : <ChevronRight size={11} strokeWidth={1.6} />}
          <span>Views</span>
          {(filter !== 'all' || selectedTag) && (
            <span className="sidebar-active-dot" aria-hidden="true" />
          )}
        </button>

        <button
          className="sidebar-sort-pill"
          onClick={cycleSortOrder}
          title="Cycle sort order (Recent / A–Z / Type)"
        >
          <ArrowUpDown size={10} strokeWidth={1.6} />
          <span>{SORT_LABELS[sortOrder]}</span>
        </button>
      </div>

      {viewsOpen && (
        <div className="sidebar-smart-views" role="tablist" aria-label="Smart Views">
          {visibleFilterOptions.map((opt) => (
            <button
              key={opt.id}
              role="tab"
              aria-selected={filter === opt.id}
              className={`smart-view-pill ${filter === opt.id ? 'is-active' : ''}`}
              onClick={() => setFilter(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}

      {/* Collapsible nested #tags pill tree */}
      {tagTree.length > 0 && (
        <div className="sidebar-tags-section">
          <button
            className="sidebar-smart-toggle"
            onClick={() => setTagsOpen((v) => !v)}
            aria-expanded={tagsOpen}
          >
            {tagsOpen ? <ChevronDown size={11} strokeWidth={1.6} /> : <ChevronRight size={11} strokeWidth={1.6} />}
            <span>Tags ({tagTree.length})</span>
            {selectedTag && (
              <span className="sidebar-selected-tag-chip">#{selectedTag}</span>
            )}
          </button>
          {tagsOpen && (
            <div className="sidebar-tag-tree">
              {tagTree.map((node) => renderTagNode(node))}
            </div>
          )}
        </div>
      )}

      {creatingFolder && (
        <form onSubmit={handleFolderSubmit} style={{ padding: '4px 10px 8px' }}>
          <input
            autoFocus
            className="studio-input"
            placeholder="Folder or Parent/Child, Enter…"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setNewFolderName('');
                setCreatingFolder(false);
              }
            }}
            onBlur={() => {
              if (!newFolderName.trim()) setCreatingFolder(false);
            }}
          />
        </form>
      )}

      <div
        className="sidebar-scroll"
        onContextMenu={(e) => {
          if ((e.target as HTMLElement)?.closest('[role="menu"]')) return;
          e.preventDefault();
          setOpenMenuPath(null);
          setMoveSubmenuOpen(false);
          setOpenFolderMenuPath(null);
          setFolderCreateTarget(null);
          const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 208));
          const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 256));
          setBgContextMenu({ x, y });
        }}
      >
        {/* Drop zone to move nested docs back to workspace root */}
        {draggingDoc && draggingDoc.folder !== '' && onMoveDoc && (
          <div
            className={`sidebar-root-dropzone ${dropTargetFolder === '' ? 'is-drop-target' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dropTargetFolder !== '') setDropTargetFolder('');
            }}
            onDragLeave={() => {
              if (dropTargetFolder === '') setDropTargetFolder(null);
            }}
            onDrop={(e) => handleDropOnFolder('', e)}
          >
            Drop here to move to workspace root
          </div>
        )}

        {starredDocs.length > 0 && filter !== 'favorites' && (
          <div className="sidebar-starred-section" id="sidebar-starred-section">
            <button
              type="button"
              className="sidebar-starred-header"
              onClick={() => setStarredOpen((v) => !v)}
              aria-expanded={starredOpen}
            >
              <span className="sidebar-starred-header-left">
                {starredOpen ? (
                  <ChevronDown size={11} strokeWidth={1.6} />
                ) : (
                  <ChevronRight size={11} strokeWidth={1.6} />
                )}
                <Star size={11} fill="currentColor" strokeWidth={1.5} className="sidebar-starred-icon" />
                <span>Starred</span>
              </span>
              <span className="folder-count">{starredDocs.length}</span>
            </button>
            {starredOpen && (
              <div className="sidebar-starred-list">
                {starredDocs.map((doc) => renderDocRow(doc, 0, true, 'starred'))}
              </div>
            )}
          </div>
        )}

        {rootDocs.map((doc) => renderDocRow(doc, 0, true))}
        {folderTree.map((node) => renderFolderNode(node))}

        {filteredDocs.length === 0 && (
          <div className="sidebar-empty-state">
            <span>No matching documents.</span>
            {(filter !== 'all' || selectedTag || searchQuery) && (
              <button
                className="text-link-btn"
                onClick={() => {
                  setFilter('all');
                  setSelectedTag(null);
                  setSearchQuery('');
                }}
              >
                Reset filters
              </button>
            )}
          </div>
        )}

        {bgContextMenu && (
          <div
            ref={bgMenuRef}
            className="sidebar-bg-menu"
            role="menu"
            aria-label="Library actions"
            style={{ left: bgContextMenu.x, top: bgContextMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="doc-menu-item"
              role="menuitem"
              onClick={() => {
                setBgContextMenu(null);
                onCreateDoc('markdown');
              }}
            >
              <FileText size={12} strokeWidth={1.5} />
              <span>New Prose (.md)</span>
            </button>
            <button
              className="doc-menu-item"
              role="menuitem"
              onClick={() => {
                setBgContextMenu(null);
                onCreateDoc('fountain');
              }}
            >
              <Clapperboard size={12} strokeWidth={1.5} />
              <span>New Script (.fountain)</span>
            </button>
            <button
              className="doc-menu-item"
              role="menuitem"
              onClick={() => {
                setBgContextMenu(null);
                onCreateDoc('av');
              }}
            >
              <Mic size={12} strokeWidth={1.5} />
              <span>New AV Script (.av.md)</span>
            </button>
            <div className="doc-menu-divider" />
            <button
              className="doc-menu-item"
              role="menuitem"
              onClick={() => {
                setBgContextMenu(null);
                setCreatingFolder(true);
              }}
            >
              <FolderPlus size={12} strokeWidth={1.5} />
              <span>New Folder…</span>
            </button>
            {allFolderPaths.length > 0 && (
              <button
                className="doc-menu-item"
                role="menuitem"
                onClick={() => {
                  setBgContextMenu(null);
                  if (hasAnyExpandedFolder) collapseAllFolders();
                  else expandAllFolders();
                }}
              >
                {hasAnyExpandedFolder ? (
                  <ChevronRight size={12} strokeWidth={1.5} />
                ) : (
                  <ChevronDown size={12} strokeWidth={1.5} />
                )}
                <span>{hasAnyExpandedFolder ? 'Collapse All Folders' : 'Expand All Folders'}</span>
              </button>
            )}
            {runtimeMode === 'tauri' && (
              <>
                <div className="doc-menu-divider" />
                <button
                  className="doc-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setBgContextMenu(null);
                    handleRevealPath();
                  }}
                >
                  <ExternalLink size={12} strokeWidth={1.5} />
                  <span>{revealLabel}</span>
                </button>
                <button
                  className="doc-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setBgContextMenu(null);
                    handleCopyAbsolutePath();
                  }}
                >
                  <Copy size={12} strokeWidth={1.5} />
                  <span>Copy Workspace Path</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="sidebar-footer">
        {(onOpenDailyNote || onOpenVaultTasks || onToggleScratchpad) && (
          <div className="sidebar-quick-strip" role="toolbar" aria-label="Quick Note Tools">
            {onOpenDailyNote && (
              <button
                id="btn-sidebar-daily"
                type="button"
                className="sidebar-quick-btn"
                onClick={onOpenDailyNote}
                title={scTip("Open Today's Daily Note", 'daily-note')}
              >
                <Calendar size={11} strokeWidth={1.6} />
                <span>Today</span>
              </button>
            )}
            {onOpenVaultTasks && (
              <button
                id="btn-sidebar-tasks"
                type="button"
                className="sidebar-quick-btn"
                onClick={onOpenVaultTasks}
                title={scTip('Tasks Across Notes', 'vault-tasks')}
              >
                <CheckSquare size={11} strokeWidth={1.6} />
                <span>Tasks</span>
              </button>
            )}
            {onToggleScratchpad && (
              <button
                id="btn-sidebar-scratchpad"
                type="button"
                className={`sidebar-quick-btn ${scratchpadOpen ? 'is-active' : ''}`}
                onClick={onToggleScratchpad}
                title={scTip('Toggle Persistent Scratchpad', 'toggle-scratchpad')}
                aria-pressed={scratchpadOpen}
              >
                <NotebookPen size={11} strokeWidth={1.6} />
                <span>Pad</span>
              </button>
            )}
          </div>
        )}
        <div className="new-doc-bar">
          <button
            id="btn-new-md"
            className="new-doc-btn"
            onClick={() => onCreateDoc('markdown', activeDoc?.folder || undefined)}
            title={scTip('New Markdown Prose (.md)', 'new-document')}
          >
            <FileText size={11} strokeWidth={1.5} />
            <span>Prose</span>
          </button>
          <button
            id="btn-new-fountain"
            className="new-doc-btn"
            onClick={() =>
              onCreateDoc(
                'fountain',
                activeDoc?.kind === 'fountain' && activeDoc.folder ? activeDoc.folder : 'Scripts'
              )
            }
            title="New Fountain Screenplay (.fountain)"
          >
            <Clapperboard size={11} strokeWidth={1.5} />
            <span>Script</span>
          </button>
          <button
            id="btn-new-av"
            className="new-doc-btn"
            onClick={() =>
              onCreateDoc(
                'av',
                activeDoc?.kind === 'av' && activeDoc.folder ? activeDoc.folder : 'Scripts'
              )
            }
            title="New Spoken AV Video Script (.av.md)"
          >
            <Mic size={11} strokeWidth={1.5} />
            <span>AV</span>
          </button>
        </div>

        {/* Quiet project totals + Trash link */}
        <div className="sidebar-footer-meta">
          <span className="sidebar-word-total" title="Total project words (excluding Material documents)">
            {projectWordCount.toLocaleString()} words
          </span>
          {trashCount > 0 && (
            <button
              className="sidebar-trash-link"
              onClick={onOpenTrash}
              title="View and restore trashed documents"
            >
              <Archive size={11} strokeWidth={1.5} />
              <span>Trash ({trashCount})</span>
            </button>
          )}
        </div>

        {/* Whisper-quiet Git Repo Badge + quick commit popover */}
        {gitStatus?.isRepo && (
          <div className="sidebar-git-anchor" ref={gitRef}>
            <button
              className={`sidebar-git-badge ${gitStatus.dirtyCount > 0 ? 'is-dirty' : ''}`}
              onClick={() => setGitPopoverOpen((v) => !v)}
              title="Git repository status — click for quick commit"
              aria-expanded={gitPopoverOpen}
            >
              <GitBranch size={11} strokeWidth={1.6} />
              <span className="sidebar-git-branch">{gitStatus.branch || 'main'}</span>
              <span className="sidebar-git-sep">·</span>
              <span className="sidebar-git-dirty">
                {gitStatus.dirtyCount > 0 ? `${gitStatus.dirtyCount} modified` : 'clean'}
              </span>
            </button>

            {gitPopoverOpen && (
              <div className="sidebar-git-popover" role="dialog" aria-label="Quick Git Commit">
                <div className="panel-label-row">
                  <span className="panel-label">Git · {gitStatus.branch || 'main'}</span>
                  <button
                    className="mini-action"
                    onClick={() => setGitPopoverOpen(false)}
                    aria-label="Close Git popover"
                  >
                    <X size={11} />
                  </button>
                </div>

                {gitStatus.changedFiles && gitStatus.changedFiles.length > 0 ? (
                  <div className="sidebar-git-files">
                    {gitStatus.changedFiles.slice(0, 6).map((f) => (
                      <div key={f} className="sidebar-git-file" title={f}>
                        {f}
                      </div>
                    ))}
                    {gitStatus.changedFiles.length > 6 && (
                      <div className="sidebar-git-more">
                        +{gitStatus.changedFiles.length - 6} more
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="sidebar-git-clean">Working tree clean.</div>
                )}

                {onGitCommit && gitStatus.dirtyCount > 0 && (
                  <form onSubmit={handleGitCommitSubmit} className="sidebar-git-form">
                    <input
                      className="studio-input"
                      placeholder="Commit message…"
                      value={gitCommitMsg}
                      onChange={(e) => setGitCommitMsg(e.target.value)}
                      disabled={gitCommitting}
                    />
                    <button
                      type="submit"
                      className="primary-btn sidebar-git-commit-btn"
                      disabled={gitCommitting || !gitCommitMsg.trim()}
                    >
                      {gitCommitting ? 'Committing…' : 'Commit'}
                    </button>
                  </form>
                )}

                {gitFeedback && <div className="sidebar-git-feedback">{gitFeedback}</div>}
              </div>
            )}
          </div>
        )}

        {showBrowserHint && runtimeMode === 'browser' && (
          <div className="sidebar-browser-hint">
            <span>
              Browser preview stores drafts locally. Open the Cadence desktop app to switch local disk folders.
            </span>
            <button
              className="mini-action"
              onClick={() => setShowBrowserHint(false)}
              aria-label="Dismiss notice"
            >
              <X size={11} />
            </button>
          </div>
        )}

        {updateBanner && (
          <button
            id="btn-sidebar-update"
            type="button"
            className="sidebar-update-pill"
            disabled={updateBanner.installing}
            onClick={updateBanner.onInstall}
            title={`Download signed Cadence v${updateBanner.version} and restart`}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <span className="sidebar-update-pill-dot" aria-hidden="true" />
              <span>
                {updateBanner.installing
                  ? updateBanner.progressLabel || 'Updating…'
                  : `Update to v${updateBanner.version}`}
              </span>
            </span>
            {!updateBanner.installing && (
              <span style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>Restart</span>
            )}
          </button>
        )}

        <button
          id="btn-open-local-folder"
          className="workspace-path-pill"
          onClick={handleWorkspacePillClick}
          onContextMenu={(e) => {
            if (runtimeMode !== 'tauri') return;
            e.preventDefault();
            e.stopPropagation();
            handleRevealPath();
          }}
          title={
            runtimeMode === 'tauri'
              ? `${rootPath} — Click to switch folder · Right-click to ${revealLabel}`
              : runtimeMode === 'remote'
                ? `Connected workspace (${rootPath})`
                : 'Browser storage — desktop app required for local disk folders'
          }
        >
          <span className="workspace-path-text">{folderBasename}</span>
          <FolderOpen size={12} strokeWidth={1.5} style={{ flexShrink: 0 }} />
        </button>
      </div>
    </aside>
  );
}

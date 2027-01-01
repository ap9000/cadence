import type {
  AIProviderId,
  AIProviderSettings,
  AppPreferences,
  GitRepoStatus,
  SidecarMetadata,
  WorkspaceDocument,
} from '../types';
import {
  DEFAULT_AI_SETTINGS,
  DEFAULT_CUSTOM_CHECKS,
  DEFAULT_PREFERENCES,
  DEFAULT_SIDECAR_META,
  SEED_DOCUMENTS,
  detectDocKind,
  getFolderFromPath,
  getNameFromPath,
} from './seedWorkspace';
import {
  type ReadAssetResult,
  type TrashedEntry,
  type WorkspaceAssetResult,
  fetchRemoteWorkspace,
  isRemoteCompanionCached,
  notifyDesktopSaveToRemote,
  remoteCreateFolder,
  remoteDeleteEntry,
  remoteGitStatus,
  remoteListTrash,
  remoteReadAsset,
  remoteRenameDoc,
  remoteRestoreTrash,
  remoteSaveAsset,
  remoteSaveMeta,
  remoteWriteDoc,
} from './remoteClient';

export type { ReadAssetResult, TrashedEntry, WorkspaceAssetResult };

export interface LoadedWorkspace {
  rootPath: string;
  mode: 'tauri' | 'remote' | 'browser';
  folders: string[];
  documents: WorkspaceDocument[];
  meta: SidecarMetadata;
}

export interface SaveAiKeyResult {
  storedInKeychain: boolean;
  note?: string;
}

export interface GitCommitResult {
  ok: boolean;
  sha: string;
  summary: string;
}

export interface GitCommitEntry {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  date: string;
}

interface TauriEntry {
  path: string;
  name: string;
  isDir: boolean;
  updatedAt: string;
  size: number;
}

interface TauriSnapshot {
  root: string;
  entries: TauriEntry[];
  sidecarMeta: string | null;
}

interface BrowserTrashRecord extends TrashedEntry {
  content: string;
  childDocs?: Array<{ path: string; content: string }>;
  childFolders?: string[];
}

interface BrowserAssetRecord extends ReadAssetResult {}

const LS_DOCS = 'cadence.v1.docs';
const LS_FOLDERS = 'cadence.v1.folders';
const LS_META = 'cadence.v1.meta';
const LS_ROOT = 'cadence.v1.workspaceRoot';
const LS_AI = 'cadence.v1.aiSettings';
const LS_PREFS = 'cadence.v1.preferences';
const LS_TRASH = 'cadence.v1.trash';
const LS_ASSETS = 'cadence.v1.assets';
const LS_RECENT_WORKSPACES = 'cadence.v1.recentWorkspaces';
const SS_AI_KEY_PREFIX = 'cadence.session.aiKey.';

export const AI_KEYCHAIN_PROVIDERS: readonly AIProviderId[] = [
  'gemini',
  'anthropic',
  'openai',
  'openrouter',
  'openai-compat',
] as const;

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(typeof err === 'string' && err.trim() ? err.trim() : `Command ${cmd} failed.`);
  }
}

function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeLocalStorageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage write failures in restricted/quota-exhausted browser contexts
  }
}

function normalizeSidecarMeta(raw: Partial<SidecarMetadata> | null | undefined): SidecarMetadata {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_SIDECAR_META,
      docs: { ...DEFAULT_SIDECAR_META.docs },
      voices: [...DEFAULT_SIDECAR_META.voices],
      customChecks: [...DEFAULT_CUSTOM_CHECKS],
      smartFilters: [],
      recentWorkspaces: [],
    };
  }
  return {
    version: 1,
    docs: raw.docs && typeof raw.docs === 'object' && !Array.isArray(raw.docs) ? raw.docs : {},
    voices:
      Array.isArray(raw.voices) && raw.voices.length > 0
        ? raw.voices
        : DEFAULT_SIDECAR_META.voices,
    customChecks:
      Array.isArray(raw.customChecks) && raw.customChecks.length > 0
        ? raw.customChecks
        : DEFAULT_CUSTOM_CHECKS,
    smartFilters: Array.isArray(raw.smartFilters) ? raw.smartFilters : [],
    sessionWordBaseline:
      raw.sessionWordBaseline && typeof raw.sessionWordBaseline === 'object'
        ? raw.sessionWordBaseline
        : undefined,
    recentWorkspaces: Array.isArray(raw.recentWorkspaces) ? raw.recentWorkspaces : [],
  };
}

export function migrateDocMetaKey(
  meta: SidecarMetadata,
  oldPath: string,
  newPath: string
): SidecarMetadata {
  if (oldPath === newPath || !meta.docs[oldPath]) {
    return meta;
  }
  const nextDocs = { ...meta.docs };
  nextDocs[newPath] = nextDocs[oldPath];
  delete nextDocs[oldPath];
  return {
    ...meta,
    docs: nextDocs,
  };
}

export async function pickLocalFolder(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    directory: true,
    multiple: false,
    title: 'Open Local Writing Folder',
  });
  return typeof selected === 'string' ? selected : null;
}

export function loadRecentWorkspaces(): string[] {
  const parsed = safeJsonParse<unknown>(localStorage.getItem(LS_RECENT_WORKSPACES), []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

export function pushRecentWorkspace(path: string, limit = 8): string[] {
  const trimmed = path.trim();
  if (!trimmed) return loadRecentWorkspaces();
  const existing = loadRecentWorkspaces().filter((p) => p !== trimmed);
  const next = [trimmed, ...existing].slice(0, Math.max(1, limit));
  safeLocalStorageSet(LS_RECENT_WORKSPACES, JSON.stringify(next));
  return next;
}

export async function loadWorkspace(explicitRoot?: string): Promise<LoadedWorkspace> {
  if (isRemoteCompanionCached()) {
    const remote = await fetchRemoteWorkspace();
    return {
      ...remote,
      mode: 'remote',
    };
  }

  if (isTauriRuntime()) {
    let root = explicitRoot || localStorage.getItem(LS_ROOT) || '';
    if (!root) {
      root = await tauriInvoke<string>('get_default_workspace_path');
    }
    safeLocalStorageSet(LS_ROOT, root);
    pushRecentWorkspace(root);

    let snapshot = await tauriInvoke<TauriSnapshot>('list_workspace_files', { root });

    // Seed starter documents into a brand-new empty workspace folder
    if (snapshot.entries.length === 0) {
      for (const doc of SEED_DOCUMENTS) {
        await tauriInvoke('write_document', {
          root,
          relPath: doc.path,
          content: doc.content,
        });
      }
      await tauriInvoke('write_sidecar_meta', {
        root,
        jsonContent: JSON.stringify(DEFAULT_SIDECAR_META, null, 2),
      });
      snapshot = await tauriInvoke<TauriSnapshot>('list_workspace_files', { root });
    }

    const folders: string[] = [];
    const documents: WorkspaceDocument[] = [];

    for (const entry of snapshot.entries) {
      if (entry.isDir) {
        folders.push(entry.path);
      } else {
        const content = await tauriInvoke<string>('read_document', {
          root,
          relPath: entry.path,
        });
        documents.push({
          path: entry.path,
          name: entry.name,
          folder: getFolderFromPath(entry.path),
          kind: detectDocKind(entry.path),
          content,
          updatedAt: entry.updatedAt,
        });
      }
    }

    const parsedMeta = snapshot.sidecarMeta
      ? safeJsonParse<Partial<SidecarMetadata> | null>(snapshot.sidecarMeta, null)
      : null;
    const meta = normalizeSidecarMeta(parsedMeta);

    return {
      rootPath: root,
      mode: 'tauri',
      folders,
      documents,
      meta,
    };
  }

  // Browser local-first fallback (for Vite dev / preview without Tauri shell)
  const rawDocs = localStorage.getItem(LS_DOCS);
  const rawFolders = localStorage.getItem(LS_FOLDERS);
  const rawMeta = localStorage.getItem(LS_META);

  const parsedDocs = safeJsonParse<unknown>(rawDocs, null);
  let documents: WorkspaceDocument[];
  if (Array.isArray(parsedDocs)) {
    documents = parsedDocs as WorkspaceDocument[];
  } else {
    documents = SEED_DOCUMENTS;
    safeLocalStorageSet(LS_DOCS, JSON.stringify(documents));
  }

  const parsedFolders = safeJsonParse<unknown>(rawFolders, null);
  let folders: string[];
  if (Array.isArray(parsedFolders)) {
    folders = parsedFolders.filter((f): f is string => typeof f === 'string');
  } else {
    folders = ['Essays', 'Scripts', 'Notes'];
    safeLocalStorageSet(LS_FOLDERS, JSON.stringify(folders));
  }

  const parsedMeta = safeJsonParse<Partial<SidecarMetadata> | null>(rawMeta, null);
  let meta: SidecarMetadata;
  if (parsedMeta && typeof parsedMeta === 'object' && !Array.isArray(parsedMeta)) {
    meta = normalizeSidecarMeta(parsedMeta);
  } else {
    meta = normalizeSidecarMeta(null);
    safeLocalStorageSet(LS_META, JSON.stringify(meta));
  }

  return {
    rootPath: '~/Documents/Cadence (Local Browser Store)',
    mode: 'browser',
    folders,
    documents,
    meta,
  };
}

export async function saveDocumentContent(
  rootPath: string,
  relPath: string,
  content: string,
  allDocs: WorkspaceDocument[]
): Promise<{ queuedOffline?: boolean }> {
  if (isRemoteCompanionCached()) {
    return remoteWriteDoc(relPath, content);
  }
  if (isTauriRuntime()) {
    await tauriInvoke('write_document', { root: rootPath, relPath, content });
    void notifyDesktopSaveToRemote(relPath, content);
    return {};
  }
  const updated = allDocs.map((d) =>
    d.path === relPath ? { ...d, content, updatedAt: new Date().toISOString() } : d
  );
  safeLocalStorageSet(LS_DOCS, JSON.stringify(updated));
  return {};
}

export async function createDocumentOnDisk(
  rootPath: string,
  relPath: string,
  content: string,
  allDocs: WorkspaceDocument[],
  allFolders: string[]
): Promise<{ doc: WorkspaceDocument; folders: string[] }> {
  const folder = getFolderFromPath(relPath);
  const doc: WorkspaceDocument = {
    path: relPath,
    name: getNameFromPath(relPath),
    folder,
    kind: detectDocKind(relPath),
    content,
    updatedAt: new Date().toISOString(),
  };

  const nextFolders =
    folder && !allFolders.includes(folder) ? [...allFolders, folder].sort() : allFolders;

  if (isRemoteCompanionCached()) {
    await remoteWriteDoc(relPath, content, true);
  } else if (isTauriRuntime()) {
    await tauriInvoke('write_document', { root: rootPath, relPath, content });
    void notifyDesktopSaveToRemote(relPath, content);
  } else {
    safeLocalStorageSet(LS_DOCS, JSON.stringify([...allDocs, doc]));
    safeLocalStorageSet(LS_FOLDERS, JSON.stringify(nextFolders));
  }

  return { doc, folders: nextFolders };
}

export async function createFolderOnDisk(
  rootPath: string,
  folderPath: string,
  allFolders: string[]
): Promise<string[]> {
  const cleaned = folderPath.trim().replace(/^\/+|\/+$/g, '');
  if (!cleaned) return allFolders;
  if (isRemoteCompanionCached()) {
    await remoteCreateFolder(cleaned);
  } else if (isTauriRuntime()) {
    await tauriInvoke('create_folder', { root: rootPath, relPath: cleaned });
  }
  const next = allFolders.includes(cleaned) ? allFolders : [...allFolders, cleaned].sort();
  if (!isTauriRuntime() && !isRemoteCompanionCached()) {
    safeLocalStorageSet(LS_FOLDERS, JSON.stringify(next));
  }
  return next;
}

export async function renameDocumentOnDisk(
  rootPath: string,
  oldPath: string,
  newPath: string,
  allDocs: WorkspaceDocument[],
  meta?: SidecarMetadata
): Promise<WorkspaceDocument[]> {
  const cleanOld = oldPath.trim();
  const cleanNew = newPath.trim();
  if (!cleanOld || !cleanNew || cleanOld === cleanNew) {
    return allDocs;
  }

  if (isRemoteCompanionCached()) {
    await remoteRenameDoc(cleanOld, cleanNew);
  } else if (isTauriRuntime()) {
    await tauriInvoke('rename_entry', { root: rootPath, oldRel: cleanOld, newRel: cleanNew });
  }

  const updated = allDocs.map((d) =>
    d.path === cleanOld
      ? {
          ...d,
          path: cleanNew,
          name: getNameFromPath(cleanNew),
          folder: getFolderFromPath(cleanNew),
          kind: detectDocKind(cleanNew),
          updatedAt: new Date().toISOString(),
        }
      : d
  );

  if (!isTauriRuntime() && !isRemoteCompanionCached()) {
    safeLocalStorageSet(LS_DOCS, JSON.stringify(updated));
    const newFolder = getFolderFromPath(cleanNew);
    if (newFolder) {
      const existingFolders = safeJsonParse<unknown>(localStorage.getItem(LS_FOLDERS), []);
      const folderList = Array.isArray(existingFolders)
        ? existingFolders.filter((f): f is string => typeof f === 'string')
        : [];
      if (!folderList.includes(newFolder)) {
        safeLocalStorageSet(LS_FOLDERS, JSON.stringify([...folderList, newFolder].sort()));
      }
    }
    const storedMeta = meta
      ? migrateDocMetaKey(meta, cleanOld, cleanNew)
      : migrateDocMetaKey(
          normalizeSidecarMeta(safeJsonParse<Partial<SidecarMetadata> | null>(localStorage.getItem(LS_META), null)),
          cleanOld,
          cleanNew
        );
    safeLocalStorageSet(LS_META, JSON.stringify(storedMeta, null, 2));
  } else if (meta && meta.docs[cleanOld]) {
    // Rust `rename_entry` already migrates .cadence/meta.json on disk,
    // but if caller passed in-memory meta with unsaved keys, keep it aligned.
    const migrated = migrateDocMetaKey(meta, cleanOld, cleanNew);
    await saveSidecarMeta(rootPath, migrated).catch(() => {});
  }

  return updated;
}

function buildDuplicatePath(sourcePath: string, existingPaths: Set<string>): string {
  const folder = getFolderFromPath(sourcePath);
  const name = getNameFromPath(sourcePath);
  let ext = '.md';
  let stem = name;
  if (/\.av\.md$/i.test(name)) {
    ext = '.av.md';
    stem = name.slice(0, -6);
  } else if (/\.fountain$/i.test(name)) {
    ext = '.fountain';
    stem = name.slice(0, -9);
  } else {
    const dot = name.lastIndexOf('.');
    if (dot > 0) {
      ext = name.slice(dot);
      stem = name.slice(0, dot);
    }
  }

  let attempt = 1;
  while (attempt < 500) {
    const suffix = attempt === 1 ? ' Copy' : ` Copy ${attempt}`;
    const candidateName = `${stem}${suffix}${ext}`;
    const candidatePath = folder ? `${folder}/${candidateName}` : candidateName;
    if (!existingPaths.has(candidatePath)) {
      return candidatePath;
    }
    attempt++;
  }
  const fallbackName = `${stem} Copy ${Date.now()}${ext}`;
  return folder ? `${folder}/${fallbackName}` : fallbackName;
}

export async function duplicateDocument(
  rootPath: string,
  sourceDoc: WorkspaceDocument,
  allDocs: WorkspaceDocument[],
  allFolders: string[],
  meta?: SidecarMetadata
): Promise<{
  doc: WorkspaceDocument;
  documents: WorkspaceDocument[];
  folders: string[];
  meta?: SidecarMetadata;
}> {
  const existingPaths = new Set(allDocs.map((d) => d.path));
  const copyPath = buildDuplicatePath(sourceDoc.path, existingPaths);
  const { doc, folders } = await createDocumentOnDisk(
    rootPath,
    copyPath,
    sourceDoc.content,
    allDocs,
    allFolders
  );
  const documents = [...allDocs, doc];

  let nextMeta = meta;
  if (meta && meta.docs[sourceDoc.path]) {
    const srcMeta = meta.docs[sourceDoc.path];
    nextMeta = {
      ...meta,
      docs: {
        ...meta.docs,
        [copyPath]: {
          tags: srcMeta.tags ? [...srcMeta.tags] : undefined,
          voiceProfileId: srcMeta.voiceProfileId,
          material: srcMeta.material,
          goalWords: srcMeta.goalWords,
          targetRuntimeSec: srcMeta.targetRuntimeSec,
          characterGenders: srcMeta.characterGenders ? { ...srcMeta.characterGenders } : undefined,
        },
      },
    };
    await saveSidecarMeta(rootPath, nextMeta);
  }

  return { doc, documents, folders, meta: nextMeta };
}

function readBrowserTrash(): BrowserTrashRecord[] {
  const parsed = safeJsonParse<unknown>(localStorage.getItem(LS_TRASH), []);
  return Array.isArray(parsed) ? (parsed as BrowserTrashRecord[]) : [];
}

function writeBrowserTrash(entries: BrowserTrashRecord[]): void {
  safeLocalStorageSet(LS_TRASH, JSON.stringify(entries.slice(0, 50)));
}

export async function trashDocument(
  rootPath: string,
  relPath: string,
  allDocs: WorkspaceDocument[]
): Promise<{ documents: WorkspaceDocument[]; trashed: TrashedEntry }> {
  const targetDoc = allDocs.find((d) => d.path === relPath);
  let trashed: TrashedEntry;

  if (isRemoteCompanionCached()) {
    const remoteTrashed = await remoteDeleteEntry(relPath);
    trashed = remoteTrashed || {
      id: `remote-trash-${Date.now()}`,
      originalPath: relPath,
      name: getNameFromPath(relPath),
      isDir: false,
      deletedAt: new Date().toISOString(),
      size: targetDoc?.content.length || 0,
    };
  } else if (isTauriRuntime()) {
    trashed = await tauriInvoke<TrashedEntry>('delete_entry', { root: rootPath, relPath });
  } else {
    const record: BrowserTrashRecord = {
      id: `trash-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      originalPath: relPath,
      name: getNameFromPath(relPath),
      isDir: false,
      deletedAt: new Date().toISOString(),
      size: targetDoc?.content.length || 0,
      content: targetDoc?.content || '',
    };
    const existing = readBrowserTrash();
    writeBrowserTrash([record, ...existing]);
    trashed = {
      id: record.id,
      originalPath: record.originalPath,
      name: record.name,
      isDir: record.isDir,
      deletedAt: record.deletedAt,
      size: record.size,
    };
  }

  const remaining = allDocs.filter((d) => d.path !== relPath);
  if (!isTauriRuntime() && !isRemoteCompanionCached()) {
    safeLocalStorageSet(LS_DOCS, JSON.stringify(remaining));
  }

  return { documents: remaining, trashed };
}

export async function deleteDocumentOnDisk(
  rootPath: string,
  relPath: string,
  allDocs: WorkspaceDocument[]
): Promise<WorkspaceDocument[]> {
  const { documents } = await trashDocument(rootPath, relPath, allDocs);
  return documents;
}

export async function renameFolderOnDisk(
  rootPath: string,
  oldFolder: string,
  newFolder: string,
  allDocs: WorkspaceDocument[],
  allFolders: string[],
  meta?: SidecarMetadata
): Promise<{ documents: WorkspaceDocument[]; folders: string[]; meta?: SidecarMetadata }> {
  const cleanOld = oldFolder.trim().replace(/^\/+|\/+$/g, '');
  const cleanNew = newFolder.trim().replace(/^\/+|\/+$/g, '');
  if (!cleanOld || !cleanNew || cleanOld === cleanNew) {
    return { documents: allDocs, folders: allFolders, meta };
  }
  if (cleanNew.startsWith(`${cleanOld}/`)) {
    throw new Error('Cannot move a folder inside itself.');
  }
  const conflict = allFolders.some(
    (f) => f === cleanNew && !f.toLowerCase().startsWith(`${cleanOld.toLowerCase()}/`)
  );
  if (conflict && cleanOld.toLowerCase() !== cleanNew.toLowerCase()) {
    throw new Error(`A folder named "${cleanNew}" already exists.`);
  }

  if (isRemoteCompanionCached()) {
    await remoteRenameDoc(cleanOld, cleanNew);
  } else if (isTauriRuntime()) {
    await tauriInvoke('rename_entry', { root: rootPath, oldRel: cleanOld, newRel: cleanNew });
  }

  const prefix = `${cleanOld}/`;
  const remapPath = (p: string): string => {
    if (p === cleanOld) return cleanNew;
    if (p.startsWith(prefix)) return `${cleanNew}/${p.slice(prefix.length)}`;
    return p;
  };

  const documents = allDocs.map((d) => {
    if (!d.path.startsWith(prefix)) return d;
    const nextPath = remapPath(d.path);
    return {
      ...d,
      path: nextPath,
      name: getNameFromPath(nextPath),
      folder: getFolderFromPath(nextPath),
      updatedAt: new Date().toISOString(),
    };
  });

  const folderSet = new Set<string>(allFolders.map(remapPath));
  folderSet.add(cleanNew);
  const folders = Array.from(folderSet).sort();

  let nextMeta = meta;
  if (meta) {
    let changed = false;
    const nextDocsMeta: SidecarMetadata['docs'] = {};
    for (const [k, v] of Object.entries(meta.docs)) {
      const remapped = remapPath(k);
      if (remapped !== k) changed = true;
      nextDocsMeta[remapped] = v;
    }
    if (changed) {
      nextMeta = { ...meta, docs: nextDocsMeta };
    }
  }

  if (!isTauriRuntime() && !isRemoteCompanionCached()) {
    safeLocalStorageSet(LS_DOCS, JSON.stringify(documents));
    safeLocalStorageSet(LS_FOLDERS, JSON.stringify(folders));
    if (nextMeta) {
      safeLocalStorageSet(LS_META, JSON.stringify(nextMeta, null, 2));
    }
  } else if (nextMeta && nextMeta !== meta) {
    await saveSidecarMeta(rootPath, nextMeta).catch(() => {});
  }

  return { documents, folders, meta: nextMeta };
}

export async function trashFolderOnDisk(
  rootPath: string,
  folderPath: string,
  allDocs: WorkspaceDocument[],
  allFolders: string[]
): Promise<{ documents: WorkspaceDocument[]; folders: string[]; trashed: TrashedEntry }> {
  const cleanFolder = folderPath.trim().replace(/^\/+|\/+$/g, '');
  const prefix = `${cleanFolder}/`;
  const matchingDocs = allDocs.filter((d) => d.path.startsWith(prefix));
  const matchingFolders = allFolders.filter((f) => f === cleanFolder || f.startsWith(prefix));
  const totalBytes = matchingDocs.reduce((sum, d) => sum + d.content.length, 0);

  let trashed: TrashedEntry;

  if (isRemoteCompanionCached()) {
    const remoteTrashed = await remoteDeleteEntry(cleanFolder);
    trashed = remoteTrashed || {
      id: `remote-trash-${Date.now()}`,
      originalPath: cleanFolder,
      name: getNameFromPath(cleanFolder),
      isDir: true,
      deletedAt: new Date().toISOString(),
      size: totalBytes,
    };
  } else if (isTauriRuntime()) {
    trashed = await tauriInvoke<TrashedEntry>('delete_entry', {
      root: rootPath,
      relPath: cleanFolder,
    });
  } else {
    const record: BrowserTrashRecord = {
      id: `trash-dir-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      originalPath: cleanFolder,
      name: getNameFromPath(cleanFolder),
      isDir: true,
      deletedAt: new Date().toISOString(),
      size: totalBytes,
      content: '',
      childDocs: matchingDocs.map((d) => ({ path: d.path, content: d.content })),
      childFolders: matchingFolders,
    };
    const existing = readBrowserTrash();
    writeBrowserTrash([record, ...existing]);
    trashed = {
      id: record.id,
      originalPath: record.originalPath,
      name: record.name,
      isDir: true,
      deletedAt: record.deletedAt,
      size: record.size,
    };
  }

  const remainingDocs = allDocs.filter((d) => !d.path.startsWith(prefix));
  const remainingFolders = allFolders.filter((f) => f !== cleanFolder && !f.startsWith(prefix));

  if (!isTauriRuntime() && !isRemoteCompanionCached()) {
    safeLocalStorageSet(LS_DOCS, JSON.stringify(remainingDocs));
    safeLocalStorageSet(LS_FOLDERS, JSON.stringify(remainingFolders));
  }

  return { documents: remainingDocs, folders: remainingFolders, trashed };
}

export async function listTrash(rootPath: string): Promise<TrashedEntry[]> {
  if (isRemoteCompanionCached()) {
    return remoteListTrash();
  }
  if (isTauriRuntime()) {
    const entries = await tauriInvoke<TrashedEntry[]>('list_trash', { root: rootPath });
    return Array.isArray(entries) ? entries : [];
  }
  return readBrowserTrash().map(
    ({ content: _content, childDocs: _cd, childFolders: _cf, ...entry }) => entry
  );
}

export async function restoreTrashedEntry(
  rootPath: string,
  trashId: string,
  targetRelPath?: string
): Promise<string> {
  if (isRemoteCompanionCached()) {
    return remoteRestoreTrash(trashId, targetRelPath);
  }
  if (isTauriRuntime()) {
    return tauriInvoke<string>('restore_trashed_entry', {
      root: rootPath,
      trashId,
      targetRelPath: targetRelPath || null,
    });
  }

  const trash = readBrowserTrash();
  const idx = trash.findIndex((t) => t.id === trashId);
  if (idx === -1) {
    throw new Error('Trashed item not found.');
  }
  const item = trash[idx];
  const restoredPath = (targetRelPath || item.originalPath).trim();
  const docs = safeJsonParse<WorkspaceDocument[]>(localStorage.getItem(LS_DOCS), []);
  const existingDocs = Array.isArray(docs) ? docs : [];

  if (item.isDir) {
    const existingFolders = safeJsonParse<string[]>(localStorage.getItem(LS_FOLDERS), []);
    const folderSet = new Set<string>(Array.isArray(existingFolders) ? existingFolders : []);
    folderSet.add(restoredPath);
    for (const f of item.childFolders || []) {
      folderSet.add(f);
    }
    const restoredDocs: WorkspaceDocument[] = (item.childDocs || []).map((cd) => ({
      path: cd.path,
      name: getNameFromPath(cd.path),
      folder: getFolderFromPath(cd.path),
      kind: detectDocKind(cd.path),
      content: cd.content,
      updatedAt: new Date().toISOString(),
    }));
    const restoredSet = new Set(restoredDocs.map((d) => d.path));
    const mergedDocs = [
      ...existingDocs.filter((d) => !restoredSet.has(d.path)),
      ...restoredDocs,
    ];
    safeLocalStorageSet(LS_DOCS, JSON.stringify(mergedDocs));
    safeLocalStorageSet(LS_FOLDERS, JSON.stringify(Array.from(folderSet).sort()));
    writeBrowserTrash(trash.filter((t) => t.id !== trashId));
    return restoredPath;
  }

  const filtered = existingDocs.filter((d) => d.path !== restoredPath);
  const restoredDoc: WorkspaceDocument = {
    path: restoredPath,
    name: getNameFromPath(restoredPath),
    folder: getFolderFromPath(restoredPath),
    kind: detectDocKind(restoredPath),
    content: item.content,
    updatedAt: new Date().toISOString(),
  };
  safeLocalStorageSet(LS_DOCS, JSON.stringify([...filtered, restoredDoc]));
  writeBrowserTrash(trash.filter((t) => t.id !== trashId));
  return restoredPath;
}

function guessMimeType(relPath: string): string {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  return 'application/octet-stream';
}

export async function saveWorkspaceAsset(
  rootPath: string,
  relPath: string,
  dataBase64: string
): Promise<WorkspaceAssetResult> {
  const normalizedRel = relPath.startsWith('assets/') ? relPath : `assets/${relPath.replace(/^\/+/, '')}`;
  if (isRemoteCompanionCached()) {
    return remoteSaveAsset(normalizedRel, dataBase64);
  }
  if (isTauriRuntime()) {
    return tauriInvoke<WorkspaceAssetResult>('save_workspace_asset', {
      root: rootPath,
      relPath: normalizedRel,
      dataBase64,
    });
  }

  const cleanBase64 = dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
  const mimeType = guessMimeType(normalizedRel);
  const size = Math.floor((cleanBase64.length * 3) / 4);
  const assets = safeJsonParse<Record<string, BrowserAssetRecord>>(
    localStorage.getItem(LS_ASSETS),
    {}
  );
  assets[normalizedRel] = {
    relPath: normalizedRel,
    mimeType,
    dataBase64: cleanBase64,
    dataUrl: `data:${mimeType};base64,${cleanBase64}`,
    size,
  };
  safeLocalStorageSet(LS_ASSETS, JSON.stringify(assets));
  return { relPath: normalizedRel, mimeType, size };
}

export async function readWorkspaceAsset(
  rootPath: string,
  relPath: string
): Promise<ReadAssetResult> {
  if (isRemoteCompanionCached()) {
    return remoteReadAsset(relPath);
  }
  if (isTauriRuntime()) {
    return tauriInvoke<ReadAssetResult>('read_workspace_asset', {
      root: rootPath,
      relPath,
    });
  }
  const assets = safeJsonParse<Record<string, BrowserAssetRecord>>(
    localStorage.getItem(LS_ASSETS),
    {}
  );
  const found = assets[relPath];
  if (!found) {
    throw new Error(`Workspace asset not found: ${relPath}`);
  }
  return found;
}

export async function saveSidecarMeta(rootPath: string, meta: SidecarMetadata): Promise<void> {
  const json = JSON.stringify(meta, null, 2);
  if (isRemoteCompanionCached()) {
    await remoteSaveMeta(json);
  } else if (isTauriRuntime()) {
    await tauriInvoke('write_sidecar_meta', { root: rootPath, jsonContent: json });
  } else {
    safeLocalStorageSet(LS_META, json);
  }
}

// ================= OS KEYCHAIN AI SECRETS & AI SETTINGS =================

function readBrowserSessionAiKey(provider: AIProviderId): string {
  try {
    return sessionStorage.getItem(`${SS_AI_KEY_PREFIX}${provider}`) || '';
  } catch {
    return '';
  }
}

function writeBrowserSessionAiKey(provider: AIProviderId, apiKey: string): void {
  try {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      sessionStorage.removeItem(`${SS_AI_KEY_PREFIX}${provider}`);
    } else {
      sessionStorage.setItem(`${SS_AI_KEY_PREFIX}${provider}`, trimmed);
    }
  } catch {
    // Ignore restricted sessionStorage
  }
}

export async function saveAiApiKey(
  provider: AIProviderId,
  apiKey: string
): Promise<SaveAiKeyResult> {
  const trimmed = apiKey.trim();
  if (isTauriRuntime()) {
    await tauriInvoke<void>('save_ai_api_key', { provider, apiKey: trimmed });
    return { storedInKeychain: true };
  }
  writeBrowserSessionAiKey(provider, trimmed);
  // Also keep in localStorage AI settings for browser-only dev persistence
  const current = loadAISettings();
  const nextKeys = { ...current.keys, [provider]: trimmed };
  const nextStatus = { ...(current.keychainStatus || {}), [provider]: Boolean(trimmed) };
  safeLocalStorageSet(
    LS_AI,
    JSON.stringify({ ...current, keys: nextKeys, keychainStatus: nextStatus })
  );
  return {
    storedInKeychain: false,
    note: 'Saved in browser session/local storage. Launch the Cadence desktop app to store API keys in your OS Keychain.',
  };
}

export async function deleteAiApiKey(provider: AIProviderId): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke<void>('delete_ai_api_key', { provider });
    const current = loadAISettings();
    const nextStatus = { ...(current.keychainStatus || {}), [provider]: false };
    const nextKeys = { ...current.keys, [provider]: '' };
    safeLocalStorageSet(
      LS_AI,
      JSON.stringify({
        ...current,
        keys: stripByokKeys(nextKeys),
        keychainStatus: nextStatus,
      })
    );
    return;
  }
  writeBrowserSessionAiKey(provider, '');
  const current = loadAISettings();
  const nextKeys = { ...current.keys, [provider]: '' };
  const nextStatus = { ...(current.keychainStatus || {}), [provider]: false };
  safeLocalStorageSet(
    LS_AI,
    JSON.stringify({ ...current, keys: nextKeys, keychainStatus: nextStatus })
  );
}

export async function hasAiApiKey(provider: AIProviderId): Promise<boolean> {
  if (isTauriRuntime()) {
    return tauriInvoke<boolean>('has_ai_api_key', { provider });
  }
  const status = await listAiKeyStatus();
  return Boolean(status[provider]);
}

export async function listAiKeyStatus(): Promise<Partial<Record<AIProviderId, boolean>>> {
  if (isTauriRuntime()) {
    const raw = await tauriInvoke<Record<string, boolean>>('list_ai_key_status');
    const out: Partial<Record<AIProviderId, boolean>> = {};
    for (const provider of AI_KEYCHAIN_PROVIDERS) {
      out[provider] = Boolean(raw[provider]);
    }
    return out;
  }
  const current = loadAISettings();
  const out: Partial<Record<AIProviderId, boolean>> = {};
  for (const provider of AI_KEYCHAIN_PROVIDERS) {
    const val = readBrowserSessionAiKey(provider) || (current.keys[provider] || '').trim();
    out[provider] = Boolean(val);
  }
  return out;
}

function stripByokKeys(
  keys: Partial<Record<AIProviderId, string>>
): Partial<Record<AIProviderId, string>> {
  const sanitized: Partial<Record<AIProviderId, string>> = { ...keys };
  for (const provider of AI_KEYCHAIN_PROVIDERS) {
    sanitized[provider] = '';
  }
  return sanitized;
}

export function loadAISettings(): AIProviderSettings {
  try {
    const raw = localStorage.getItem(LS_AI);
    if (!raw) return DEFAULT_AI_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AIProviderSettings>;
    const mergedKeys: Partial<Record<AIProviderId, string>> = {
      ...DEFAULT_AI_SETTINGS.keys,
      ...(parsed.keys || {}),
    };
    const mergedStatus: Partial<Record<AIProviderId, boolean>> = {
      ...(parsed.keychainStatus || {}),
    };

    if (isTauriRuntime()) {
      // One-time migration: if legacy plaintext keys exist in localStorage, move to OS Keychain and strip!
      let migratedLegacy = false;
      for (const provider of AI_KEYCHAIN_PROVIDERS) {
        const legacyVal = (mergedKeys[provider] || '').trim();
        if (legacyVal && legacyVal !== '__keychain__') {
          migratedLegacy = true;
          mergedStatus[provider] = true;
          void tauriInvoke<void>('save_ai_api_key', { provider, apiKey: legacyVal }).catch(() => {});
          mergedKeys[provider] = '';
        }
      }
      if (migratedLegacy) {
        safeLocalStorageSet(
          LS_AI,
          JSON.stringify({
            ...parsed,
            keys: stripByokKeys(mergedKeys),
            keychainStatus: mergedStatus,
          })
        );
      }
    } else {
      // Browser mode: hydrate from sessionStorage if available
      for (const provider of AI_KEYCHAIN_PROVIDERS) {
        const sessionVal = readBrowserSessionAiKey(provider);
        if (sessionVal && !mergedKeys[provider]) {
          mergedKeys[provider] = sessionVal;
        }
        if ((mergedKeys[provider] || '').trim()) {
          mergedStatus[provider] = true;
        }
      }
    }

    return {
      activeProvider: parsed.activeProvider || DEFAULT_AI_SETTINGS.activeProvider,
      keys: mergedKeys,
      models: { ...DEFAULT_AI_SETTINGS.models, ...(parsed.models || {}) },
      temperature:
        typeof parsed.temperature === 'number'
          ? parsed.temperature
          : DEFAULT_AI_SETTINGS.temperature,
      cliPaths: { ...(parsed.cliPaths || {}) },
      localEndpoints: {
        ...DEFAULT_AI_SETTINGS.localEndpoints,
        ...(parsed.localEndpoints || {}),
      },
      openrouterConnected: Boolean(parsed.openrouterConnected),
      openrouterLabel: parsed.openrouterLabel,
      customBaseUrl: parsed.customBaseUrl ?? DEFAULT_AI_SETTINGS.customBaseUrl,
      customModel: parsed.customModel ?? DEFAULT_AI_SETTINGS.customModel,
      keychainStatus: mergedStatus,
    };
  } catch {
    return DEFAULT_AI_SETTINGS;
  }
}

/**
 * Persists AI provider settings. In Tauri desktop mode, any non-empty BYOK API keys
 * (`gemini`, `anthropic`, `openai`, `openrouter`, `openai-compat`) are persisted via
 * Rust OS Keychain (`save_ai_api_key`) and STRIPPED from `localStorage`.
 */
export async function saveAIProviderSettings(
  settings: AIProviderSettings
): Promise<AIProviderSettings> {
  if (isTauriRuntime()) {
    const nextStatus: Partial<Record<AIProviderId, boolean>> = {
      ...(settings.keychainStatus || {}),
    };
    for (const provider of AI_KEYCHAIN_PROVIDERS) {
      const rawKey = (settings.keys[provider] || '').trim();
      if (rawKey && rawKey !== '__keychain__') {
        await tauriInvoke<void>('save_ai_api_key', { provider, apiKey: rawKey });
        nextStatus[provider] = true;
      }
    }
    const sanitized: AIProviderSettings = {
      ...settings,
      keys: stripByokKeys(settings.keys),
      keychainStatus: nextStatus,
    };
    safeLocalStorageSet(LS_AI, JSON.stringify(sanitized));
    return sanitized;
  }

  // Browser fallback: store keys in sessionStorage and localStorage
  const nextStatus: Partial<Record<AIProviderId, boolean>> = {
    ...(settings.keychainStatus || {}),
  };
  for (const provider of AI_KEYCHAIN_PROVIDERS) {
    const rawKey = (settings.keys[provider] || '').trim();
    writeBrowserSessionAiKey(provider, rawKey);
    nextStatus[provider] = Boolean(rawKey);
  }
  const nextSettings: AIProviderSettings = {
    ...settings,
    keychainStatus: nextStatus,
  };
  safeLocalStorageSet(LS_AI, JSON.stringify(nextSettings));
  return nextSettings;
}

/**
 * Backwards-compatible synchronous wrapper for `saveAIProviderSettings`.
 * Immediately strips BYOK API keys from `localStorage` in Tauri desktop mode
 * while persisting any newly provided keys into OS Keychain.
 */
export function saveAISettings(settings: AIProviderSettings): void {
  if (isTauriRuntime()) {
    const nextStatus: Partial<Record<AIProviderId, boolean>> = {
      ...(settings.keychainStatus || {}),
    };
    for (const provider of AI_KEYCHAIN_PROVIDERS) {
      const rawKey = (settings.keys[provider] || '').trim();
      if (rawKey && rawKey !== '__keychain__') {
        nextStatus[provider] = true;
        void tauriInvoke<void>('save_ai_api_key', { provider, apiKey: rawKey }).catch(() => {});
      }
    }
    const sanitized: AIProviderSettings = {
      ...settings,
      keys: stripByokKeys(settings.keys),
      keychainStatus: nextStatus,
    };
    safeLocalStorageSet(LS_AI, JSON.stringify(sanitized));
    return;
  }

  void saveAIProviderSettings(settings);
}

// ================= PREFERENCES =================

export function loadPreferences(): AppPreferences {
  try {
    const raw = localStorage.getItem(LS_PREFS);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<AppPreferences> & {
      theme?: string;
      whisperDefaultApplied?: boolean;
      bearDefaultApplied?: boolean;
      authorshipDefaultApplied?: boolean;
    };
    const themeMap: Record<string, AppPreferences['theme']> = {
      paper: 'paper',
      light: 'light',
      daylight: 'light',
      sepia: 'sepia',
      sage: 'sage',
      'rose-dawn': 'rose-dawn',
      graphite: 'graphite',
      ink: 'graphite',
      midnight: 'midnight',
      nord: 'nord',
      forest: 'forest',
      espresso: 'espresso',
    };
    const migratedTheme = parsed.theme
      ? themeMap[parsed.theme] || 'paper'
      : DEFAULT_PREFERENCES.theme;
    // One-time upgrade so users get Bear-style Live Preview (clean hidden syntax) by default.
    // Users can still toggle Raw Source anytime via Cmd+/ or the Aa menu.
    const showMarkdownSyntax = parsed.bearDefaultApplied
      ? Boolean(parsed.showMarkdownSyntax)
      : false;
    // One-time upgrade so authorship gutter marks are opt-in (off by default).
    const showAuthorship = parsed.authorshipDefaultApplied
      ? Boolean(parsed.showAuthorship)
      : false;
    const next: AppPreferences = {
      ...DEFAULT_PREFERENCES,
      ...parsed,
      theme: migratedTheme,
      showMarkdownSyntax,
      showAuthorship,
      posToggles: {
        ...DEFAULT_PREFERENCES.posToggles!,
        ...(parsed.posToggles || {}),
      },
    };
    if (!parsed.bearDefaultApplied || !parsed.authorshipDefaultApplied) {
      savePreferences(next);
    }
    return next;
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(prefs: AppPreferences): void {
  safeLocalStorageSet(
    LS_PREFS,
    JSON.stringify({
      ...prefs,
      whisperDefaultApplied: true,
      bearDefaultApplied: true,
      authorshipDefaultApplied: true,
    })
  );
}

// ================= LOCAL GIT WRAPPERS =================

export async function getGitWorkspaceStatus(
  rootPath: string
): Promise<GitRepoStatus & { gitAvailable?: boolean }> {
  if (isRemoteCompanionCached()) {
    return remoteGitStatus();
  }
  if (!isTauriRuntime()) {
    return {
      isRepo: false,
      dirtyCount: 0,
      ahead: 0,
      behind: 0,
      changedFiles: [],
      gitAvailable: false,
    };
  }
  return tauriInvoke<GitRepoStatus & { gitAvailable?: boolean }>('git_workspace_status', {
    root: rootPath,
  });
}

export async function gitCommitWorkspace(
  rootPath: string,
  message: string,
  paths?: string[]
): Promise<GitCommitResult> {
  if (!isTauriRuntime()) {
    throw new Error('Local Git commits run natively in the Cadence desktop app.');
  }
  return tauriInvoke<GitCommitResult>('git_commit_workspace', {
    root: rootPath,
    message,
    paths: paths && paths.length > 0 ? paths : null,
  });
}

export async function gitFileHistory(
  rootPath: string,
  relPath: string,
  limit = 25
): Promise<GitCommitEntry[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  const entries = await tauriInvoke<GitCommitEntry[]>('git_file_history', {
    root: rootPath,
    relPath,
    limit,
  });
  return Array.isArray(entries) ? entries : [];
}

export async function gitShowFile(
  rootPath: string,
  relPath: string,
  commitSha: string
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Viewing Git file revisions runs natively in the Cadence desktop app.');
  }
  return tauriInvoke<string>('git_show_file', {
    root: rootPath,
    relPath,
    commitSha,
  });
}

// ================= WINDOW SECURITY HELPER =================

export async function setWindowContentProtected(protectedFlag: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>('set_window_content_protected', {
    protected: protectedFlag,
  }).catch(() => {});
}

export async function revealInFileManager(rootPath: string, relPath?: string): Promise<void> {
  if (!isTauriRuntime() || !rootPath) return;
  await tauriInvoke<void>('reveal_in_file_manager', {
    root: rootPath,
    relPath: relPath && relPath.trim() ? relPath.trim() : null,
  });
}

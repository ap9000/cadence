import type {
  AIProviderSettings,
  AppPreferences,
  SidecarMetadata,
  WorkspaceDocument,
} from '../types';
import {
  DEFAULT_AI_SETTINGS,
  DEFAULT_PREFERENCES,
  DEFAULT_SIDECAR_META,
  SEED_DOCUMENTS,
  detectDocKind,
  getFolderFromPath,
  getNameFromPath,
} from './seedWorkspace';

import {
  fetchRemoteWorkspace,
  isRemoteCompanionCached,
  notifyDesktopSaveToRemote,
  remoteCreateFolder,
  remoteDeleteEntry,
  remoteSaveMeta,
  remoteWriteDoc,
} from './remoteClient';

export interface LoadedWorkspace {
  rootPath: string;
  mode: 'tauri' | 'remote' | 'browser';
  folders: string[];
  documents: WorkspaceDocument[];
  meta: SidecarMetadata;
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

const LS_DOCS = 'cadence.v1.docs';
const LS_FOLDERS = 'cadence.v1.folders';
const LS_META = 'cadence.v1.meta';
const LS_ROOT = 'cadence.v1.workspaceRoot';
const LS_AI = 'cadence.v1.aiSettings';
const LS_PREFS = 'cadence.v1.preferences';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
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
    localStorage.setItem(LS_ROOT, root);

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

    let meta: SidecarMetadata = DEFAULT_SIDECAR_META;
    if (snapshot.sidecarMeta) {
      try {
        const parsed = JSON.parse(snapshot.sidecarMeta) as SidecarMetadata;
        meta = {
          version: 1,
          docs: parsed.docs || {},
          voices: parsed.voices?.length ? parsed.voices : DEFAULT_SIDECAR_META.voices,
        };
      } catch {
        meta = DEFAULT_SIDECAR_META;
      }
    }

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

  let documents: WorkspaceDocument[];
  let folders: string[];
  let meta: SidecarMetadata;

  if (rawDocs) {
    documents = JSON.parse(rawDocs) as WorkspaceDocument[];
  } else {
    documents = SEED_DOCUMENTS;
    localStorage.setItem(LS_DOCS, JSON.stringify(documents));
  }

  if (rawFolders) {
    folders = JSON.parse(rawFolders) as string[];
  } else {
    folders = ['Essays', 'Scripts', 'Notes'];
    localStorage.setItem(LS_FOLDERS, JSON.stringify(folders));
  }

  if (rawMeta) {
    meta = JSON.parse(rawMeta) as SidecarMetadata;
  } else {
    meta = DEFAULT_SIDECAR_META;
    localStorage.setItem(LS_META, JSON.stringify(meta));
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
  localStorage.setItem(LS_DOCS, JSON.stringify(updated));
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

  const nextFolders = folder && !allFolders.includes(folder) ? [...allFolders, folder].sort() : allFolders;

  if (isRemoteCompanionCached()) {
    await remoteWriteDoc(relPath, content, true);
  } else if (isTauriRuntime()) {
    await tauriInvoke('write_document', { root: rootPath, relPath, content });
    void notifyDesktopSaveToRemote(relPath, content);
  } else {
    localStorage.setItem(LS_DOCS, JSON.stringify([...allDocs, doc]));
    localStorage.setItem(LS_FOLDERS, JSON.stringify(nextFolders));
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
    localStorage.setItem(LS_FOLDERS, JSON.stringify(next));
  }
  return next;
}

export async function renameDocumentOnDisk(
  rootPath: string,
  oldPath: string,
  newPath: string,
  allDocs: WorkspaceDocument[]
): Promise<WorkspaceDocument[]> {
  if (isTauriRuntime()) {
    await tauriInvoke('rename_entry', { root: rootPath, oldRel: oldPath, newRel: newPath });
  }
  const updated = allDocs.map((d) =>
    d.path === oldPath
      ? {
          ...d,
          path: newPath,
          name: getNameFromPath(newPath),
          folder: getFolderFromPath(newPath),
          kind: detectDocKind(newPath),
          updatedAt: new Date().toISOString(),
        }
      : d
  );
  if (!isTauriRuntime() && !isRemoteCompanionCached()) {
    localStorage.setItem(LS_DOCS, JSON.stringify(updated));
  }
  return updated;
}

export async function deleteDocumentOnDisk(
  rootPath: string,
  relPath: string,
  allDocs: WorkspaceDocument[]
): Promise<WorkspaceDocument[]> {
  if (isRemoteCompanionCached()) {
    await remoteDeleteEntry(relPath);
  } else if (isTauriRuntime()) {
    await tauriInvoke('delete_entry', { root: rootPath, relPath });
  }
  const remaining = allDocs.filter((d) => d.path !== relPath);
  if (!isTauriRuntime() && !isRemoteCompanionCached()) {
    localStorage.setItem(LS_DOCS, JSON.stringify(remaining));
  }
  return remaining;
}

export async function saveSidecarMeta(rootPath: string, meta: SidecarMetadata): Promise<void> {
  const json = JSON.stringify(meta, null, 2);
  if (isRemoteCompanionCached()) {
    await remoteSaveMeta(json);
  } else if (isTauriRuntime()) {
    await tauriInvoke('write_sidecar_meta', { root: rootPath, jsonContent: json });
  } else {
    localStorage.setItem(LS_META, json);
  }
}

export function loadAISettings(): AIProviderSettings {
  try {
    const raw = localStorage.getItem(LS_AI);
    if (!raw) return DEFAULT_AI_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AIProviderSettings>;
    return {
      activeProvider: parsed.activeProvider || DEFAULT_AI_SETTINGS.activeProvider,
      keys: { ...DEFAULT_AI_SETTINGS.keys, ...(parsed.keys || {}) },
      models: { ...DEFAULT_AI_SETTINGS.models, ...(parsed.models || {}) },
      temperature: typeof parsed.temperature === 'number' ? parsed.temperature : DEFAULT_AI_SETTINGS.temperature,
      cliPaths: { ...(parsed.cliPaths || {}) },
      localEndpoints: {
        ...DEFAULT_AI_SETTINGS.localEndpoints,
        ...(parsed.localEndpoints || {}),
      },
      openrouterConnected: Boolean(parsed.openrouterConnected),
      openrouterLabel: parsed.openrouterLabel,
    };
  } catch {
    return DEFAULT_AI_SETTINGS;
  }
}

export function saveAISettings(settings: AIProviderSettings): void {
  localStorage.setItem(LS_AI, JSON.stringify(settings));
}

export function loadPreferences(): AppPreferences {
  try {
    const raw = localStorage.getItem(LS_PREFS);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<AppPreferences> & {
      theme?: string;
      whisperDefaultApplied?: boolean;
    };
    const themeMap: Record<string, AppPreferences['theme']> = {
      paper: 'paper',
      light: 'light',
      daylight: 'light',
      graphite: 'graphite',
      ink: 'graphite',
      midnight: 'midnight',
    };
    const migratedTheme = parsed.theme ? themeMap[parsed.theme] || 'paper' : DEFAULT_PREFERENCES.theme;
    // One-time upgrade so existing users get iA-style Whisper Syntax enabled by default
    const showMarkdownSyntax = parsed.whisperDefaultApplied
      ? Boolean(parsed.showMarkdownSyntax)
      : true;
    const next: AppPreferences = {
      ...DEFAULT_PREFERENCES,
      ...parsed,
      theme: migratedTheme,
      showMarkdownSyntax,
    };
    if (!parsed.whisperDefaultApplied) {
      savePreferences(next);
    }
    return next;
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(prefs: AppPreferences): void {
  localStorage.setItem(
    LS_PREFS,
    JSON.stringify({ ...prefs, whisperDefaultApplied: true })
  );
}

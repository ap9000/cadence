import type {
  AIProviderId,
  AIProviderSettings,
  AiUsage,
  GitRepoStatus,
  PairedDevice,
  PublishProviderId,
  RemoteServerConfig,
  RemoteServerStatus,
  SidecarMetadata,
  SnapshotEntry,
  TeleprompterState,
  WorkspaceDocument,
} from '../types';
import { isTauriRuntime } from './storage';
import {
  DEFAULT_CUSTOM_CHECKS,
  DEFAULT_SIDECAR_META,
  detectDocKind,
  getFolderFromPath,
  getNameFromPath,
} from './seedWorkspace';

const LS_REMOTE_CFG = 'cadence.v1.remoteServerConfig';
const LS_OFFLINE_QUEUE = 'cadence.v1.offlineQueue';
const LS_DOC_REVS = 'cadence.v1.docRevs';

const WS_HEARTBEAT_MS = 25_000;
const WS_BACKOFF_INITIAL_MS = 1_000;
const WS_BACKOFF_MAX_MS = 30_000;

export const DEFAULT_REMOTE_CONFIG: RemoteServerConfig = {
  enabled: false,
  bindMode: 'lan',
  port: 4789,
};

export interface OfflineEditItem {
  path: string;
  content: string;
  baseRev?: string;
  queuedAt: string;
}

export interface OfflineSyncConflict {
  path: string;
  localContent: string;
  serverContent: string;
  serverRev: string;
}

export interface TrashedEntry {
  id: string;
  originalPath: string;
  name: string;
  isDir: boolean;
  deletedAt: string;
  size: number;
}

export interface WorkspaceAssetResult {
  relPath: string;
  mimeType: string;
  size: number;
}

export interface ReadAssetResult {
  relPath: string;
  mimeType: string;
  dataBase64: string;
  dataUrl: string;
  size: number;
}

export interface RemotePublishPayload {
  provider: PublishProviderId;
  title: string;
  html?: string;
  content?: string;
  siteUrl?: string;
  username?: string;
  repo?: string;
  branch?: string;
  filePath?: string;
  commitMessage?: string;
  openPr?: boolean;
  folderName?: string;
  tags?: string[];
  status?: string;
  existingId?: string | null;
}

export interface RemotePublishResult {
  provider: PublishProviderId;
  remoteId: string;
  remoteUrl: string;
  status: string;
}

export interface RemoteWsEvent {
  type: string;
  path?: string;
  oldPath?: string;
  kind?: string;
  rev?: string;
  source?: string;
  state?: TeleprompterState;
}

export class RemoteConflictError extends Error {
  serverContent: string;
  serverRev: string;
  constructor(message: string, serverContent: string, serverRev: string) {
    super(message);
    this.name = 'RemoteConflictError';
    this.serverContent = serverContent;
    this.serverRev = serverRev;
  }
}

let cachedRemoteCompanion: boolean | null = null;
const docRevMap = new Map<string, string>();
let docRevHydrated = false;

function hydrateDocRevMap(): void {
  if (docRevHydrated || typeof localStorage === 'undefined') return;
  docRevHydrated = true;
  try {
    const raw = localStorage.getItem(LS_DOC_REVS);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string' && v) {
          docRevMap.set(k, v);
        }
      }
    }
  } catch {
    // Ignore corrupt persisted rev map
  }
}

function persistDocRevMap(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const obj: Record<string, string> = {};
    for (const [k, v] of docRevMap.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(LS_DOC_REVS, JSON.stringify(obj));
  } catch {
    // Ignore storage quota errors
  }
}

export function getDocRev(path: string): string | undefined {
  hydrateDocRevMap();
  return docRevMap.get(path);
}

export function setDocRev(path: string, rev: string): void {
  hydrateDocRevMap();
  docRevMap.set(path, rev);
  persistDocRevMap();
}

export function deleteDocRev(path: string): void {
  hydrateDocRevMap();
  if (docRevMap.delete(path)) {
    persistDocRevMap();
  }
}

/**
 * Detects whether this browser tab is being served by a Cadence Desktop Companion Server.
 */
export async function detectRemoteCompanionMode(): Promise<boolean> {
  if (isTauriRuntime()) return false;
  if (cachedRemoteCompanion !== null) return cachedRemoteCompanion;
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    if (!res.ok) {
      cachedRemoteCompanion = false;
      return false;
    }
    const data = (await res.json()) as { mode?: string };
    cachedRemoteCompanion = data.mode === 'remote-companion';
    return cachedRemoteCompanion;
  } catch {
    cachedRemoteCompanion = false;
    return false;
  }
}

export function isRemoteCompanionCached(): boolean {
  return cachedRemoteCompanion === true;
}

export function isRemoteMode(): boolean {
  return cachedRemoteCompanion === true;
}

export async function checkRemoteSession(): Promise<{
  authenticated: boolean;
  device?: PairedDevice;
}> {
  const res = await fetch('/api/auth/session', { credentials: 'same-origin' });
  if (!res.ok) return { authenticated: false };
  return (await res.json()) as { authenticated: boolean; device?: PairedDevice };
}

export async function pairRemoteDevice(params: {
  code?: string;
  token?: string;
  deviceLabel?: string;
}): Promise<{ authenticated: boolean; device?: PairedDevice }> {
  const res = await fetch('/api/auth/pair', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as {
    authenticated?: boolean;
    device?: PairedDevice;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Pairing failed.');
  }
  return { authenticated: Boolean(data.authenticated), device: data.device };
}

export async function logoutRemoteDevice(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
}

export async function fetchRemoteWorkspace(): Promise<{
  rootPath: string;
  folders: string[];
  documents: WorkspaceDocument[];
  meta: SidecarMetadata;
}> {
  hydrateDocRevMap();
  const res = await fetch('/api/workspace', { credentials: 'same-origin' });
  if (res.status === 401) {
    throw new Error('UNAUTHORIZED');
  }
  const data = (await res.json()) as {
    root: string;
    folders: string[];
    documents: Array<{
      path: string;
      name: string;
      updatedAt: string;
      content: string;
      rev?: string;
    }>;
    sidecarMeta?: string | null;
    error?: string;
  };
  if (!res.ok) throw new Error(data.error || 'Failed to load remote workspace');

  const documents: WorkspaceDocument[] = (data.documents || []).map((d) => {
    if (d.rev) docRevMap.set(d.path, d.rev);
    return {
      path: d.path,
      name: d.name || getNameFromPath(d.path),
      folder: getFolderFromPath(d.path),
      kind: detectDocKind(d.path),
      content: d.content,
      updatedAt: d.updatedAt,
    };
  });
  persistDocRevMap();

  let meta: SidecarMetadata = DEFAULT_SIDECAR_META;
  if (data.sidecarMeta) {
    try {
      const parsed = JSON.parse(data.sidecarMeta) as Partial<SidecarMetadata>;
      meta = {
        version: 1,
        docs: parsed.docs || {},
        voices: parsed.voices?.length ? parsed.voices : DEFAULT_SIDECAR_META.voices,
        customChecks: parsed.customChecks?.length ? parsed.customChecks : DEFAULT_CUSTOM_CHECKS,
        smartFilters: Array.isArray(parsed.smartFilters) ? parsed.smartFilters : [],
        sessionWordBaseline: parsed.sessionWordBaseline,
        recentWorkspaces: Array.isArray(parsed.recentWorkspaces) ? parsed.recentWorkspaces : [],
      };
    } catch {
      meta = DEFAULT_SIDECAR_META;
    }
  }

  return {
    rootPath: `${data.root} (Remote Desktop)`,
    folders: data.folders || [],
    documents,
    meta,
  };
}

export async function remoteReadDoc(
  path: string
): Promise<{ path: string; content: string; rev: string }> {
  const res = await fetch(`/api/workspace/doc?path=${encodeURIComponent(path)}`, {
    credentials: 'same-origin',
  });
  const data = (await res.json().catch(() => ({}))) as {
    path?: string;
    content?: string;
    rev?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Failed to read remote document (${res.status})`);
  }
  const rev = data.rev || '';
  if (rev) setDocRev(path, rev);
  return {
    path: data.path || path,
    content: data.content || '',
    rev,
  };
}

// ================= OFFLINE DRAFT QUEUE =================

export function loadOfflineQueue(): OfflineEditItem[] {
  try {
    const raw = localStorage.getItem(LS_OFFLINE_QUEUE);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as OfflineEditItem[]) : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(items: OfflineEditItem[]): void {
  try {
    localStorage.setItem(LS_OFFLINE_QUEUE, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

export function enqueueOfflineEdit(item: OfflineEditItem): OfflineEditItem[] {
  const existing = loadOfflineQueue().filter((x) => x.path !== item.path);
  const next = [...existing, item];
  saveOfflineQueue(next);
  return next;
}

export async function remoteWriteDoc(
  path: string,
  content: string,
  skipRevCheck = false
): Promise<{ queuedOffline?: boolean; rev?: string }> {
  hydrateDocRevMap();
  const baseRev = skipRevCheck ? undefined : docRevMap.get(path);
  try {
    const res = await fetch('/api/workspace/doc', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content, baseRev, force: skipRevCheck }),
    });

    if (res.status === 409) {
      const conflict = (await res.json()) as {
        error?: string;
        message?: string;
        serverContent: string;
        serverRev: string;
      };
      if (conflict.serverRev) {
        setDocRev(path, conflict.serverRev);
      }
      throw new RemoteConflictError(
        conflict.message || conflict.error || 'Document changed on desktop.',
        conflict.serverContent,
        conflict.serverRev
      );
    }
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || `Remote save failed (${res.status})`);
    }
    const okData = (await res.json()) as { rev?: string };
    if (okData.rev) setDocRev(path, okData.rev);
    return { rev: okData.rev };
  } catch (err) {
    if (err instanceof RemoteConflictError) throw err;
    // Network offline: queue edit cleanly so prose is never lost on cellular drops
    if (err instanceof TypeError || !navigator.onLine) {
      enqueueOfflineEdit({ path, content, baseRev, queuedAt: new Date().toISOString() });
      return { queuedOffline: true };
    }
    throw err;
  }
}

export async function flushOfflineQueue(): Promise<{
  flushed: number;
  remaining: number;
  conflicts: OfflineSyncConflict[];
}> {
  hydrateDocRevMap();
  const queue = loadOfflineQueue();
  if (!queue.length) return { flushed: 0, remaining: 0, conflicts: [] };
  const remaining: OfflineEditItem[] = [];
  const conflicts: OfflineSyncConflict[] = [];
  let flushed = 0;

  for (const item of queue) {
    try {
      const res = await fetch('/api/workspace/doc', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: item.path,
          content: item.content,
          baseRev: item.baseRev,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { rev?: string };
        if (data.rev) setDocRev(item.path, data.rev);
        flushed++;
      } else if (res.status === 409) {
        // Server safely snapshotted the conflicting mobile draft; surface conflict back to caller!
        const conflictData = (await res.json().catch(() => ({}))) as {
          serverContent?: string;
          serverRev?: string;
        };
        if (conflictData.serverRev) {
          setDocRev(item.path, conflictData.serverRev);
        }
        conflicts.push({
          path: item.path,
          localContent: item.content,
          serverContent: conflictData.serverContent ?? '',
          serverRev: conflictData.serverRev ?? '',
        });
      } else {
        remaining.push(item);
      }
    } catch {
      remaining.push(item);
    }
  }

  saveOfflineQueue(remaining);
  return { flushed, remaining: remaining.length, conflicts };
}

export async function remoteCreateFolder(path: string): Promise<void> {
  const res = await fetch('/api/workspace/folder', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Failed to create folder (${res.status})`);
  }
}

export async function remoteDeleteEntry(path: string): Promise<TrashedEntry | null> {
  const res = await fetch('/api/workspace/entry', {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    trashed?: TrashedEntry;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Failed to delete entry (${res.status})`);
  }
  deleteDocRev(path);
  return data.trashed ?? null;
}

export async function remoteRenameDoc(
  oldPath: string,
  newPath: string
): Promise<{ ok: boolean; path: string }> {
  hydrateDocRevMap();
  const res = await fetch('/api/workspace/rename', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oldPath, newPath }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    path?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Failed to rename document (${res.status})`);
  }
  const existingRev = docRevMap.get(oldPath);
  if (existingRev) {
    docRevMap.delete(oldPath);
    docRevMap.set(newPath, existingRev);
    persistDocRevMap();
  }
  return { ok: Boolean(data.ok ?? true), path: data.path || newPath };
}

export async function remoteSaveAsset(
  relPath: string,
  dataBase64: string
): Promise<WorkspaceAssetResult> {
  const res = await fetch('/api/workspace/asset', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relPath, dataBase64 }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    asset?: WorkspaceAssetResult;
    error?: string;
  };
  if (!res.ok || !data.asset) {
    throw new Error(data.error || `Failed to save asset (${res.status})`);
  }
  return data.asset;
}

export async function remoteReadAsset(relPath: string): Promise<ReadAssetResult> {
  const res = await fetch(`/api/workspace/asset?path=${encodeURIComponent(relPath)}`, {
    credentials: 'same-origin',
  });
  const data = (await res.json().catch(() => ({}))) as Partial<ReadAssetResult> & {
    error?: string;
  };
  if (!res.ok || !data.dataUrl) {
    throw new Error(data.error || `Failed to read asset (${res.status})`);
  }
  return data as ReadAssetResult;
}

export async function remoteListTrash(): Promise<TrashedEntry[]> {
  const res = await fetch('/api/trash', { credentials: 'same-origin' });
  const data = (await res.json().catch(() => ({}))) as {
    entries?: TrashedEntry[];
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Failed to list trash (${res.status})`);
  }
  return Array.isArray(data.entries) ? data.entries : [];
}

export async function remoteRestoreTrash(
  trashId: string,
  targetRelPath?: string
): Promise<string> {
  const res = await fetch('/api/trash/restore', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      trashId,
      targetRelPath: targetRelPath || null,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    path?: string;
    error?: string;
  };
  if (!res.ok || !data.path) {
    throw new Error(data.error || `Failed to restore trashed entry (${res.status})`);
  }
  return data.path;
}

export async function remoteGitStatus(): Promise<GitRepoStatus & { gitAvailable?: boolean }> {
  const res = await fetch('/api/git/status', { credentials: 'same-origin' });
  const data = (await res.json().catch(() => ({}))) as Partial<
    GitRepoStatus & { gitAvailable?: boolean; error?: string }
  >;
  if (!res.ok) {
    throw new Error(data.error || `Failed to fetch remote Git status (${res.status})`);
  }
  return {
    isRepo: Boolean(data.isRepo),
    branch: data.branch,
    dirtyCount: typeof data.dirtyCount === 'number' ? data.dirtyCount : 0,
    ahead: typeof data.ahead === 'number' ? data.ahead : 0,
    behind: typeof data.behind === 'number' ? data.behind : 0,
    changedFiles: Array.isArray(data.changedFiles) ? data.changedFiles : [],
    gitAvailable: data.gitAvailable,
  };
}

export async function remoteQuickCapture(
  text: string,
  options?: { title?: string; targetPath?: string; tags?: string[] }
): Promise<{ ok: boolean; path: string; rev: string }> {
  const res = await fetch('/api/capture', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      title: options?.title,
      targetPath: options?.targetPath,
      tags: options?.tags,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    path?: string;
    rev?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Quick capture failed (${res.status})`);
  }
  if (data.path && data.rev) {
    setDocRev(data.path, data.rev);
  }
  return {
    ok: Boolean(data.ok ?? true),
    path: data.path || options?.targetPath || 'Notes/Inbox.md',
    rev: data.rev || '',
  };
}

export async function remotePublish(payload: RemotePublishPayload): Promise<RemotePublishResult> {
  const res = await fetch('/api/publish', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<RemotePublishResult> & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Remote publish failed (${res.status})`);
  }
  return {
    provider: data.provider || payload.provider,
    remoteId: data.remoteId || '',
    remoteUrl: data.remoteUrl || '',
    status: data.status || payload.status || 'draft',
  };
}

export async function remoteSaveMeta(jsonContent: string): Promise<void> {
  await fetch('/api/workspace/meta', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonContent }),
  });
}

export async function remoteListSnapshots(path: string): Promise<SnapshotEntry[]> {
  const res = await fetch(`/api/snapshots?path=${encodeURIComponent(path)}`, {
    credentials: 'same-origin',
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { snapshots?: SnapshotEntry[] };
  return data.snapshots || [];
}

export async function remoteCreateSnapshot(
  path: string,
  label: string,
  content: string
): Promise<SnapshotEntry> {
  const res = await fetch('/api/snapshots', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, label, content }),
  });
  if (!res.ok) throw new Error('Failed to create remote snapshot');
  return (await res.json()) as SnapshotEntry;
}

export async function remoteAiComplete(params: {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
}): Promise<{
  text: string;
  model: string;
  provider: AIProviderId;
  usage?: AiUsage;
  finishReason?: string;
}> {
  const res = await fetch('/api/ai/complete', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = (await res.json().catch(() => ({}))) as {
    text?: string;
    model?: string;
    provider?: AIProviderId;
    usage?: AiUsage;
    finishReason?: string;
    error?: string;
  };
  if (!res.ok) throw new Error(data.error || `Desktop AI bridge error (${res.status})`);
  return {
    text: data.text || '',
    model: data.model || 'desktop-bridge',
    provider: data.provider || 'gemini',
    usage: data.usage,
    finishReason: data.finishReason,
  };
}

// ================= WEBSOCKET & TELEPROMPTER SYNC =================

type TeleprompterSyncListener = (state: TeleprompterState, source?: string) => void;

let activeRemoteWs: WebSocket | null = null;
const teleprompterListeners = new Set<TeleprompterSyncListener>();
let tauriTeleprompterUnlisten: (() => void) | null = null;
let tauriTeleprompterListening = false;

function dispatchTeleprompterSync(state: TeleprompterState, source?: string): void {
  for (const listener of teleprompterListeners) {
    try {
      listener(state, source);
    } catch {
      // Isolate listener errors
    }
  }
}

async function ensureTauriTeleprompterListener(): Promise<void> {
  if (!isTauriRuntime() || tauriTeleprompterListening) return;
  tauriTeleprompterListening = true;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<{
      type?: string;
      state?: TeleprompterState;
      source?: string;
    }>('cadence://teleprompter-sync', (event) => {
      if (event.payload?.state) {
        dispatchTeleprompterSync(event.payload.state, event.payload.source);
      }
    });
    if (teleprompterListeners.size === 0) {
      unlisten();
      tauriTeleprompterListening = false;
    } else {
      tauriTeleprompterUnlisten = unlisten;
    }
  } catch {
    tauriTeleprompterListening = false;
  }
}

/**
 * Sends a live teleprompter sync frame over the active companion WebSocket.
 */
export function sendTeleprompterSync(state: TeleprompterState): boolean {
  if (!activeRemoteWs || activeRemoteWs.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    activeRemoteWs.send(JSON.stringify({ type: 'teleprompter-sync', state }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Subscribes to live teleprompter state updates from other devices (over WS on companion
 * clients, and via Tauri `cadence://teleprompter-sync` on desktop).
 */
export function subscribeTeleprompterSync(cb: TeleprompterSyncListener): () => void {
  teleprompterListeners.add(cb);
  if (isTauriRuntime()) {
    void ensureTauriTeleprompterListener();
  }
  return () => {
    teleprompterListeners.delete(cb);
    if (teleprompterListeners.size === 0 && tauriTeleprompterUnlisten) {
      tauriTeleprompterUnlisten();
      tauriTeleprompterUnlisten = null;
      tauriTeleprompterListening = false;
    }
  };
}

/**
 * Broadcasts desktop teleprompter state to all paired companion clients (or sends via WS
 * when invoked from a companion client).
 */
export async function broadcastDesktopTeleprompterState(state: TeleprompterState): Promise<void> {
  if (isTauriRuntime()) {
    await tauriInvoke<void>('broadcast_teleprompter_state', {
      teleprompterState: state,
    }).catch(() => {});
    return;
  }
  sendTeleprompterSync(state);
}

export function connectRemoteWebSocket(
  onEvent: (evt: RemoteWsEvent) => void,
  onStatusChange?: (connected: boolean) => void
): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let retryTimer: number | null = null;
  let heartbeatTimer: number | null = null;
  let backoffMs = WS_BACKOFF_INITIAL_MS;

  const stopHeartbeat = () => {
    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const scheduleReconnect = () => {
    if (closed || retryTimer !== null) return;
    const delay = backoffMs;
    backoffMs = Math.min(WS_BACKOFF_MAX_MS, backoffMs * 2);
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  };

  const connect = () => {
    if (closed) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${proto}//${window.location.host}/api/ws`);
    ws = socket;
    activeRemoteWs = socket;

    socket.onopen = () => {
      backoffMs = WS_BACKOFF_INITIAL_MS;
      onStatusChange?.(true);
      stopHeartbeat();
      heartbeatTimer = window.setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) {
          try {
            socket.send(JSON.stringify({ type: 'ping' }));
          } catch {
            // Socket error will trigger onclose
          }
        }
      }, WS_HEARTBEAT_MS);
    };

    socket.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as RemoteWsEvent;
        if (parsed.type === 'pong') return;
        if (parsed.type === 'teleprompter-sync' && parsed.state) {
          dispatchTeleprompterSync(parsed.state, parsed.source);
        }
        onEvent(parsed);
      } catch {
        // Ignore malformed message
      }
    };

    socket.onerror = () => {
      // onclose will handle cleanup and exponential backoff reconnect
    };

    socket.onclose = () => {
      stopHeartbeat();
      if (activeRemoteWs === socket) {
        activeRemoteWs = null;
      }
      onStatusChange?.(false);
      if (!closed) {
        scheduleReconnect();
      }
    };
  };

  const handleWakeReconnect = () => {
    if (closed) return;
    if (document.visibilityState === 'hidden') return;
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      backoffMs = WS_BACKOFF_INITIAL_MS;
      connect();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleWakeReconnect);
    document.addEventListener('visibilitychange', handleWakeReconnect);
  }

  connect();
  return () => {
    closed = true;
    stopHeartbeat();
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleWakeReconnect);
      document.removeEventListener('visibilitychange', handleWakeReconnect);
    }
    if (activeRemoteWs === ws) {
      activeRemoteWs = null;
    }
    ws?.close();
  };
}

// ================= DESKTOP SERVER CONTROL WRAPPERS =================

export function loadRemoteConfig(): RemoteServerConfig {
  try {
    const raw = localStorage.getItem(LS_REMOTE_CFG);
    if (!raw) return DEFAULT_REMOTE_CONFIG;
    return { ...DEFAULT_REMOTE_CONFIG, ...(JSON.parse(raw) as Partial<RemoteServerConfig>) };
  } catch {
    return DEFAULT_REMOTE_CONFIG;
  }
}

export function saveRemoteConfig(cfg: RemoteServerConfig): void {
  try {
    localStorage.setItem(LS_REMOTE_CFG, JSON.stringify(cfg));
  } catch {
    // Ignore restricted storage
  }
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

const PREVIEW_MOCK_STATUS: RemoteServerStatus = {
  running: false,
  bindMode: 'lan',
  port: 4789,
  localUrl: 'http://127.0.0.1:4789',
  lanUrl: 'http://192.168.1.42:4789',
  tailscaleUrl: null,
  tailscaleCommand: 'tailscale serve --bg 4789',
  pairingCode: null,
  pairingToken: null,
  pairingExpiresAt: null,
  connectedClients: 0,
  devices: [],
};

export async function getRemoteServerStatus(): Promise<RemoteServerStatus> {
  if (!isTauriRuntime()) return PREVIEW_MOCK_STATUS;
  return tauriInvoke<RemoteServerStatus>('remote_get_status');
}

export async function startRemoteServer(
  root: string,
  bindMode: 'loopback' | 'lan',
  port: number
): Promise<RemoteServerStatus> {
  if (!isTauriRuntime()) {
    return {
      ...PREVIEW_MOCK_STATUS,
      running: true,
      bindMode,
      port,
      localUrl: `http://127.0.0.1:${port}`,
      lanUrl: bindMode === 'lan' ? `http://192.168.1.42:${port}` : null,
      tailscaleCommand: `tailscale serve --bg ${port}`,
      pairingCode: '482910',
      pairingToken: 'preview-demo-token',
      pairingExpiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    };
  }
  return tauriInvoke<RemoteServerStatus>('remote_start_server', { root, bindMode, port });
}

export async function stopRemoteServer(): Promise<RemoteServerStatus> {
  if (!isTauriRuntime()) return PREVIEW_MOCK_STATUS;
  return tauriInvoke<RemoteServerStatus>('remote_stop_server');
}

export async function regeneratePairing(): Promise<RemoteServerStatus> {
  if (!isTauriRuntime()) {
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    return {
      ...PREVIEW_MOCK_STATUS,
      running: true,
      pairingCode: code,
      pairingToken: `preview-${code}`,
      pairingExpiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    };
  }
  return tauriInvoke<RemoteServerStatus>('remote_regenerate_pairing');
}

export async function revokeRemoteDevice(deviceId: string): Promise<RemoteServerStatus> {
  if (!isTauriRuntime()) return PREVIEW_MOCK_STATUS;
  return tauriInvoke<RemoteServerStatus>('remote_revoke_device', { deviceId });
}

export async function revokeAllRemoteDevices(): Promise<RemoteServerStatus> {
  if (!isTauriRuntime()) return PREVIEW_MOCK_STATUS;
  return tauriInvoke<RemoteServerStatus>('remote_revoke_all_devices');
}

export async function syncDesktopAiBridge(settings: AIProviderSettings): Promise<void> {
  if (!isTauriRuntime()) return;
  const provider = settings.activeProvider;
  const baseUrl =
    provider === 'ollama'
      ? settings.localEndpoints?.ollama
      : provider === 'lmstudio'
        ? settings.localEndpoints?.lmstudio
        : provider === 'openai-compat'
          ? settings.customBaseUrl
          : undefined;
  const resolvedModel =
    provider === 'openai-compat'
      ? settings.customModel?.trim() || settings.models[provider] || 'default'
      : provider === 'openrouter' &&
          (!settings.models[provider] ||
            settings.models[provider] === 'custom' ||
            settings.models[provider] === '__custom__')
        ? settings.customModel?.trim() || 'anthropic/claude-sonnet-4-6'
        : settings.models[provider] || 'default';
  const rawKey = (settings.keys[provider] || '').trim();
  const apiKey = rawKey || (settings.keychainStatus?.[provider] ? '__keychain__' : '');
  await tauriInvoke('remote_sync_ai_bridge', {
    provider,
    model: resolvedModel,
    apiKey,
    temperature: settings.temperature,
    cliPath: settings.cliPaths?.[provider] || null,
    baseUrl: baseUrl || null,
  }).catch(() => {});
}

export async function notifyDesktopSaveToRemote(path: string, content: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke('remote_notify_desktop_save', { path, content }).catch(() => {});
}

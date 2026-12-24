import type {
  AIProviderSettings,
  PairedDevice,
  RemoteServerConfig,
  RemoteServerStatus,
  SidecarMetadata,
  SnapshotEntry,
  WorkspaceDocument,
} from '../types';
import { isTauriRuntime } from './storage';
import {
  DEFAULT_SIDECAR_META,
  detectDocKind,
  getFolderFromPath,
  getNameFromPath,
} from './seedWorkspace';

const LS_REMOTE_CFG = 'cadence.v1.remoteServerConfig';
const LS_OFFLINE_QUEUE = 'cadence.v1.offlineQueue';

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

export function getDocRev(path: string): string | undefined {
  return docRevMap.get(path);
}

export function setDocRev(path: string, rev: string): void {
  docRevMap.set(path, rev);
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

  let meta: SidecarMetadata = DEFAULT_SIDECAR_META;
  if (data.sidecarMeta) {
    try {
      const parsed = JSON.parse(data.sidecarMeta) as SidecarMetadata;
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
    rootPath: `${data.root} (Remote Desktop)`,
    folders: data.folders || [],
    documents,
    meta,
  };
}

// ================= OFFLINE DRAFT QUEUE =================

export function loadOfflineQueue(): OfflineEditItem[] {
  try {
    const raw = localStorage.getItem(LS_OFFLINE_QUEUE);
    return raw ? (JSON.parse(raw) as OfflineEditItem[]) : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(items: OfflineEditItem[]): void {
  localStorage.setItem(LS_OFFLINE_QUEUE, JSON.stringify(items));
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
  const baseRev = skipRevCheck ? undefined : docRevMap.get(path);
  try {
    const res = await fetch('/api/workspace/doc', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content, baseRev }),
    });

    if (res.status === 409) {
      const conflict = (await res.json()) as {
        error?: string;
        serverContent: string;
        serverRev: string;
      };
      throw new RemoteConflictError(
        conflict.error || 'Document changed on desktop.',
        conflict.serverContent,
        conflict.serverRev
      );
    }
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || `Remote save failed (${res.status})`);
    }
    const okData = (await res.json()) as { rev?: string };
    if (okData.rev) docRevMap.set(path, okData.rev);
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

export async function flushOfflineQueue(): Promise<{ flushed: number; remaining: number }> {
  const queue = loadOfflineQueue();
  if (!queue.length) return { flushed: 0, remaining: 0 };
  const remaining: OfflineEditItem[] = [];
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
        if (data.rev) docRevMap.set(item.path, data.rev);
        flushed++;
      } else if (res.status === 409) {
        // Conflict was already safely snapshotted on server
        flushed++;
      } else {
        remaining.push(item);
      }
    } catch {
      remaining.push(item);
    }
  }

  saveOfflineQueue(remaining);
  return { flushed, remaining: remaining.length };
}

export async function remoteCreateFolder(path: string): Promise<void> {
  await fetch('/api/workspace/folder', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

export async function remoteDeleteEntry(path: string): Promise<void> {
  await fetch('/api/workspace/entry', {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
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
}): Promise<{ text: string; model: string; provider: 'gemini' | 'anthropic' | 'openai' }> {
  const res = await fetch('/api/ai/complete', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as {
    text?: string;
    model?: string;
    provider?: 'gemini' | 'anthropic' | 'openai';
    error?: string;
  };
  if (!res.ok) throw new Error(data.error || `Desktop AI bridge error (${res.status})`);
  return {
    text: data.text || '',
    model: data.model || 'desktop-bridge',
    provider: data.provider || 'gemini',
  };
}

export function connectRemoteWebSocket(
  onEvent: (evt: { type: string; path?: string; rev?: string; source?: string }) => void,
  onStatusChange?: (connected: boolean) => void
): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let retryTimer: number | null = null;

  const connect = () => {
    if (closed) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${window.location.host}/api/ws`);
    ws.onopen = () => onStatusChange?.(true);
    ws.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as {
          type: string;
          path?: string;
          rev?: string;
          source?: string;
        };
        onEvent(parsed);
      } catch {
        // Ignore malformed message
      }
    };
    ws.onclose = () => {
      onStatusChange?.(false);
      if (!closed) {
        retryTimer = window.setTimeout(connect, 3000);
      }
    };
  };

  connect();
  return () => {
    closed = true;
    if (retryTimer) window.clearTimeout(retryTimer);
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
  localStorage.setItem(LS_REMOTE_CFG, JSON.stringify(cfg));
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
        : undefined;
  await tauriInvoke('remote_sync_ai_bridge', {
    provider,
    model: settings.models[provider] || 'default',
    apiKey: settings.keys[provider] || '',
    temperature: settings.temperature,
    cliPath: settings.cliPaths?.[provider] || null,
    baseUrl: baseUrl || null,
  }).catch(() => {});
}

export async function notifyDesktopSaveToRemote(path: string, content: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke('remote_notify_desktop_save', { path, content }).catch(() => {});
}

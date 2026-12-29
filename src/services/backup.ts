import type { BackupConfig, SnapshotEntry } from '../types';
import {
  isRemoteCompanionCached,
  remoteCreateSnapshot,
  remoteListSnapshots,
} from './remoteClient';
import { isTauriRuntime } from './storage';

const LS_BACKUP_CONFIG = 'cadence.v1.backupConfig';
const LS_SNAPSHOTS = 'cadence.v1.snapshots';
const MAX_BROWSER_SNAPSHOTS_PER_DOC = 35;

export interface BackupRunResult {
  ok: boolean;
  detail: string;
  timestamp: string;
}

export interface CloudBackupEntry {
  id: string;
  provider: 'github' | 'drive' | string;
  label: string;
  createdAt: string;
  url?: string | null;
  size?: number | null;
}

export interface CloudRestoreResult {
  ok: boolean;
  provider: string;
  restoredFiles: string[];
  detail: string;
}

export interface WorkspaceChangedEvent {
  kind: 'doc' | 'meta' | 'folder';
  path: string;
}

export const DEFAULT_BACKUP_CONFIG: BackupConfig = {
  localAutoSnapshot: true,
  githubAutoBackup: false,
  githubBackupRepo: 'cadence-vault',
  driveAutoBackup: false,
  driveBackupFolder: 'Cadence Backups',
  intervalMinutes: 10,
};

type WarningListener = (warning: string) => void;
const storageWarningListeners = new Set<WarningListener>();

/**
 * Registers a callback notified whenever browser localStorage snapshot persistence
 * hits quota limits (trimming older snapshots or failing to persist).
 */
export function onBackupStorageWarning(listener: WarningListener): () => void {
  storageWarningListeners.add(listener);
  return () => {
    storageWarningListeners.delete(listener);
  };
}

function emitStorageWarning(message: string, onWarning?: WarningListener): void {
  console.warn(`[Cadence Backup] ${message}`);
  try {
    onWarning?.(message);
  } catch {
    // Isolate callback errors
  }
  for (const listener of storageWarningListeners) {
    try {
      listener(message);
    } catch {
      // Isolate listener errors
    }
  }
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function formatRelativeTimestamp(iso?: string): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';

  const diffMs = Date.now() - date.getTime();
  if (diffMs < 45_000) return 'Just now';

  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `${mins}m ago`;

  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;

  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatExactTimestamp(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatErrorMessage(err: unknown): string {
  if (typeof err === 'string' && err.trim()) return err;
  if (err instanceof Error && err.message.trim()) return err.message;
  return 'An unexpected error occurred during backup.';
}

function readBrowserSnapshotStore(): Record<string, SnapshotEntry[]> {
  try {
    const raw = localStorage.getItem(LS_SNAPSHOTS);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, SnapshotEntry[]>;
  } catch {
    return {};
  }
}

function isNamedMilestone(entry: SnapshotEntry): boolean {
  const lower = (entry.label || '').trim().toLowerCase();
  return lower.length > 0 && !lower.startsWith('auto-snapshot') && !lower.startsWith('auto ');
}

function writeBrowserSnapshotStore(
  store: Record<string, SnapshotEntry[]>,
  onWarning?: WarningListener
): boolean {
  try {
    localStorage.setItem(LS_SNAPSHOTS, JSON.stringify(store));
    return true;
  } catch {
    // Browser storage quota is tight: preserve named milestones + 8 newest auto-snapshots per doc
    const trimmed: Record<string, SnapshotEntry[]> = {};
    for (const [path, entries] of Object.entries(store)) {
      const milestones = entries.filter(isNamedMilestone).slice(0, 6);
      const autos = entries.filter((e) => !isNamedMilestone(e)).slice(0, 6);
      trimmed[path] = [...milestones, ...autos].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    }
    try {
      localStorage.setItem(LS_SNAPSHOTS, JSON.stringify(trimmed));
      emitStorageWarning(
        'Browser snapshot storage is near quota. Older auto-snapshots were trimmed to make room.',
        onWarning
      );
      return true;
    } catch {
      emitStorageWarning(
        'Browser localStorage quota exceeded — this snapshot could not be persisted locally. Delete older snapshots or use the Cadence desktop app for unlimited disk snapshots.',
        onWarning
      );
      return false;
    }
  }
}

export function loadBackupConfig(): BackupConfig {
  try {
    const raw = localStorage.getItem(LS_BACKUP_CONFIG);
    if (!raw) return { ...DEFAULT_BACKUP_CONFIG };
    const parsed = JSON.parse(raw) as Partial<BackupConfig>;
    return {
      localAutoSnapshot:
        typeof parsed.localAutoSnapshot === 'boolean'
          ? parsed.localAutoSnapshot
          : DEFAULT_BACKUP_CONFIG.localAutoSnapshot,
      githubAutoBackup:
        typeof parsed.githubAutoBackup === 'boolean'
          ? parsed.githubAutoBackup
          : DEFAULT_BACKUP_CONFIG.githubAutoBackup,
      githubBackupRepo:
        typeof parsed.githubBackupRepo === 'string' && parsed.githubBackupRepo.trim()
          ? parsed.githubBackupRepo
          : DEFAULT_BACKUP_CONFIG.githubBackupRepo,
      driveAutoBackup:
        typeof parsed.driveAutoBackup === 'boolean'
          ? parsed.driveAutoBackup
          : DEFAULT_BACKUP_CONFIG.driveAutoBackup,
      driveBackupFolder:
        typeof parsed.driveBackupFolder === 'string' && parsed.driveBackupFolder.trim()
          ? parsed.driveBackupFolder
          : DEFAULT_BACKUP_CONFIG.driveBackupFolder,
      intervalMinutes:
        typeof parsed.intervalMinutes === 'number' && parsed.intervalMinutes >= 1
          ? parsed.intervalMinutes
          : DEFAULT_BACKUP_CONFIG.intervalMinutes,
      lastLocalSnapshotAt: parsed.lastLocalSnapshotAt,
      lastGithubBackupAt: parsed.lastGithubBackupAt,
      lastDriveBackupAt: parsed.lastDriveBackupAt,
    };
  } catch {
    return { ...DEFAULT_BACKUP_CONFIG };
  }
}

export function saveBackupConfig(cfg: BackupConfig): void {
  try {
    localStorage.setItem(LS_BACKUP_CONFIG, JSON.stringify(cfg));
  } catch {
    emitStorageWarning('Could not save backup configuration: browser storage is full or restricted.');
  }
}

export async function createSnapshot(
  rootPath: string,
  docPath: string,
  label: string,
  content: string,
  onWarning?: WarningListener
): Promise<SnapshotEntry> {
  const cleanLabel = label.trim() || 'Auto-snapshot';

  if (isRemoteCompanionCached()) {
    return remoteCreateSnapshot(docPath, cleanLabel, content);
  }

  if (isTauriRuntime()) {
    return tauriInvoke<SnapshotEntry>('create_local_snapshot', {
      root: rootPath,
      docPath,
      label: cleanLabel,
      content,
    });
  }

  const store = readBrowserSnapshotStore();
  const existing = Array.isArray(store[docPath]) ? store[docPath] : [];

  // Deduplicate consecutive identical auto-snapshots in browser mode too
  if (
    existing.length > 0 &&
    existing[0].content === content &&
    cleanLabel.toLowerCase().startsWith('auto')
  ) {
    return existing[0];
  }

  const entry: SnapshotEntry = {
    id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    docPath,
    label: cleanLabel,
    source: 'local',
    createdAt: new Date().toISOString(),
    wordCount: countWords(content),
    content,
  };

  store[docPath] = [entry, ...existing].slice(0, MAX_BROWSER_SNAPSHOTS_PER_DOC);
  writeBrowserSnapshotStore(store, onWarning);

  return entry;
}

export async function listSnapshots(
  rootPath: string,
  docPath: string
): Promise<SnapshotEntry[]> {
  if (isRemoteCompanionCached()) {
    return remoteListSnapshots(docPath);
  }

  if (isTauriRuntime()) {
    const entries = await tauriInvoke<SnapshotEntry[]>('list_local_snapshots', {
      root: rootPath,
      docPath,
    });
    return Array.isArray(entries) ? entries : [];
  }

  const store = readBrowserSnapshotStore();
  const entries = store[docPath];
  if (!Array.isArray(entries)) return [];
  return [...entries].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export async function deleteLocalSnapshot(
  rootPath: string,
  docPath: string,
  snapshotId: string
): Promise<boolean> {
  if (isTauriRuntime()) {
    return tauriInvoke<boolean>('delete_local_snapshot', {
      root: rootPath,
      docPath,
      snapshotId,
    });
  }
  if (isRemoteCompanionCached()) {
    throw new Error('Deleting local snapshots is only available directly on the Cadence desktop app.');
  }
  const store = readBrowserSnapshotStore();
  const entries = Array.isArray(store[docPath]) ? store[docPath] : [];
  const next = entries.filter((e) => e.id !== snapshotId);
  if (next.length === entries.length) return false;
  store[docPath] = next;
  writeBrowserSnapshotStore(store);
  return true;
}

interface RawBackupResponse {
  ok?: boolean;
  detail?: string;
  message?: string;
  timestamp?: string;
  remoteUrl?: string;
}

function normalizeBackupResult(raw: RawBackupResponse, fallbackDetail: string): BackupRunResult {
  const timestamp = raw.timestamp || new Date().toISOString();
  const detail =
    raw.detail ||
    raw.message ||
    (raw.remoteUrl ? `${fallbackDetail} (${raw.remoteUrl})` : fallbackDetail);
  return {
    ok: typeof raw.ok === 'boolean' ? raw.ok : true,
    detail,
    timestamp,
  };
}

export async function runGithubBackup(
  rootPath: string,
  repo: string,
  message?: string
): Promise<BackupRunResult> {
  const timestamp = new Date().toISOString();
  const cleanRepo = repo.trim();

  if (!cleanRepo) {
    return {
      ok: false,
      detail: 'Enter a private GitHub repository name (e.g. cadence-vault) before running backup.',
      timestamp,
    };
  }

  if (!isTauriRuntime()) {
    return {
      ok: false,
      detail:
        'GitHub Private Auto-Backup executes directly from your local workspace folder in the Cadence desktop app (Tauri). Local rolling snapshots remain active here in browser preview.',
      timestamp,
    };
  }

  const commitMessage =
    message?.trim() || `Cadence backup — ${timestamp.slice(0, 16).replace('T', ' ')} UTC`;

  try {
    const res = await tauriInvoke<RawBackupResponse>('backup_workspace_to_github', {
      root: rootPath,
      repo: cleanRepo,
      message: commitMessage,
    });
    return normalizeBackupResult(res, `Backed up workspace to private GitHub repo "${cleanRepo}".`);
  } catch (err) {
    return {
      ok: false,
      detail: formatErrorMessage(err),
      timestamp: new Date().toISOString(),
    };
  }
}

export async function listGithubBackups(
  repo: string,
  limit = 20
): Promise<CloudBackupEntry[]> {
  const cleanRepo = repo.trim();
  if (!cleanRepo || !isTauriRuntime()) {
    return [];
  }
  const entries = await tauriInvoke<CloudBackupEntry[]>('list_github_backups', {
    repo: cleanRepo,
    limit,
  });
  return Array.isArray(entries) ? entries : [];
}

export async function restoreGithubBackup(
  rootPath: string,
  repo: string,
  commitSha: string,
  docPath?: string
): Promise<CloudRestoreResult> {
  const cleanRepo = repo.trim();
  if (!isTauriRuntime()) {
    return {
      ok: false,
      provider: 'github',
      restoredFiles: [],
      detail: 'Restoring GitHub backups runs natively in the Cadence desktop app (Tauri).',
    };
  }
  if (!cleanRepo || !commitSha.trim()) {
    return {
      ok: false,
      provider: 'github',
      restoredFiles: [],
      detail: 'Repository and commit SHA are required to restore a GitHub backup.',
    };
  }
  try {
    return await tauriInvoke<CloudRestoreResult>('restore_github_backup', {
      root: rootPath,
      repo: cleanRepo,
      commitSha: commitSha.trim(),
      docPath: docPath?.trim() || null,
    });
  } catch (err) {
    return {
      ok: false,
      provider: 'github',
      restoredFiles: [],
      detail: formatErrorMessage(err),
    };
  }
}

export async function runDriveBackup(
  rootPath: string,
  folderName: string
): Promise<BackupRunResult> {
  const timestamp = new Date().toISOString();
  const cleanFolder = folderName.trim() || DEFAULT_BACKUP_CONFIG.driveBackupFolder;

  if (!isTauriRuntime()) {
    return {
      ok: false,
      detail:
        'Google Drive Mirror uploads timestamped workspace archives directly from disk in the Cadence desktop app (Tauri). Local rolling snapshots remain active here in browser preview.',
      timestamp,
    };
  }

  try {
    const res = await tauriInvoke<RawBackupResponse>('backup_workspace_to_drive', {
      root: rootPath,
      folderName: cleanFolder,
    });
    return normalizeBackupResult(
      res,
      `Uploaded workspace archive to Google Drive /${cleanFolder}.`
    );
  } catch (err) {
    return {
      ok: false,
      detail: formatErrorMessage(err),
      timestamp: new Date().toISOString(),
    };
  }
}

export async function listDriveBackups(
  folderName: string,
  limit = 20
): Promise<CloudBackupEntry[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  const cleanFolder = folderName.trim() || DEFAULT_BACKUP_CONFIG.driveBackupFolder;
  const entries = await tauriInvoke<CloudBackupEntry[]>('list_drive_backups', {
    folderName: cleanFolder,
    limit,
  });
  return Array.isArray(entries) ? entries : [];
}

export async function restoreDriveBackup(
  rootPath: string,
  fileId: string,
  docPath?: string
): Promise<CloudRestoreResult> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      provider: 'drive',
      restoredFiles: [],
      detail: 'Restoring Google Drive archives runs natively in the Cadence desktop app (Tauri).',
    };
  }
  if (!fileId.trim()) {
    return {
      ok: false,
      provider: 'drive',
      restoredFiles: [],
      detail: 'Google Drive archive file ID is required to restore.',
    };
  }
  try {
    return await tauriInvoke<CloudRestoreResult>('restore_drive_backup', {
      root: rootPath,
      fileId: fileId.trim(),
      docPath: docPath?.trim() || null,
    });
  } catch (err) {
    return {
      ok: false,
      provider: 'drive',
      restoredFiles: [],
      detail: formatErrorMessage(err),
    };
  }
}

export async function startDiskWatcher(
  rootPath: string,
  onExternalChange: (relPath: string) => void
): Promise<() => void> {
  if (!isTauriRuntime() || !rootPath.trim()) {
    return () => {};
  }

  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<string>('cadence://external-change', (event) => {
    if (typeof event.payload === 'string' && event.payload.trim()) {
      onExternalChange(event.payload);
    }
  });

  try {
    await tauriInvoke<void>('start_workspace_watcher', { root: rootPath });
  } catch (err) {
    unlisten();
    throw err;
  }

  return () => {
    unlisten();
  };
}

export async function startWorkspaceWatcher(
  rootPath: string,
  onWorkspaceChanged: (event: WorkspaceChangedEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime() || !rootPath.trim()) {
    return () => {};
  }

  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<WorkspaceChangedEvent>('cadence://workspace-changed', (event) => {
    if (event.payload && typeof event.payload.path === 'string') {
      onWorkspaceChanged(event.payload);
    }
  });

  try {
    await tauriInvoke<void>('start_workspace_watcher', { root: rootPath });
  } catch (err) {
    unlisten();
    throw err;
  }

  return () => {
    unlisten();
  };
}

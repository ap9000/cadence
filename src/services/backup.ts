import type { BackupConfig, SnapshotEntry } from '../types';
import { isTauriRuntime } from './storage';
import {
  isRemoteCompanionCached,
  remoteCreateSnapshot,
  remoteListSnapshots,
} from './remoteClient';

const LS_BACKUP_CONFIG = 'cadence.v1.backupConfig';
const LS_SNAPSHOTS = 'cadence.v1.snapshots';
const MAX_BROWSER_SNAPSHOTS_PER_DOC = 35;

export interface BackupRunResult {
  ok: boolean;
  detail: string;
  timestamp: string;
}

export const DEFAULT_BACKUP_CONFIG: BackupConfig = {
  localAutoSnapshot: true,
  githubAutoBackup: false,
  githubBackupRepo: 'cadence-vault',
  driveAutoBackup: false,
  driveBackupFolder: 'Cadence Backups',
  intervalMinutes: 10,
};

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

function writeBrowserSnapshotStore(store: Record<string, SnapshotEntry[]>): void {
  try {
    localStorage.setItem(LS_SNAPSHOTS, JSON.stringify(store));
  } catch {
    // If browser storage quota is tight, trim older entries across documents and retry once
    const trimmed: Record<string, SnapshotEntry[]> = {};
    for (const [path, entries] of Object.entries(store)) {
      trimmed[path] = entries.slice(0, 12);
    }
    try {
      localStorage.setItem(LS_SNAPSHOTS, JSON.stringify(trimmed));
    } catch {
      // Ignore secondary storage quota failure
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
    // Ignore storage write errors in restricted browser modes
  }
}

export async function createSnapshot(
  rootPath: string,
  docPath: string,
  label: string,
  content: string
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

  const entry: SnapshotEntry = {
    id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    docPath,
    label: cleanLabel,
    source: 'local',
    createdAt: new Date().toISOString(),
    wordCount: countWords(content),
    content,
  };

  const store = readBrowserSnapshotStore();
  const existing = Array.isArray(store[docPath]) ? store[docPath] : [];
  store[docPath] = [entry, ...existing].slice(0, MAX_BROWSER_SNAPSHOTS_PER_DOC);
  writeBrowserSnapshotStore(store);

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
    return normalizeBackupResult(res, `Uploaded workspace archive to Google Drive /${cleanFolder}.`);
  } catch (err) {
    return {
      ok: false,
      detail: formatErrorMessage(err),
      timestamp: new Date().toISOString(),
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

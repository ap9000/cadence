import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Cloud,
  CopyPlus,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  HardDrive,
  History,
  Pin,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BackupConfig,
  ConnectionsState,
  GitRepoStatus,
  SnapshotEntry,
  WorkspaceDocument,
} from '../types';
import {
  type CloudBackupEntry,
  countWords,
  createSnapshot,
  deleteLocalSnapshot,
  formatExactTimestamp,
  formatRelativeTimestamp,
  listDriveBackups,
  listGithubBackups,
  listSnapshots,
  restoreDriveBackup,
  restoreGithubBackup,
  runDriveBackup,
  runGithubBackup,
} from '../services/backup';
import { computeWordDiff } from '../services/diffEngine';
import {
  type GitCommitEntry,
  getGitWorkspaceStatus,
  gitFileHistory,
  gitShowFile,
  isTauriRuntime,
} from '../services/storage';

export interface DraftHistoryDrawerProps {
  rootPath: string;
  doc: WorkspaceDocument;
  backupConfig: BackupConfig;
  connections: ConnectionsState;
  revisionBaselineId?: string;
  gitStatus?: GitRepoStatus;
  onRestoreContent: (content: string, label: string) => void;
  onOpenAsCopy: (content: string, label: string) => void;
  onUpdateBackupConfig: (next: BackupConfig) => void;
  onSetRevisionBaseline?: (snapshotId: string | undefined) => void;
  onWorkspaceRestored?: () => void;
  onClose: () => void;
}

type HistorySourceTab = 'local' | 'github' | 'drive' | 'git';

type FeedbackState = {
  tone: 'notice' | 'error';
  text: string;
} | null;

const SOURCE_LABELS: Record<SnapshotEntry['source'], string> = {
  local: 'Local',
  github: 'GitHub',
  drive: 'Drive',
};

function isNamedMilestone(entry: SnapshotEntry): boolean {
  const lower = (entry.label || '').trim().toLowerCase();
  return lower.length > 0 && !lower.startsWith('auto-snapshot') && !lower.startsWith('auto ');
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DraftHistoryDrawer({
  rootPath,
  doc,
  backupConfig,
  connections,
  revisionBaselineId,
  gitStatus,
  onRestoreContent,
  onOpenAsCopy,
  onUpdateBackupConfig,
  onSetRevisionBaseline,
  onWorkspaceRestored,
  onClose,
}: DraftHistoryDrawerProps) {
  const [sourceTab, setSourceTab] = useState<HistorySourceTab>('local');
  const [snapshots, setSnapshots] = useState<SnapshotEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [scrubbedToLive, setScrubbedToLive] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [milestoneLabel, setMilestoneLabel] = useState<string>('');
  const [savingMilestone, setSavingMilestone] = useState<boolean>(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [runningGithub, setRunningGithub] = useState<boolean>(false);
  const [runningDrive, setRunningDrive] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<'diff' | 'snapshot'>('diff');
  const [feedback, setFeedback] = useState<FeedbackState>(null);

  // Cloud restore state (GitHub Vault & Google Drive)
  const [githubBackups, setGithubBackups] = useState<CloudBackupEntry[]>([]);
  const [loadingGithub, setLoadingGithub] = useState(false);
  const [driveBackups, setDriveBackups] = useState<CloudBackupEntry[]>([]);
  const [loadingDrive, setLoadingDrive] = useState(false);
  const [restoringCloudKey, setRestoringCloudKey] = useState<string | null>(null);
  const [confirmFullRestoreKey, setConfirmFullRestoreKey] = useState<string | null>(null);

  // Local Git history state
  const [probedGitStatus, setProbedGitStatus] = useState<GitRepoStatus | null>(null);
  const effectiveGitStatus = gitStatus ?? probedGitStatus ?? undefined;
  const [gitCommits, setGitCommits] = useState<GitCommitEntry[]>([]);
  const [loadingGit, setLoadingGit] = useState(false);
  const [selectedGitSha, setSelectedGitSha] = useState<string>('');
  const [gitFileCache, setGitFileCache] = useState<Record<string, string>>({});

  const liveWordCount = useMemo(() => countWords(doc.content), [doc.content]);

  // Probe git status if caller didn't supply gitStatus
  useEffect(() => {
    if (gitStatus !== undefined || !isTauriRuntime()) return;
    let cancelled = false;
    getGitWorkspaceStatus(rootPath)
      .then((res) => {
        if (!cancelled) setProbedGitStatus(res);
      })
      .catch(() => {
        // Ignore git probe errors
      });
    return () => {
      cancelled = true;
    };
  }, [gitStatus, rootPath]);

  const loadDocSnapshots = useCallback(async () => {
    setLoading(true);
    try {
      const items = await listSnapshots(rootPath, doc.path);
      setSnapshots(items);
      setSelectedId((prev) => {
        if (prev && items.some((s) => s.id === prev)) return prev;
        return items[0]?.id || '';
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to load snapshots for this document.',
      });
    } finally {
      setLoading(false);
    }
  }, [rootPath, doc.path]);

  useEffect(() => {
    let cancelled = false;
    listSnapshots(rootPath, doc.path)
      .then((items) => {
        if (cancelled) return;
        setSnapshots(items);
        setSelectedId((prev) => {
          if (prev && items.some((s) => s.id === prev)) return prev;
          return items[0]?.id || '';
        });
        setScrubbedToLive(false);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFeedback({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Unable to load snapshots for this document.',
        });
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rootPath, doc.path]);

  // Load GitHub Vault backups
  const loadGithubBackupsList = useCallback(async () => {
    setLoadingGithub(true);
    try {
      const entries = await listGithubBackups(backupConfig.githubBackupRepo, 25);
      setGithubBackups(entries);
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to list GitHub backups.',
      });
    } finally {
      setLoadingGithub(false);
    }
  }, [backupConfig.githubBackupRepo]);

  // Load Google Drive backups
  const loadDriveBackupsList = useCallback(async () => {
    setLoadingDrive(true);
    try {
      const entries = await listDriveBackups(backupConfig.driveBackupFolder, 25);
      setDriveBackups(entries);
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to list Google Drive archives.',
      });
    } finally {
      setLoadingDrive(false);
    }
  }, [backupConfig.driveBackupFolder]);

  // Load Git commit history for current doc
  const loadGitHistoryList = useCallback(async () => {
    setLoadingGit(true);
    try {
      const commits = await gitFileHistory(rootPath, doc.path, 30);
      setGitCommits(commits);
      setSelectedGitSha((prev) => {
        if (prev && commits.some((c) => c.sha === prev)) return prev;
        return commits[0]?.sha || '';
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to load Git history for this file.',
      });
    } finally {
      setLoadingGit(false);
    }
  }, [rootPath, doc.path]);

  const handleSelectSourceTab = useCallback(
    (nextTab: HistorySourceTab) => {
      setSourceTab(nextTab);
      if (nextTab === 'github') {
        void loadGithubBackupsList();
      } else if (nextTab === 'drive') {
        void loadDriveBackupsList();
      } else if (nextTab === 'git') {
        void loadGitHistoryList();
      }
    },
    [loadGithubBackupsList, loadDriveBackupsList, loadGitHistoryList]
  );

  // Load file text for selected Git commit
  useEffect(() => {
    if (sourceTab !== 'git' || !selectedGitSha) return;
    if (Object.prototype.hasOwnProperty.call(gitFileCache, selectedGitSha)) return;
    let cancelled = false;
    gitShowFile(rootPath, doc.path, selectedGitSha)
      .then((content) => {
        if (cancelled) return;
        setGitFileCache((prev) => ({ ...prev, [selectedGitSha]: content }));
      })
      .catch((err) => {
        if (cancelled) return;
        setFeedback({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Unable to read commit contents.',
        });
      });
    return () => {
      cancelled = true;
    };
  }, [sourceTab, selectedGitSha, rootPath, doc.path, gitFileCache]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Chronological array for the Lex-Style Rewind Scrubber (oldest -> newest -> live)
  const chronologicalSnapshots = useMemo(() => [...snapshots].reverse(), [snapshots]);

  const selected = useMemo(
    () => snapshots.find((s) => s.id === selectedId) || snapshots[0] || null,
    [snapshots, selectedId]
  );

  const scrubberMax = chronologicalSnapshots.length; // index === scrubberMax represents Live Draft
  const scrubberValue = useMemo(() => {
    if (chronologicalSnapshots.length === 0) return 0;
    if (scrubbedToLive) return chronologicalSnapshots.length;
    const idx = chronologicalSnapshots.findIndex((s) => s.id === selected?.id);
    return idx >= 0 ? idx : chronologicalSnapshots.length - 1;
  }, [chronologicalSnapshots, scrubbedToLive, selected?.id]);

  const handleScrubChange = (index: number) => {
    if (index >= chronologicalSnapshots.length) {
      setScrubbedToLive(true);
    } else {
      const target = chronologicalSnapshots[index];
      if (target) {
        setScrubbedToLive(false);
        setSelectedId(target.id);
      }
    }
  };

  const selectedGitCommit = useMemo(
    () => gitCommits.find((c) => c.sha === selectedGitSha) || gitCommits[0] || null,
    [gitCommits, selectedGitSha]
  );

  const selectedGitContent = selectedGitCommit ? gitFileCache[selectedGitCommit.sha] : undefined;

  // Unified comparison content for Local or Git tabs
  const activeCompareContent = useMemo(() => {
    if (sourceTab === 'git') {
      return selectedGitContent;
    }
    if (scrubbedToLive) {
      return doc.content;
    }
    return selected?.content;
  }, [sourceTab, selectedGitContent, scrubbedToLive, doc.content, selected?.content]);

  const diffSegments = useMemo(() => {
    if (activeCompareContent === undefined) return [];
    return computeWordDiff(activeCompareContent, doc.content);
  }, [activeCompareContent, doc.content]);

  const diffSummary = useMemo(() => {
    let addedWords = 0;
    let removedWords = 0;
    let hasChanges = false;
    for (const seg of diffSegments) {
      if (seg.type === 'add') {
        hasChanges = true;
        addedWords += countWords(seg.text);
      } else if (seg.type === 'del') {
        hasChanges = true;
        removedWords += countWords(seg.text);
      }
    }
    return { addedWords, removedWords, hasChanges };
  }, [diffSegments]);

  const handleSaveMilestone = async (explicitLabel?: string) => {
    const label =
      (explicitLabel ?? milestoneLabel).trim() ||
      `Milestone — ${formatExactTimestamp(new Date().toISOString())}`;
    setSavingMilestone(true);
    setFeedback(null);
    try {
      const created = await createSnapshot(rootPath, doc.path, label, doc.content);
      setSnapshots((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
      setSelectedId(created.id);
      setScrubbedToLive(false);
      if (explicitLabel === undefined) {
        setMilestoneLabel('');
      }
      onUpdateBackupConfig({
        ...backupConfig,
        lastLocalSnapshotAt: created.createdAt,
      });
      setFeedback({
        tone: 'notice',
        text: `Saved milestone "${created.label}" (${created.wordCount.toLocaleString()} words).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to save milestone snapshot.',
      });
    } finally {
      setSavingMilestone(false);
    }
  };

  const handleDeleteSnapshot = async (snap: SnapshotEntry) => {
    const pinned = isNamedMilestone(snap);
    if (pinned && confirmDeleteId !== snap.id) {
      setConfirmDeleteId(snap.id);
      return;
    }
    setDeletingId(snap.id);
    setConfirmDeleteId(null);
    setFeedback(null);
    try {
      const removed = await deleteLocalSnapshot(rootPath, doc.path, snap.id);
      if (removed) {
        setSnapshots((prev) => {
          const next = prev.filter((s) => s.id !== snap.id);
          if (selectedId === snap.id) {
            setSelectedId(next[0]?.id || '');
          }
          return next;
        });
        if (revisionBaselineId === snap.id && onSetRevisionBaseline) {
          onSetRevisionBaseline(undefined);
        }
        setFeedback({
          tone: 'notice',
          text: `Deleted snapshot "${snap.label}".`,
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to delete snapshot.',
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handleGithubBackupNow = async () => {
    setRunningGithub(true);
    setFeedback(null);
    try {
      const res = await runGithubBackup(
        rootPath,
        backupConfig.githubBackupRepo,
        `Cadence backup: ${doc.name}`
      );
      if (res.ok) {
        onUpdateBackupConfig({
          ...backupConfig,
          lastGithubBackupAt: res.timestamp,
        });
        if (sourceTab === 'github') {
          void loadGithubBackupsList();
        }
      }
      setFeedback({
        tone: res.ok ? 'notice' : 'error',
        text: res.detail,
      });
    } finally {
      setRunningGithub(false);
    }
  };

  const handleDriveBackupNow = async () => {
    setRunningDrive(true);
    setFeedback(null);
    try {
      const res = await runDriveBackup(rootPath, backupConfig.driveBackupFolder);
      if (res.ok) {
        onUpdateBackupConfig({
          ...backupConfig,
          lastDriveBackupAt: res.timestamp,
        });
        if (sourceTab === 'drive') {
          void loadDriveBackupsList();
        }
      }
      setFeedback({
        tone: res.ok ? 'notice' : 'error',
        text: res.detail,
      });
    } finally {
      setRunningDrive(false);
    }
  };

  const handleRestoreCloud = async (
    provider: 'github' | 'drive',
    entry: CloudBackupEntry,
    scope: 'doc' | 'workspace'
  ) => {
    const key = `${provider}:${entry.id}:${scope}`;
    if (scope === 'workspace' && confirmFullRestoreKey !== key) {
      setConfirmFullRestoreKey(key);
      return;
    }
    setConfirmFullRestoreKey(null);
    setRestoringCloudKey(key);
    setFeedback(null);
    try {
      const res =
        provider === 'github'
          ? await restoreGithubBackup(
              rootPath,
              backupConfig.githubBackupRepo,
              entry.id,
              scope === 'doc' ? doc.path : undefined
            )
          : await restoreDriveBackup(
              rootPath,
              entry.id,
              scope === 'doc' ? doc.path : undefined
            );
      setFeedback({
        tone: res.ok ? 'notice' : 'error',
        text: res.detail,
      });
      if (res.ok) {
        onWorkspaceRestored?.();
        void loadDocSnapshots();
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Cloud restore failed.',
      });
    } finally {
      setRestoringCloudKey(null);
    }
  };

  const canRestoreFromFooter =
    (sourceTab === 'local' && Boolean(selected) && !scrubbedToLive) ||
    (sourceTab === 'git' && Boolean(selectedGitCommit) && selectedGitContent !== undefined);

  const handleFooterAction = (mode: 'restore' | 'copy') => {
    if (sourceTab === 'local' && selected && !scrubbedToLive) {
      if (mode === 'restore') {
        onRestoreContent(selected.content, selected.label);
      } else {
        onOpenAsCopy(selected.content, selected.label);
      }
    } else if (sourceTab === 'git' && selectedGitCommit && selectedGitContent !== undefined) {
      const label = `Git ${selectedGitCommit.shortSha}: ${selectedGitCommit.message}`;
      if (mode === 'restore') {
        onRestoreContent(selectedGitContent, label);
      } else {
        onOpenAsCopy(selectedGitContent, label);
      }
    }
  };

  const isSelectedBaseline = Boolean(
    selected && !scrubbedToLive && revisionBaselineId && revisionBaselineId === selected.id
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ maxWidth: 880, maxHeight: '90vh' }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Draft History & Backup"
      >
        {/* Header */}
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <History size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <h2 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>Draft History</span>
                <span className="format-badge" style={{ textTransform: 'none' }}>
                  {doc.path}
                </span>
              </h2>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn icon-only"
            onClick={onClose}
            aria-label="Close Draft History"
          >
            <X size={16} />
          </button>
        </div>

        {/* Source Tabs: Local / GitHub Vault / Google Drive / Git */}
        <div
          className="inspector-tabs"
          style={{ padding: '4px 20px 0', background: 'var(--bg-surface)' }}
        >
          <button
            id="tab-history-local"
            type="button"
            className={`inspector-tab ${sourceTab === 'local' ? 'is-active' : ''}`}
            onClick={() => handleSelectSourceTab('local')}
          >
            <HardDrive size={13} />
            <span>Local ({snapshots.length})</span>
          </button>
          <button
            id="tab-history-github"
            type="button"
            className={`inspector-tab ${sourceTab === 'github' ? 'is-active' : ''}`}
            onClick={() => handleSelectSourceTab('github')}
          >
            <GitBranch size={13} />
            <span>GitHub Vault</span>
          </button>
          <button
            id="tab-history-drive"
            type="button"
            className={`inspector-tab ${sourceTab === 'drive' ? 'is-active' : ''}`}
            onClick={() => handleSelectSourceTab('drive')}
          >
            <Cloud size={13} />
            <span>Google Drive</span>
          </button>
          {effectiveGitStatus?.isRepo && (
            <button
              id="tab-history-git"
              type="button"
              className={`inspector-tab ${sourceTab === 'git' ? 'is-active' : ''}`}
              onClick={() => handleSelectSourceTab('git')}
            >
              <GitCommitHorizontal size={13} />
              <span>Git ({effectiveGitStatus.branch || 'HEAD'})</span>
            </button>
          )}
        </div>

        {/* Body */}
        <div className="modal-body" style={{ gap: 14 }}>
          {/* Top Summary Strip */}
          <div className="history-summary-grid">
            {/* Local Snapshots Tile */}
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-hairline)',
                background: 'var(--bg-surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--ink-primary)',
                  }}
                >
                  <HardDrive size={13} style={{ color: 'var(--accent)' }} />
                  Local Snapshots
                </span>
                <span className="diff-badge">
                  {backupConfig.localAutoSnapshot ? 'Auto ON' : 'Manual'}
                </span>
              </div>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  fontFamily: 'var(--font-mono)',
                  color: 'var(--ink-primary)',
                }}
              >
                {snapshots.length} {snapshots.length === 1 ? 'snapshot' : 'snapshots'}
              </div>
              <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                Last saved:{' '}
                {formatRelativeTimestamp(
                  snapshots[0]?.createdAt || backupConfig.lastLocalSnapshotAt
                )}
              </div>
            </div>

            {/* GitHub Private Backup Tile */}
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-hairline)',
                background: 'var(--bg-surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--ink-primary)',
                  }}
                >
                  <GitBranch size={13} style={{ color: 'var(--ink-secondary)' }} />
                  GitHub Vault
                </span>
                <button
                  id="btn-history-github-backup"
                  type="button"
                  className="secondary-btn"
                  style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                  disabled={runningGithub}
                  onClick={() => void handleGithubBackupNow()}
                >
                  {runningGithub ? 'Backing up…' : 'Backup Now'}
                </button>
              </div>
              <div
                style={{
                  fontSize: 12,
                  fontFamily: 'var(--font-mono)',
                  color: 'var(--ink-secondary)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={backupConfig.githubBackupRepo}
              >
                {connections.github.connected
                  ? `${connections.github.accountLabel ? `${connections.github.accountLabel}/` : ''}${backupConfig.githubBackupRepo}`
                  : backupConfig.githubBackupRepo}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--ink-muted)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                {connections.github.connected ? (
                  <>
                    <CheckCircle2 size={11} style={{ color: 'var(--diff-add-ink)' }} />
                    <span>
                      {backupConfig.lastGithubBackupAt
                        ? `Synced ${formatRelativeTimestamp(backupConfig.lastGithubBackupAt)}`
                        : backupConfig.githubAutoBackup
                          ? `Auto every ${backupConfig.intervalMinutes}m`
                          : 'Connected · Manual'}
                    </span>
                  </>
                ) : (
                  <span>Not connected in Settings</span>
                )}
              </div>
            </div>

            {/* Google Drive Mirror Tile */}
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-hairline)',
                background: 'var(--bg-surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--ink-primary)',
                  }}
                >
                  <Cloud size={13} style={{ color: 'var(--ink-secondary)' }} />
                  Drive Mirror
                </span>
                <button
                  id="btn-history-drive-backup"
                  type="button"
                  className="secondary-btn"
                  style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                  disabled={runningDrive}
                  onClick={() => void handleDriveBackupNow()}
                >
                  {runningDrive ? 'Syncing…' : 'Mirror Now'}
                </button>
              </div>
              <div
                style={{
                  fontSize: 12,
                  fontFamily: 'var(--font-mono)',
                  color: 'var(--ink-secondary)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={`/${backupConfig.driveBackupFolder}`}
              >
                /{backupConfig.driveBackupFolder}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--ink-muted)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                {connections.google.connected ? (
                  <>
                    <CheckCircle2 size={11} style={{ color: 'var(--diff-add-ink)' }} />
                    <span>
                      {backupConfig.lastDriveBackupAt
                        ? `Uploaded ${formatRelativeTimestamp(backupConfig.lastDriveBackupAt)}`
                        : backupConfig.driveAutoBackup
                          ? 'Mirror active'
                          : 'Connected · Manual'}
                    </span>
                  </>
                ) : (
                  <span>Not connected in Settings</span>
                )}
              </div>
            </div>
          </div>

          {/* Feedback banner */}
          {feedback && (
            <div
              className={feedback.tone === 'error' ? 'ai-error' : 'ai-notice'}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <span>{feedback.text}</span>
              <button
                type="button"
                className="icon-btn icon-only"
                style={{ width: 22, height: 22 }}
                onClick={() => setFeedback(null)}
                aria-label="Dismiss message"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* ================= LOCAL TAB ================= */}
          {sourceTab === 'local' && (
            <>
              {/* Milestone Checkpoint Bar */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSaveMilestone();
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <input
                  id="input-milestone-label"
                  type="text"
                  className="studio-input"
                  placeholder="Name a milestone checkpoint (e.g. “Before Act II tighten”, “Pre-editor pass”)…"
                  value={milestoneLabel}
                  onChange={(e) => setMilestoneLabel(e.target.value)}
                />
                <button
                  id="btn-save-milestone"
                  type="submit"
                  className="primary-btn"
                  style={{ flexShrink: 0 }}
                  disabled={savingMilestone}
                >
                  <BookmarkPlus size={14} />
                  <span>{savingMilestone ? 'Saving…' : 'Save Milestone'}</span>
                </button>
              </form>

              {/* Lex-Style Rewind Timeline Scrubber */}
              {chronologicalSnapshots.length > 0 && (
                <div className="rewind-scrubber-bar">
                  <div className="rewind-meta">
                    <span>
                      Oldest: {formatRelativeTimestamp(chronologicalSnapshots[0].createdAt)}
                    </span>
                    <span style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>
                      {scrubbedToLive
                        ? `Live Draft · ${liveWordCount.toLocaleString()}w`
                        : selected
                          ? `${scrubberValue + 1} / ${chronologicalSnapshots.length} · ${selected.label} · ${selected.wordCount.toLocaleString()}w`
                          : ''}
                    </span>
                    <span>Live</span>
                  </div>
                  <input
                    id="input-rewind-scrubber"
                    type="range"
                    className="rewind-slider"
                    aria-label="Rewind snapshot timeline"
                    min={0}
                    max={scrubberMax}
                    step={1}
                    value={scrubberValue}
                    onChange={(e) => handleScrubChange(parseInt(e.target.value, 10))}
                  />
                </div>
              )}

              {/* 2-Column Comparison Area */}
              <div
                className="history-split-grid"
                style={{
                  minHeight: 330,
                  maxHeight: '44vh',
                }}
              >
                {/* Left Column: Snapshot Timeline */}
                <div
                  style={{
                    border: '1px solid var(--border-hairline)',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-surface)',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                      borderBottom: '1px solid var(--border-hairline)',
                    }}
                  >
                    <span className="panel-label">Versions ({snapshots.length})</span>
                    <button
                      type="button"
                      className="icon-btn icon-only"
                      style={{ width: 22, height: 22 }}
                      onClick={() => void loadDocSnapshots()}
                      title="Refresh snapshot list"
                      aria-label="Refresh snapshots"
                    >
                      <RefreshCw size={12} />
                    </button>
                  </div>

                  <div
                    style={{
                      flex: 1,
                      overflowY: 'auto',
                      padding: 6,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    {loading ? (
                      <div
                        style={{
                          padding: 16,
                          fontSize: 12,
                          color: 'var(--ink-muted)',
                          textAlign: 'center',
                        }}
                      >
                        Loading snapshots…
                      </div>
                    ) : snapshots.length === 0 ? (
                      <div
                        style={{
                          padding: '24px 12px',
                          textAlign: 'center',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: 10,
                        }}
                      >
                        <Clock size={20} style={{ color: 'var(--ink-faint)' }} />
                        <div style={{ fontSize: 12, color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
                          No snapshots saved for this draft yet.
                        </div>
                        <button
                          type="button"
                          className="secondary-btn"
                          style={{ height: 28, fontSize: 11.5 }}
                          disabled={savingMilestone}
                          onClick={() => void handleSaveMilestone('Initial checkpoint')}
                        >
                          <BookmarkPlus size={12} />
                          <span>Capture First Snapshot</span>
                        </button>
                      </div>
                    ) : (
                      snapshots.map((snap) => {
                        const isSelected = !scrubbedToLive && snap.id === selected?.id;
                        const isBaseline = Boolean(
                          revisionBaselineId && revisionBaselineId === snap.id
                        );
                        const pinned = isNamedMilestone(snap);
                        const awaitingConfirm = confirmDeleteId === snap.id;
                        const delta = liveWordCount - snap.wordCount;
                        return (
                          <div
                            key={snap.id}
                            style={{
                              borderRadius: 'var(--radius-sm)',
                              border: `1px solid ${isSelected ? 'var(--accent)' : 'transparent'}`,
                              background: isSelected ? 'var(--bg-elevated)' : 'transparent',
                              transition: 'background 120ms ease, border-color 120ms ease',
                            }}
                          >
                            <div
                              role="button"
                              tabIndex={0}
                              onClick={() => {
                                setScrubbedToLive(false);
                                setSelectedId(snap.id);
                                setConfirmDeleteId(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setScrubbedToLive(false);
                                  setSelectedId(snap.id);
                                  setConfirmDeleteId(null);
                                }
                              }}
                              style={{
                                width: '100%',
                                textAlign: 'left',
                                padding: '8px 10px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                                cursor: 'pointer',
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 6,
                                }}
                              >
                                <span
                                  style={{
                                    fontSize: 12.5,
                                    fontWeight: isSelected ? 600 : 500,
                                    color: 'var(--ink-primary)',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                  }}
                                  title={snap.label}
                                >
                                  {pinned && (
                                    <Pin
                                      size={10}
                                      style={{ color: 'var(--accent)', flexShrink: 0 }}
                                    />
                                  )}
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {snap.label}
                                  </span>
                                </span>
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                                  {isBaseline && (
                                    <span
                                      className="diff-badge"
                                      style={{ fontSize: 9.5, padding: '1px 5px' }}
                                      title="Active * Margin Stars baseline"
                                    >
                                      * Stars
                                    </span>
                                  )}
                                  <span
                                    className="format-badge"
                                    style={{ fontSize: 9.5, padding: '1px 5px' }}
                                  >
                                    {SOURCE_LABELS[snap.source]}
                                  </span>
                                </div>
                              </div>
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  fontSize: 11,
                                  color: 'var(--ink-muted)',
                                  fontFamily: 'var(--font-mono)',
                                }}
                              >
                                <span title={formatExactTimestamp(snap.createdAt)}>
                                  {formatRelativeTimestamp(snap.createdAt)}
                                </span>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                  <span>
                                    {snap.wordCount.toLocaleString()}w
                                    {delta !== 0 && (
                                      <span
                                        style={{
                                          marginLeft: 5,
                                          color:
                                            delta > 0
                                              ? 'var(--diff-add-ink)'
                                              : 'var(--diff-del-ink)',
                                        }}
                                      >
                                        {delta > 0 ? `+${delta}` : delta}
                                      </span>
                                    )}
                                  </span>
                                  <button
                                    type="button"
                                    className="mini-action"
                                    disabled={deletingId === snap.id}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleDeleteSnapshot(snap);
                                    }}
                                    title={
                                      pinned
                                        ? awaitingConfirm
                                          ? 'Click again to confirm deleting pinned milestone'
                                          : 'Delete pinned milestone (requires confirmation)'
                                        : 'Delete snapshot'
                                    }
                                    aria-label={`Delete snapshot ${snap.label}`}
                                    style={
                                      awaitingConfirm
                                        ? {
                                            width: 'auto',
                                            padding: '0 6px',
                                            fontSize: 10,
                                            color: 'var(--diff-del-ink)',
                                            background: 'var(--diff-del-bg)',
                                          }
                                        : undefined
                                    }
                                  >
                                    {awaitingConfirm ? 'Confirm?' : <Trash2 size={11} />}
                                  </button>
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Right Column: Inline Word Diff & Restore */}
                <div
                  style={{
                    border: '1px solid var(--border-hairline)',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-canvas)',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    minWidth: 0,
                  }}
                >
                  {scrubbedToLive ? (
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 24,
                        gap: 8,
                        textAlign: 'center',
                      }}
                    >
                      <Sparkles size={18} style={{ color: 'var(--accent)' }} />
                      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-primary)' }}>
                        Current Live Draft ({liveWordCount.toLocaleString()} words)
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--ink-muted)', maxWidth: 340 }}>
                        Scrub left on the timeline above or pick any snapshot on the left to inspect
                        word-level changes.
                      </div>
                    </div>
                  ) : selected ? (
                    <>
                      {/* Diff Toolbar */}
                      <div
                        style={{
                          padding: '8px 12px',
                          borderBottom: '1px solid var(--border-hairline)',
                          background: 'var(--bg-surface)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: 600,
                              color: 'var(--ink-primary)',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {selected.label}
                          </div>
                          <div
                            style={{
                              fontSize: 11,
                              color: 'var(--ink-muted)',
                              fontFamily: 'var(--font-mono)',
                              marginTop: 2,
                            }}
                          >
                            {formatExactTimestamp(selected.createdAt)} ·{' '}
                            {selected.wordCount.toLocaleString()}w vs{' '}
                            {liveWordCount.toLocaleString()}w live
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          {onSetRevisionBaseline && (
                            <button
                              id="btn-history-revision-stars"
                              type="button"
                              className={isSelectedBaseline ? 'primary-btn' : 'secondary-btn'}
                              style={{ height: 26, padding: '0 9px', fontSize: 11 }}
                              onClick={() =>
                                onSetRevisionBaseline(isSelectedBaseline ? undefined : selected.id)
                              }
                              title="Show right-margin * revision stars in the editor for lines changed since this snapshot"
                            >
                              {isSelectedBaseline
                                ? '* Margin Stars Active'
                                : 'Compare Live with * Margin Stars'}
                            </button>
                          )}
                          <button
                            type="button"
                            className={`filter-tab ${viewMode === 'diff' ? 'is-active' : ''}`}
                            style={{ flex: 'none', padding: '0 9px' }}
                            onClick={() => setViewMode('diff')}
                          >
                            Diff vs Live
                          </button>
                          <button
                            type="button"
                            className={`filter-tab ${viewMode === 'snapshot' ? 'is-active' : ''}`}
                            style={{ flex: 'none', padding: '0 9px' }}
                            onClick={() => setViewMode('snapshot')}
                          >
                            Snapshot Text
                          </button>
                        </div>
                      </div>

                      {/* Diff Legend / Summary Bar */}
                      {viewMode === 'diff' && (
                        <div
                          style={{
                            padding: '6px 12px',
                            borderBottom: '1px solid var(--border-hairline)',
                            background: 'var(--bg-elevated)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            flexWrap: 'wrap',
                            fontSize: 11,
                            fontFamily: 'var(--font-mono)',
                            color: 'var(--ink-muted)',
                          }}
                        >
                          {diffSummary.hasChanges ? (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <span className="diff-seg-del">
                                -{diffSummary.removedWords}w in snapshot
                              </span>
                              <span className="diff-seg-add">
                                +{diffSummary.addedWords}w in live draft
                              </span>
                            </div>
                          ) : (
                            <span style={{ color: 'var(--diff-add-ink)' }}>
                              Identical to current live draft
                            </span>
                          )}
                          <span>Comparing snapshot → live</span>
                        </div>
                      )}

                      {/* Diff / Content Body */}
                      <div
                        style={{
                          flex: 1,
                          overflowY: 'auto',
                          padding: '14px 16px',
                          fontFamily: 'var(--font-mono)',
                          fontSize: 13,
                          lineHeight: 1.74,
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        {viewMode === 'diff' ? (
                          diffSegments.length === 0 ? (
                            <span style={{ color: 'var(--ink-muted)', fontStyle: 'italic' }}>
                              (Empty document)
                            </span>
                          ) : (
                            diffSegments.map((seg, idx) => {
                              if (seg.type === 'del') {
                                return (
                                  <span key={idx} className="diff-seg-del">
                                    {seg.text}
                                  </span>
                                );
                              }
                              if (seg.type === 'add') {
                                return (
                                  <span key={idx} className="diff-seg-add">
                                    {seg.text}
                                  </span>
                                );
                              }
                              return <span key={idx}>{seg.text}</span>;
                            })
                          )
                        ) : selected.content ? (
                          selected.content
                        ) : (
                          <span style={{ color: 'var(--ink-muted)', fontStyle: 'italic' }}>
                            (Empty snapshot)
                          </span>
                        )}
                      </div>
                    </>
                  ) : (
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 24,
                        fontSize: 12.5,
                        color: 'var(--ink-muted)',
                        textAlign: 'center',
                      }}
                    >
                      Save a milestone or select a snapshot on the left to inspect word-level
                      changes against your current draft.
                    </div>
                  )}
                </div>
              </div>
            </>
          )}

          {/* ================= GITHUB VAULT TAB ================= */}
          {sourceTab === 'github' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                  Commits in private backup repo{' '}
                  <code style={{ fontFamily: 'var(--font-mono)' }}>
                    {backupConfig.githubBackupRepo}
                  </code>
                </span>
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ height: 28, fontSize: 11.5 }}
                  disabled={loadingGithub}
                  onClick={() => void loadGithubBackupsList()}
                >
                  <RefreshCw size={12} />
                  <span>{loadingGithub ? 'Refreshing…' : 'Refresh'}</span>
                </button>
              </div>

              {loadingGithub ? (
                <div style={{ padding: 24, textAlign: 'center', fontSize: 12, color: 'var(--ink-muted)' }}>
                  Loading GitHub Vault history…
                </div>
              ) : githubBackups.length === 0 ? (
                <div className="voice-summary-card" style={{ padding: 18, textAlign: 'center' }}>
                  {!isTauriRuntime()
                    ? 'Browsing and restoring GitHub Vault commits runs natively in the Cadence desktop app.'
                    : !connections.github.connected
                      ? 'Connect GitHub in Settings → Connections to browse and restore cloud backups.'
                      : 'No GitHub Vault commits found yet. Click “Backup Now” above to create your first backup.'}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '46vh', overflowY: 'auto' }}>
                  {githubBackups.map((entry) => {
                    const docKey = `github:${entry.id}:doc`;
                    const wsKey = `github:${entry.id}:workspace`;
                    const confirmingWs = confirmFullRestoreKey === wsKey;
                    return (
                      <div key={entry.id} className="cloud-backup-row">
                        <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-primary)' }}>
                              {entry.label}
                            </span>
                            <span className="format-badge" style={{ fontSize: 10 }}>
                              {entry.id.slice(0, 7)}
                            </span>
                          </div>
                          <div
                            style={{
                              fontSize: 11,
                              color: 'var(--ink-muted)',
                              fontFamily: 'var(--font-mono)',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              flexWrap: 'wrap',
                            }}
                          >
                            <span title={formatExactTimestamp(entry.createdAt)}>
                              {formatRelativeTimestamp(entry.createdAt)} ·{' '}
                              {formatExactTimestamp(entry.createdAt)}
                            </span>
                            {entry.url && (
                              <a
                                href={entry.url}
                                target="_blank"
                                rel="noreferrer"
                                className="text-link-btn"
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}
                              >
                                <span>View commit</span>
                                <ExternalLink size={10} />
                              </a>
                            )}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="secondary-btn"
                            style={{ height: 28, fontSize: 11.5 }}
                            disabled={restoringCloudKey !== null}
                            onClick={() => void handleRestoreCloud('github', entry, 'doc')}
                          >
                            <RotateCcw size={12} />
                            <span>
                              {restoringCloudKey === docKey ? 'Restoring…' : 'Restore This Doc'}
                            </span>
                          </button>
                          <button
                            type="button"
                            className={confirmingWs ? 'primary-btn' : 'secondary-btn'}
                            style={{ height: 28, fontSize: 11.5 }}
                            disabled={restoringCloudKey !== null}
                            onClick={() => void handleRestoreCloud('github', entry, 'workspace')}
                          >
                            <span>
                              {restoringCloudKey === wsKey
                                ? 'Restoring…'
                                : confirmingWs
                                  ? 'Confirm Full Restore'
                                  : 'Restore Workspace'}
                            </span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ================= GOOGLE DRIVE TAB ================= */}
          {sourceTab === 'drive' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                  Archives stored in Google Drive{' '}
                  <code style={{ fontFamily: 'var(--font-mono)' }}>
                    /{backupConfig.driveBackupFolder}
                  </code>
                </span>
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ height: 28, fontSize: 11.5 }}
                  disabled={loadingDrive}
                  onClick={() => void loadDriveBackupsList()}
                >
                  <RefreshCw size={12} />
                  <span>{loadingDrive ? 'Refreshing…' : 'Refresh'}</span>
                </button>
              </div>

              {loadingDrive ? (
                <div style={{ padding: 24, textAlign: 'center', fontSize: 12, color: 'var(--ink-muted)' }}>
                  Loading Google Drive archives…
                </div>
              ) : driveBackups.length === 0 ? (
                <div className="voice-summary-card" style={{ padding: 18, textAlign: 'center' }}>
                  {!isTauriRuntime()
                    ? 'Browsing and restoring Google Drive archives runs natively in the Cadence desktop app.'
                    : !connections.google.connected
                      ? 'Connect Google in Settings → Connections to browse and restore Drive archives.'
                      : 'No Google Drive archives found yet. Click “Mirror Now” above to upload one.'}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '46vh', overflowY: 'auto' }}>
                  {driveBackups.map((entry) => {
                    const docKey = `drive:${entry.id}:doc`;
                    const wsKey = `drive:${entry.id}:workspace`;
                    const confirmingWs = confirmFullRestoreKey === wsKey;
                    const sizeStr = formatBytes(entry.size);
                    return (
                      <div key={entry.id} className="cloud-backup-row">
                        <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-primary)' }}>
                            {entry.label}
                          </span>
                          <div
                            style={{
                              fontSize: 11,
                              color: 'var(--ink-muted)',
                              fontFamily: 'var(--font-mono)',
                            }}
                          >
                            {formatRelativeTimestamp(entry.createdAt)} ·{' '}
                            {formatExactTimestamp(entry.createdAt)}
                            {sizeStr ? ` · ${sizeStr}` : ''}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="secondary-btn"
                            style={{ height: 28, fontSize: 11.5 }}
                            disabled={restoringCloudKey !== null}
                            onClick={() => void handleRestoreCloud('drive', entry, 'doc')}
                          >
                            <RotateCcw size={12} />
                            <span>
                              {restoringCloudKey === docKey ? 'Restoring…' : 'Restore This Doc'}
                            </span>
                          </button>
                          <button
                            type="button"
                            className={confirmingWs ? 'primary-btn' : 'secondary-btn'}
                            style={{ height: 28, fontSize: 11.5 }}
                            disabled={restoringCloudKey !== null}
                            onClick={() => void handleRestoreCloud('drive', entry, 'workspace')}
                          >
                            <span>
                              {restoringCloudKey === wsKey
                                ? 'Restoring…'
                                : confirmingWs
                                  ? 'Confirm Full Restore'
                                  : 'Restore Workspace'}
                            </span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ================= LOCAL GIT TAB ================= */}
          {sourceTab === 'git' && effectiveGitStatus?.isRepo && (
            <div
              className="history-split-grid"
              style={{
                minHeight: 330,
                maxHeight: '46vh',
              }}
            >
              {/* Left Column: Git Commits */}
              <div
                style={{
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-surface)',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    borderBottom: '1px solid var(--border-hairline)',
                  }}
                >
                  <span className="panel-label">Git Commits ({gitCommits.length})</span>
                  <button
                    type="button"
                    className="icon-btn icon-only"
                    style={{ width: 22, height: 22 }}
                    onClick={() => void loadGitHistoryList()}
                    title="Refresh Git commits"
                    aria-label="Refresh Git commits"
                  >
                    <RefreshCw size={12} />
                  </button>
                </div>

                <div
                  style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: 6,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  {loadingGit ? (
                    <div style={{ padding: 16, fontSize: 12, color: 'var(--ink-muted)', textAlign: 'center' }}>
                      Loading Git log…
                    </div>
                  ) : gitCommits.length === 0 ? (
                    <div style={{ padding: 18, fontSize: 12, color: 'var(--ink-muted)', textAlign: 'center' }}>
                      No Git commits found for {doc.path} yet.
                    </div>
                  ) : (
                    gitCommits.map((commit) => {
                      const isSelected = commit.sha === selectedGitCommit?.sha;
                      return (
                        <button
                          key={commit.sha}
                          type="button"
                          onClick={() => setSelectedGitSha(commit.sha)}
                          style={{
                            width: '100%',
                            textAlign: 'left',
                            padding: '8px 10px',
                            borderRadius: 'var(--radius-sm)',
                            border: `1px solid ${isSelected ? 'var(--accent)' : 'transparent'}`,
                            background: isSelected ? 'var(--bg-elevated)' : 'transparent',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 6,
                            }}
                          >
                            <span
                              style={{
                                fontSize: 12.5,
                                fontWeight: isSelected ? 600 : 500,
                                color: 'var(--ink-primary)',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                              title={commit.message}
                            >
                              {commit.message}
                            </span>
                            <span
                              className="format-badge"
                              style={{ fontSize: 9.5, padding: '1px 5px', flexShrink: 0 }}
                            >
                              {commit.shortSha}
                            </span>
                          </div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              fontSize: 11,
                              color: 'var(--ink-muted)',
                              fontFamily: 'var(--font-mono)',
                            }}
                          >
                            <span>{commit.author}</span>
                            <span>{formatRelativeTimestamp(commit.date)}</span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right Column: Git Commit Diff */}
              <div
                style={{
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--bg-canvas)',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                  minWidth: 0,
                }}
              >
                {selectedGitCommit ? (
                  <>
                    <div
                      style={{
                        padding: '8px 12px',
                        borderBottom: '1px solid var(--border-hairline)',
                        background: 'var(--bg-surface)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            color: 'var(--ink-primary)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {selectedGitCommit.message}
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: 'var(--ink-muted)',
                            fontFamily: 'var(--font-mono)',
                            marginTop: 2,
                          }}
                        >
                          {selectedGitCommit.shortSha} · {selectedGitCommit.author} ·{' '}
                          {formatExactTimestamp(selectedGitCommit.date)}
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button
                          type="button"
                          className={`filter-tab ${viewMode === 'diff' ? 'is-active' : ''}`}
                          style={{ flex: 'none', padding: '0 9px' }}
                          onClick={() => setViewMode('diff')}
                        >
                          Diff vs Live
                        </button>
                        <button
                          type="button"
                          className={`filter-tab ${viewMode === 'snapshot' ? 'is-active' : ''}`}
                          style={{ flex: 'none', padding: '0 9px' }}
                          onClick={() => setViewMode('snapshot')}
                        >
                          Commit Text
                        </button>
                      </div>
                    </div>

                    <div
                      style={{
                        flex: 1,
                        overflowY: 'auto',
                        padding: '14px 16px',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 13,
                        lineHeight: 1.74,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      {selectedGitContent === undefined ? (
                        <span style={{ color: 'var(--ink-muted)' }}>Loading revision…</span>
                      ) : viewMode === 'diff' ? (
                        diffSegments.map((seg, idx) => {
                          if (seg.type === 'del') {
                            return (
                              <span key={idx} className="diff-seg-del">
                                {seg.text}
                              </span>
                            );
                          }
                          if (seg.type === 'add') {
                            return (
                              <span key={idx} className="diff-seg-add">
                                {seg.text}
                              </span>
                            );
                          }
                          return <span key={idx}>{seg.text}</span>;
                        })
                      ) : (
                        selectedGitContent
                      )}
                    </div>
                  </>
                ) : (
                  <div
                    style={{
                      flex: 1,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: 24,
                      fontSize: 12.5,
                      color: 'var(--ink-muted)',
                      textAlign: 'center',
                    }}
                  >
                    Select a Git commit on the left to inspect changes against your live draft.
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="modal-footer"
          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11.5,
              color: 'var(--ink-muted)',
            }}
          >
            <ShieldCheck size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span>Your current live draft is automatically snapshotted before restoring.</span>
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              id="btn-history-open-copy"
              type="button"
              className="secondary-btn"
              disabled={!canRestoreFromFooter}
              onClick={() => handleFooterAction('copy')}
            >
              <CopyPlus size={13} />
              <span>Open as Copy</span>
            </button>
            <button
              id="btn-history-restore"
              type="button"
              className="primary-btn"
              disabled={!canRestoreFromFooter}
              onClick={() => handleFooterAction('restore')}
            >
              <RotateCcw size={13} />
              <span>Restore This Version</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

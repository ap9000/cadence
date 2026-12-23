import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Cloud,
  CopyPlus,
  GitBranch,
  HardDrive,
  History,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  BackupConfig,
  ConnectionsState,
  SnapshotEntry,
  WorkspaceDocument,
} from '../types';
import {
  countWords,
  createSnapshot,
  formatExactTimestamp,
  formatRelativeTimestamp,
  listSnapshots,
  runDriveBackup,
  runGithubBackup,
} from '../services/backup';
import { computeWordDiff } from '../services/diffEngine';

interface DraftHistoryDrawerProps {
  rootPath: string;
  doc: WorkspaceDocument;
  backupConfig: BackupConfig;
  connections: ConnectionsState;
  onRestoreContent: (content: string, label: string) => void;
  onOpenAsCopy: (content: string, label: string) => void;
  onUpdateBackupConfig: (next: BackupConfig) => void;
  onClose: () => void;
}

type FeedbackState = {
  tone: 'notice' | 'error';
  text: string;
} | null;

const SOURCE_LABELS: Record<SnapshotEntry['source'], string> = {
  local: 'Local',
  github: 'GitHub',
  drive: 'Drive',
};

export function DraftHistoryDrawer({
  rootPath,
  doc,
  backupConfig,
  connections,
  onRestoreContent,
  onOpenAsCopy,
  onUpdateBackupConfig,
  onClose,
}: DraftHistoryDrawerProps) {
  const [snapshots, setSnapshots] = useState<SnapshotEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [milestoneLabel, setMilestoneLabel] = useState<string>('');
  const [savingMilestone, setSavingMilestone] = useState<boolean>(false);
  const [runningGithub, setRunningGithub] = useState<boolean>(false);
  const [runningDrive, setRunningDrive] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<'diff' | 'snapshot'>('diff');
  const [feedback, setFeedback] = useState<FeedbackState>(null);

  const liveWordCount = useMemo(() => countWords(doc.content), [doc.content]);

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

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const selected = useMemo(
    () => snapshots.find((s) => s.id === selectedId) || snapshots[0] || null,
    [snapshots, selectedId]
  );

  const diffSegments = useMemo(() => {
    if (!selected) return [];
    return computeWordDiff(selected.content, doc.content);
  }, [selected, doc.content]);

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
    const label = (explicitLabel ?? milestoneLabel).trim() || `Milestone — ${formatExactTimestamp(new Date().toISOString())}`;
    setSavingMilestone(true);
    setFeedback(null);
    try {
      const created = await createSnapshot(rootPath, doc.path, label, doc.content);
      setSnapshots((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
      setSelectedId(created.id);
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
      }
      setFeedback({
        tone: res.ok ? 'notice' : 'error',
        text: res.detail,
      });
    } finally {
      setRunningDrive(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ maxWidth: 860, maxHeight: '88vh' }}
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
            className="icon-btn icon-only"
            onClick={onClose}
            aria-label="Close Draft History"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="modal-body" style={{ gap: 14 }}>
          {/* Top Summary Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 10,
            }}
          >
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
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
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
              <div style={{ fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--ink-primary)' }}>
                {snapshots.length} {snapshots.length === 1 ? 'snapshot' : 'snapshots'}
              </div>
              <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                Last saved: {formatRelativeTimestamp(snapshots[0]?.createdAt || backupConfig.lastLocalSnapshotAt)}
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
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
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
                  GitHub Private
                </span>
                <button
                  id="btn-history-github-backup"
                  className="secondary-btn"
                  style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                  disabled={runningGithub}
                  onClick={handleGithubBackupNow}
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
              <div style={{ fontSize: 11, color: 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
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
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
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
                  className="secondary-btn"
                  style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                  disabled={runningDrive}
                  onClick={handleDriveBackupNow}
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
              <div style={{ fontSize: 11, color: 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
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
                className="icon-btn icon-only"
                style={{ width: 22, height: 22 }}
                onClick={() => setFeedback(null)}
                aria-label="Dismiss message"
              >
                <X size={13} />
              </button>
            </div>
          )}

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

          {/* 2-Column Comparison Area */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '264px minmax(0, 1fr)',
              gap: 14,
              minHeight: 360,
              maxHeight: '48vh',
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
                  <div style={{ padding: 16, fontSize: 12, color: 'var(--ink-muted)', textAlign: 'center' }}>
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
                    const isSelected = snap.id === selected?.id;
                    const delta = liveWordCount - snap.wordCount;
                    return (
                      <button
                        key={snap.id}
                        type="button"
                        onClick={() => setSelectedId(snap.id)}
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
                          transition: 'background 120ms ease, border-color 120ms ease',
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
                            title={snap.label}
                          >
                            {snap.label}
                          </span>
                          <span
                            className="format-badge"
                            style={{ fontSize: 9.5, padding: '1px 5px', flexShrink: 0 }}
                          >
                            {SOURCE_LABELS[snap.source]}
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
                          <span title={formatExactTimestamp(snap.createdAt)}>
                            {formatRelativeTimestamp(snap.createdAt)}
                          </span>
                          <span>
                            {snap.wordCount.toLocaleString()}w
                            {delta !== 0 && (
                              <span
                                style={{
                                  marginLeft: 5,
                                  color: delta > 0 ? 'var(--diff-add-ink)' : 'var(--diff-del-ink)',
                                }}
                              >
                                {delta > 0 ? `+${delta}` : delta}
                              </span>
                            )}
                          </span>
                        </div>
                      </button>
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
              {selected ? (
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
                      gap: 10,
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
                        {formatExactTimestamp(selected.createdAt)} · {selected.wordCount.toLocaleString()}w vs{' '}
                        {liveWordCount.toLocaleString()}w live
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
                        fontSize: 11,
                        fontFamily: 'var(--font-mono)',
                        color: 'var(--ink-muted)',
                      }}
                    >
                      {diffSummary.hasChanges ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span className="diff-seg-del">-{diffSummary.removedWords}w in snapshot</span>
                          <span className="diff-seg-add">+{diffSummary.addedWords}w in live draft</span>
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
                  Save a milestone or select a snapshot on the left to inspect word-level changes against your current draft.
                </div>
              )}
            </div>
          </div>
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
              className="secondary-btn"
              disabled={!selected}
              onClick={() => {
                if (!selected) return;
                onOpenAsCopy(selected.content, selected.label);
              }}
            >
              <CopyPlus size={13} />
              <span>Open as Copy</span>
            </button>
            <button
              id="btn-history-restore"
              className="primary-btn"
              disabled={!selected}
              onClick={() => {
                if (!selected) return;
                onRestoreContent(selected.content, selected.label);
              }}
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

import { useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  CloudUpload,
  GitBranch,
  HardDrive,
  History,
  Link2,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { BackupConfig, ConnectionsState, GitRepoStatus } from '../types';
import {
  formatExactTimestamp,
  formatRelativeTimestamp,
  runDriveBackup,
  runGithubBackup,
} from '../services/backup';
import { isTauriRuntime } from '../services/storage';

export interface BackupSettingsPanelProps {
  rootPath: string;
  backupConfig: BackupConfig;
  connections: ConnectionsState;
  gitStatus?: GitRepoStatus;
  onUpdateBackupConfig: (next: BackupConfig) => void;
  onOpenConnections: () => void;
  onOpenHistory?: () => void;
}

type StatusBanner = {
  tone: 'notice' | 'error';
  text: string;
  timestamp: string;
  actionLabel?: string;
  onAction?: () => void;
} | null;

const INTERVAL_OPTIONS = [
  { value: 5, label: 'Every 5 minutes' },
  { value: 10, label: 'Every 10 minutes' },
  { value: 15, label: 'Every 15 minutes' },
  { value: 30, label: 'Every 30 minutes' },
  { value: 60, label: 'Every 60 minutes' },
];

export function BackupSettingsPanel({
  rootPath,
  backupConfig,
  connections,
  gitStatus,
  onUpdateBackupConfig,
  onOpenConnections,
  onOpenHistory,
}: BackupSettingsPanelProps) {
  const [runningGithub, setRunningGithub] = useState(false);
  const [runningDrive, setRunningDrive] = useState(false);
  const [statusBanner, setStatusBanner] = useState<StatusBanner>(null);

  const isDesktop = isTauriRuntime();
  const githubConnected = connections.github.connected;
  const googleConnected = connections.google.connected;

  const updateConfig = (patch: Partial<BackupConfig>) => {
    onUpdateBackupConfig({ ...backupConfig, ...patch });
  };

  const handleGithubBackupNow = async () => {
    if (!githubConnected) {
      setStatusBanner({
        tone: 'error',
        text: 'Connect your GitHub account first to push private workspace backups.',
        timestamp: new Date().toISOString(),
        actionLabel: 'Open Connections',
        onAction: onOpenConnections,
      });
      return;
    }

    setRunningGithub(true);
    setStatusBanner(null);
    try {
      const res = await runGithubBackup(rootPath, backupConfig.githubBackupRepo);
      if (res.ok) {
        updateConfig({ lastGithubBackupAt: res.timestamp });
      }
      setStatusBanner({
        tone: res.ok ? 'notice' : 'error',
        text: res.detail,
        timestamp: res.timestamp,
      });
    } finally {
      setRunningGithub(false);
    }
  };

  const handleDriveBackupNow = async () => {
    if (!googleConnected) {
      setStatusBanner({
        tone: 'error',
        text: 'Connect your Google account first to upload workspace snapshots to Google Drive.',
        timestamp: new Date().toISOString(),
        actionLabel: 'Open Connections',
        onAction: onOpenConnections,
      });
      return;
    }

    setRunningDrive(true);
    setStatusBanner(null);
    try {
      const res = await runDriveBackup(rootPath, backupConfig.driveBackupFolder);
      if (res.ok) {
        updateConfig({ lastDriveBackupAt: res.timestamp });
      }
      setStatusBanner({
        tone: res.ok ? 'notice' : 'error',
        text: res.detail,
        timestamp: res.timestamp,
      });
    } finally {
      setRunningDrive(false);
    }
  };

  const intervalValues = INTERVAL_OPTIONS.some((o) => o.value === backupConfig.intervalMinutes)
    ? INTERVAL_OPTIONS
    : [
        ...INTERVAL_OPTIONS,
        { value: backupConfig.intervalMinutes, label: `Every ${backupConfig.intervalMinutes} minutes` },
      ].sort((a, b) => a.value - b.value);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Live Status / Feedback Banner */}
      {statusBanner && (
        <div
          className={statusBanner.tone === 'error' ? 'ai-error' : 'ai-notice'}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span>{statusBanner.text}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11, opacity: 0.85 }}>
              <span style={{ fontFamily: 'var(--font-mono)' }}>
                {formatExactTimestamp(statusBanner.timestamp)}
              </span>
              {statusBanner.actionLabel && statusBanner.onAction && (
                <button
                  type="button"
                  className="text-link-btn"
                  onClick={statusBanner.onAction}
                >
                  {statusBanner.actionLabel} →
                </button>
              )}
            </div>
          </div>
          <button
            type="button"
            className="icon-btn icon-only"
            style={{ width: 22, height: 22, flexShrink: 0 }}
            onClick={() => setStatusBanner(null)}
            aria-label="Dismiss backup status"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Quick Cloud Restore Entry */}
      {onOpenHistory && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border-hairline)',
            background: 'var(--bg-elevated)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-primary)' }}>
              Version Rewind &amp; Cloud Restore
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
              Scrub local snapshots or restore documents from GitHub Vault, Google Drive, or Git.
            </span>
          </div>
          <button
            id="btn-browse-cloud-backups"
            type="button"
            className="secondary-btn"
            onClick={onOpenHistory}
          >
            <History size={13} />
            <span>Browse &amp; Restore Cloud Backups</span>
          </button>
        </div>
      )}

      {/* Optional Local Git Repository Status Card */}
      {gitStatus && (
        <section
          style={{
            padding: 14,
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border-hairline)',
            background: 'var(--bg-surface)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <GitBranch size={15} style={{ color: 'var(--accent)' }} />
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-primary)' }}>
                Local Git Repository
              </span>
            </div>
            {gitStatus.isRepo ? (
              <span className="local-tool-badge is-ready">
                <span className="local-tool-dot" />
                <span>{gitStatus.branch || 'HEAD'}</span>
              </span>
            ) : (
              <span className="local-tool-badge is-missing">Not a Git repo</span>
            )}
          </div>

          {gitStatus.isRepo ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
                fontSize: 11.5,
                color: 'var(--ink-secondary)',
              }}
            >
              <span>
                {gitStatus.dirtyCount === 0
                  ? 'Working tree is clean.'
                  : `${gitStatus.dirtyCount} uncommitted ${gitStatus.dirtyCount === 1 ? 'change' : 'changes'}.`}
                {typeof gitStatus.ahead === 'number' && gitStatus.ahead > 0
                  ? ` · ${gitStatus.ahead} ahead`
                  : ''}
                {typeof gitStatus.behind === 'number' && gitStatus.behind > 0
                  ? ` · ${gitStatus.behind} behind`
                  : ''}
              </span>
              {onOpenHistory && (
                <button
                  type="button"
                  className="text-link-btn"
                  onClick={onOpenHistory}
                >
                  Inspect Git history →
                </button>
              )}
            </div>
          ) : (
            <span className="field-help">
              Initialize Git in your workspace folder to browse commit history and diff revisions directly inside Draft History.
            </span>
          )}
        </section>
      )}

      {/* 1. Local Rolling Snapshots */}
      <section
        style={{
          padding: 14,
          borderRadius: 'var(--radius-md)',
          border: '1px solid var(--border-hairline)',
          background: 'var(--bg-surface)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <HardDrive size={15} style={{ color: 'var(--accent)' }} />
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-primary)' }}>
              Local Rolling Snapshots
            </span>
          </div>
          <span className="diff-badge">
            {backupConfig.localAutoSnapshot ? 'Enabled' : 'Paused'}
          </span>
        </div>

        <label
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            fontSize: 12.5,
            color: 'var(--ink-primary)',
            cursor: 'pointer',
          }}
        >
          <input
            id="chk-local-auto-snapshot"
            type="checkbox"
            checked={backupConfig.localAutoSnapshot}
            onChange={(e) => updateConfig({ localAutoSnapshot: e.target.checked })}
            style={{ marginTop: 2 }}
          />
          <span>
            Auto-snapshot before AI rewrite accepts, publishing drafts, and version restores
          </span>
        </label>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            fontSize: 11,
            color: 'var(--ink-muted)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <ShieldCheck size={12} style={{ color: 'var(--accent)' }} />
            <span>
              {isDesktop
                ? `Stored locally inside ${rootPath}/.cadence/snapshots/ (up to 50 per draft; named milestones protected).`
                : 'Stored locally in browser preview (up to 35 snapshots per draft).'}
            </span>
          </span>
          {backupConfig.lastLocalSnapshotAt && (
            <span
              style={{ fontFamily: 'var(--font-mono)' }}
              title={formatExactTimestamp(backupConfig.lastLocalSnapshotAt)}
            >
              Last snapshot: {formatRelativeTimestamp(backupConfig.lastLocalSnapshotAt)}
            </span>
          )}
        </div>
      </section>

      {/* 2. GitHub Private Auto-Backup */}
      <section
        style={{
          padding: 14,
          borderRadius: 'var(--radius-md)',
          border: '1px solid var(--border-hairline)',
          background: 'var(--bg-surface)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <GitBranch size={15} style={{ color: 'var(--ink-primary)' }} />
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-primary)' }}>
              GitHub Private Auto-Backup
            </span>
          </div>
          {githubConnected ? (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11,
                fontWeight: 500,
                color: 'var(--diff-add-ink)',
                background: 'var(--diff-add-bg)',
                padding: '2px 8px',
                borderRadius: 99,
              }}
            >
              <CheckCircle2 size={11} />
              <span>{connections.github.accountLabel || 'Connected'}</span>
            </span>
          ) : (
            <button
              type="button"
              className="text-link-btn"
              onClick={onOpenConnections}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <Link2 size={12} />
              <span>Connect GitHub</span>
            </button>
          )}
        </div>

        <label
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            fontSize: 12.5,
            color: 'var(--ink-primary)',
            cursor: 'pointer',
          }}
        >
          <input
            id="chk-github-auto-backup"
            type="checkbox"
            checked={backupConfig.githubAutoBackup}
            onChange={(e) => updateConfig({ githubAutoBackup: e.target.checked })}
            style={{ marginTop: 2 }}
          />
          <span>
            Periodically commit your entire workspace and voice metadata to a private GitHub repository
          </span>
        </label>

        <div className="modal-form-grid-2">
          <div className="field-group">
            <label className="field-label" htmlFor="input-github-backup-repo">
              Private Repository Name
            </label>
            <input
              id="input-github-backup-repo"
              type="text"
              className="studio-input"
              placeholder="cadence-vault"
              value={backupConfig.githubBackupRepo}
              onChange={(e) => updateConfig({ githubBackupRepo: e.target.value })}
            />
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="select-backup-interval">
              Auto-Backup Interval
            </label>
            <select
              id="select-backup-interval"
              className="studio-select"
              value={backupConfig.intervalMinutes}
              onChange={(e) =>
                updateConfig({ intervalMinutes: parseInt(e.target.value, 10) || 10 })
              }
            >
              {intervalValues.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              id="btn-backup-github-now"
              type="button"
              className={githubConnected ? 'primary-btn' : 'secondary-btn'}
              disabled={runningGithub}
              onClick={() => void handleGithubBackupNow()}
            >
              <GitBranch size={13} />
              <span>{runningGithub ? 'Backing up…' : 'Backup to GitHub Now'}</span>
            </button>
            {!githubConnected && (
              <span className="field-help">
                GitHub is not connected yet.{' '}
                <button type="button" className="text-link-btn" onClick={onOpenConnections}>
                  Connect in Connections
                </button>
              </span>
            )}
          </div>

          {backupConfig.lastGithubBackupAt && (
            <span
              className="field-help"
              style={{ fontFamily: 'var(--font-mono)' }}
              title={formatExactTimestamp(backupConfig.lastGithubBackupAt)}
            >
              Last backup: {formatRelativeTimestamp(backupConfig.lastGithubBackupAt)}
            </span>
          )}
        </div>
      </section>

      {/* 3. Google Drive Mirror */}
      <section
        style={{
          padding: 14,
          borderRadius: 'var(--radius-md)',
          border: '1px solid var(--border-hairline)',
          background: 'var(--bg-surface)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <Cloud size={15} style={{ color: 'var(--ink-primary)' }} />
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-primary)' }}>
              Google Drive Mirror
            </span>
          </div>
          {googleConnected ? (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11,
                fontWeight: 500,
                color: 'var(--diff-add-ink)',
                background: 'var(--diff-add-bg)',
                padding: '2px 8px',
                borderRadius: 99,
              }}
            >
              <CheckCircle2 size={11} />
              <span>{connections.google.accountLabel || 'Connected'}</span>
            </span>
          ) : (
            <button
              type="button"
              className="text-link-btn"
              onClick={onOpenConnections}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <Link2 size={12} />
              <span>Connect Google</span>
            </button>
          )}
        </div>

        <label
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            fontSize: 12.5,
            color: 'var(--ink-primary)',
            cursor: 'pointer',
          }}
        >
          <input
            id="chk-drive-auto-backup"
            type="checkbox"
            checked={backupConfig.driveAutoBackup}
            onChange={(e) => updateConfig({ driveAutoBackup: e.target.checked })}
            style={{ marginTop: 2 }}
          />
          <span>
            Mirror timestamped JSON workspace archives into your Google Drive folder
          </span>
        </label>

        <div className="field-group">
          <label className="field-label" htmlFor="input-drive-backup-folder">
            Google Drive Folder Name
          </label>
          <input
            id="input-drive-backup-folder"
            type="text"
            className="studio-input"
            placeholder="Cadence Backups"
            value={backupConfig.driveBackupFolder}
            onChange={(e) => updateConfig({ driveBackupFolder: e.target.value })}
          />
          <span className="field-help">
            Archives are saved as dated bundles inside{' '}
            <code style={{ fontFamily: 'var(--font-mono)' }}>
              /{backupConfig.driveBackupFolder || 'Cadence Backups'}/
            </code>
            .
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              id="btn-backup-drive-now"
              type="button"
              className="secondary-btn"
              disabled={runningDrive}
              onClick={() => void handleDriveBackupNow()}
            >
              <CloudUpload size={13} />
              <span>{runningDrive ? 'Uploading…' : 'Upload Drive Snapshot Now'}</span>
            </button>
            {!googleConnected && (
              <span className="field-help">
                Google Drive is not connected yet.{' '}
                <button type="button" className="text-link-btn" onClick={onOpenConnections}>
                  Connect in Connections
                </button>
              </span>
            )}
          </div>

          {backupConfig.lastDriveBackupAt && (
            <span
              className="field-help"
              style={{ fontFamily: 'var(--font-mono)' }}
              title={formatExactTimestamp(backupConfig.lastDriveBackupAt)}
            >
              Last upload: {formatRelativeTimestamp(backupConfig.lastDriveBackupAt)}
            </span>
          )}
        </div>
      </section>
    </div>
  );
}

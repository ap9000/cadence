import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  Columns2,
  Eye,
  Focus,
  History,
  Keyboard,
  MonitorPlay,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Send,
  Settings,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import type {
  AppPreferences,
  DocKind,
  EditorFont,
  FocusMode,
  LineSpacingMode,
  PageWidthMode,
} from '../types';
import { formatRelativeTimestamp } from '../services/backup';
import {
  formatActionShortcut,
  formatTooltipWithShortcut,
  type ShortcutActionId,
} from '../services/shortcuts';
import {
  ACCENT_PRESETS,
  THEME_BY_ID,
  THEME_CATALOG,
  hasCustomAppearance,
  normalizeHex,
} from '../services/themeEngine';

export interface SaveBackupStatus {
  isSaved: boolean;
  lastSavedAt?: string;
  saveError?: string | null;
  manualSavePulse?: number;
  runtimeMode: 'tauri' | 'remote' | 'browser';
  workspacePath: string;
  docRelPath?: string;
  lastSnapshotAt?: string;
  localAutoSnapshot: boolean;
  githubEnabled: boolean;
  githubRepo?: string;
  lastGithubBackupAt?: string;
  driveEnabled: boolean;
  driveFolder?: string;
  lastDriveBackupAt?: string;
  isBackingUpRemote: boolean;
  remoteBackupError?: string | null;
  intervalMinutes: number;
}

export interface TopBarProps {
  docName: string;
  docKind: DocKind;
  isSaved: boolean;
  isMacDesktop: boolean;
  prefs: AppPreferences;
  showSidebar: boolean;
  showPreview: boolean;
  showInspector: boolean;
  showFormatBar: boolean;
  onToggleSidebar: () => void;
  onTogglePreview: () => void;
  onToggleInspector: () => void;
  onToggleFormatBar: () => void;
  onUpdatePrefs: (patch: Partial<AppPreferences>) => void;
  onOpenHistory: () => void;
  onOpenPublish: () => void;
  onOpenSettings: () => void;
  onOpenShortcuts?: () => void;
  // Upgraded optional props (100% backwards-compatible)
  onOpenTeleprompter?: () => void;
  showSplitDoc?: boolean;
  onToggleSplitDoc?: () => void;
  onOpenQuickCapture?: () => void;
  isRawSource?: boolean;
  onToggleRawSource?: () => void;
  onRenameDoc?: (newName: string) => void | Promise<void>;
  isFullscreen?: boolean;
  saveStatus?: SaveBackupStatus;
  onSaveNow?: () => void;
  onBackupNow?: () => void;
  onRevealActiveDoc?: () => void;
  onOpenBackupSettings?: () => void;
}

const KIND_LABELS: Record<DocKind, string> = {
  markdown: 'Markdown',
  fountain: 'Screenplay',
  av: 'AV Script',
};

const PAGE_WIDTH_OPTIONS: { id: PageWidthMode; label: string }[] = [
  { id: 'narrow', label: 'Narrow' },
  { id: 'standard', label: 'Standard' },
  { id: 'wide', label: 'Wide' },
];

const LINE_SPACING_OPTIONS: { id: LineSpacingMode; label: string }[] = [
  { id: 'tight', label: 'Tight' },
  { id: 'calm', label: 'Calm' },
  { id: 'airy', label: 'Airy' },
];

const TYPEFACE_OPTIONS: { id: EditorFont; label: string; title: string }[] = [
  { id: 'mono', label: 'Mono', title: 'IBM Plex Mono / Courier Prime' },
  { id: 'serif', label: 'Serif', title: 'Newsreader Serif' },
  { id: 'sans', label: 'Sans', title: 'Inter Sans' },
  { id: 'quattro', label: 'Quattro', title: 'iA Writer Quattro' },
];

const FOCUS_OPTIONS: { id: FocusMode; label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'sentence', label: 'Sentence' },
  { id: 'paragraph', label: 'Paragraph' },
];

const EXT_REGEX = /\.(av\.md|fountain|md|txt)$/i;

function detectIsMac(isMacDesktop: boolean): boolean {
  if (isMacDesktop) return true;
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

function detectCloudFolderProvider(workspacePath: string): string | null {
  const p = workspacePath.toLowerCase();
  if (p.includes('/library/mobile documents/') || p.includes('icloud')) return 'iCloud Drive';
  if (p.includes('/dropbox/') || p.endsWith('/dropbox')) return 'Dropbox';
  if (p.includes('/onedrive')) return 'OneDrive';
  if (p.includes('google drive') || p.includes('googledrive')) return 'Google Drive';
  return null;
}

function formatShortLocation(workspacePath: string, docRelPath?: string): string {
  if (!workspacePath) return docRelPath || '';
  const shortened = workspacePath.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~');
  const trimmed = shortened.replace(/[\\/]+$/, '');
  return docRelPath ? `${trimmed}/${docRelPath}` : trimmed;
}

export function TopBar({
  docName,
  docKind,
  isSaved,
  isMacDesktop,
  prefs,
  showSidebar,
  showPreview,
  showInspector,
  showFormatBar,
  onToggleSidebar,
  onTogglePreview,
  onToggleInspector,
  onToggleFormatBar,
  onUpdatePrefs,
  onOpenHistory,
  onOpenPublish,
  onOpenSettings,
  onOpenShortcuts,
  onOpenTeleprompter,
  showSplitDoc = false,
  onToggleSplitDoc,
  onOpenQuickCapture,
  isRawSource,
  onToggleRawSource,
  onRenameDoc,
  isFullscreen = false,
  saveStatus,
  onSaveNow,
  onBackupNow,
  onRevealActiveDoc,
  onOpenBackupSettings,
}: TopBarProps) {
  const isMac = useMemo(() => detectIsMac(isMacDesktop), [isMacDesktop]);
  const mod = isMac ? '⌘' : 'Ctrl+';
  const sc = (id: ShortcutActionId) => formatActionShortcut(id, prefs, isMac);
  const scTip = (label: string, id: ShortcutActionId) =>
    formatTooltipWithShortcut(label, id, prefs, isMac);

  const [showAppearance, setShowAppearance] = useState(false);
  const [showThemeCustomizer, setShowThemeCustomizer] = useState(false);
  const [showMobileMenu, setShowMobileMenu] = useState(false);

  useEffect(() => {
    const onToggleAppearance = () => {
      setShowMobileMenu(false);
      setShowAppearance((v) => !v);
    };
    window.addEventListener('cadence:toggle-appearance', onToggleAppearance);
    return () => window.removeEventListener('cadence:toggle-appearance', onToggleAppearance);
  }, []);
  const [saveCardHover, setSaveCardHover] = useState(false);
  const [saveCardPinned, setSaveCardPinned] = useState(false);
  const [showSavedWhisper, setShowSavedWhisper] = useState(false);
  const [, setTimeTick] = useState(0);
  const [renamingForDoc, setRenamingForDoc] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const isRenaming = renamingForDoc === docName;

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);
  const saveCardRef = useRef<HTMLDivElement | null>(null);
  const saveHoverOpenTimer = useRef<number | null>(null);
  const saveHoverCloseTimer = useRef<number | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const cancelRenameRef = useRef(false);

  const showSaveCard = saveCardHover || saveCardPinned;
  const displayTitle = useMemo(() => docName.replace(EXT_REGEX, ''), [docName]);

  // Brief quiet "Saved" whisper when user explicitly presses Cmd+S
  const manualSavePulse = saveStatus?.manualSavePulse ?? 0;
  useEffect(() => {
    if (!manualSavePulse) return;
    setShowSavedWhisper(true);
    const t = window.setTimeout(() => setShowSavedWhisper(false), 1300);
    return () => window.clearTimeout(t);
  }, [manualSavePulse]);

  // Refresh relative timestamps only while the save status card is visible
  useEffect(() => {
    if (!showSaveCard) return;
    const t = window.setInterval(() => setTimeTick((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, [showSaveCard]);

  useEffect(() => {
    return () => {
      if (saveHoverOpenTimer.current !== null) window.clearTimeout(saveHoverOpenTimer.current);
      if (saveHoverCloseTimer.current !== null) window.clearTimeout(saveHoverCloseTimer.current);
    };
  }, []);

  const handleSaveMouseEnter = () => {
    if (saveHoverCloseTimer.current !== null) {
      window.clearTimeout(saveHoverCloseTimer.current);
      saveHoverCloseTimer.current = null;
    }
    if (saveCardHover) return;
    saveHoverOpenTimer.current = window.setTimeout(() => {
      saveHoverOpenTimer.current = null;
      setSaveCardHover(true);
    }, 90);
  };

  const handleSaveMouseLeave = () => {
    if (saveHoverOpenTimer.current !== null) {
      window.clearTimeout(saveHoverOpenTimer.current);
      saveHoverOpenTimer.current = null;
    }
    saveHoverCloseTimer.current = window.setTimeout(() => {
      saveHoverCloseTimer.current = null;
      setSaveCardHover(false);
    }, 170);
  };

  useEffect(() => {
    if (!isRenaming) return;
    const input = renameInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [isRenaming]);

  const startRename = () => {
    if (!onRenameDoc) return;
    cancelRenameRef.current = false;
    setRenameDraft(displayTitle);
    setRenamingForDoc(docName);
  };

  const commitRename = () => {
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false;
      setRenamingForDoc(null);
      return;
    }
    setRenamingForDoc(null);
    if (!onRenameDoc) return;
    const cleaned = renameDraft.trim().replace(/[/\\]/g, '');
    if (!cleaned || cleaned === displayTitle || cleaned === docName) return;
    const originalExt = docName.match(EXT_REGEX)?.[0] || '.md';
    const nextFileName = EXT_REGEX.test(cleaned) ? cleaned : `${cleaned}${originalExt}`;
    if (nextFileName === docName) return;
    void onRenameDoc(nextFileName);
  };

  const cancelRename = () => {
    cancelRenameRef.current = true;
    setRenamingForDoc(null);
  };

  useEffect(() => {
    if (!showAppearance && !showMobileMenu && !saveCardPinned) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (showAppearance && popoverRef.current && !popoverRef.current.contains(target)) {
        setShowAppearance(false);
      }
      if (showMobileMenu && mobileMenuRef.current && !mobileMenuRef.current.contains(target)) {
        setShowMobileMenu(false);
      }
      if (saveCardPinned && saveCardRef.current && !saveCardRef.current.contains(target)) {
        setSaveCardPinned(false);
        setSaveCardHover(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowAppearance(false);
        setShowMobileMenu(false);
        setSaveCardPinned(false);
        setSaveCardHover(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [showAppearance, showMobileMenu, saveCardPinned]);

  const rawSourceActive = isRawSource ?? prefs.showMarkdownSyntax;
  const handleToggleRawSource = (checked: boolean) => {
    if (onToggleRawSource) {
      onToggleRawSource();
    } else {
      onUpdatePrefs({ showMarkdownSyntax: checked });
    }
  };

  const focusActive = prefs.focusMode !== 'off';
  const toggleFocusQuick = () => {
    onUpdatePrefs({ focusMode: focusActive ? 'off' : 'paragraph' });
  };

  // Reserve the 78px macOS traffic-light zone only when windowed and the full-height sidebar is collapsed
  const needsMacInset = isMacDesktop && !isFullscreen && !showSidebar;
  const anyPopoverOpen = showAppearance || showMobileMenu || isRenaming || showSaveCard;

  // Derived minimal save & remote backup summary
  const effectiveSaved = saveStatus ? saveStatus.isSaved : isSaved;
  const hasSaveError = Boolean(saveStatus?.saveError);
  const hasRemoteError = Boolean(saveStatus?.remoteBackupError);
  const hasGithubBackup = Boolean(saveStatus?.githubEnabled);
  const hasDriveBackup = Boolean(saveStatus?.driveEnabled);
  const hasRemoteConfigured = hasGithubBackup || hasDriveBackup;
  const cloudFolderProvider = saveStatus?.workspacePath
    ? detectCloudFolderProvider(saveStatus.workspacePath)
    : null;

  const latestRemoteAt = (() => {
    const times = [
      hasGithubBackup ? saveStatus?.lastGithubBackupAt : undefined,
      hasDriveBackup ? saveStatus?.lastDriveBackupAt : undefined,
    ].filter((t): t is string => Boolean(t));
    if (times.length === 0) return undefined;
    return times.sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0];
  })();

  const remoteIsUpToDate = (() => {
    if (!hasRemoteConfigured || !latestRemoteAt) return false;
    if (!saveStatus?.lastSavedAt) return true;
    return new Date(latestRemoteAt).getTime() + 1500 >= new Date(saveStatus.lastSavedAt).getTime();
  })();

  const statusTone = hasSaveError || hasRemoteError
    ? 'is-error'
    : !effectiveSaved
      ? 'is-dirty'
      : saveStatus?.isBackingUpRemote
        ? 'is-syncing'
        : hasRemoteConfigured
          ? remoteIsUpToDate
            ? 'is-synced'
            : 'is-pending-remote'
          : 'is-saved-local';

  const remoteProviderLabel =
    hasGithubBackup && hasDriveBackup
      ? 'GitHub & Drive'
      : hasGithubBackup
        ? 'GitHub'
        : hasDriveBackup
          ? 'Google Drive'
          : cloudFolderProvider
            ? cloudFolderProvider
            : 'Local only';

  const shortLocation = saveStatus
    ? formatShortLocation(saveStatus.workspacePath, saveStatus.docRelPath)
    : '';

  return (
    <header
      className={`topbar chrome-fade ${needsMacInset ? 'mac-inset' : ''} ${anyPopoverOpen ? 'popover-open' : ''}`}
      data-tauri-drag-region
    >
      <div className="topbar-left" data-tauri-drag-region>
        {!showSidebar && (
          <button
            id="btn-toggle-sidebar"
            className="icon-btn icon-only"
            onClick={onToggleSidebar}
            title={scTip('Show Library', 'toggle-sidebar')}
            aria-label="Show Library"
          >
            <PanelLeft size={15} strokeWidth={1.5} />
          </button>
        )}

        <div className="doc-title-bar" data-tauri-drag-region>
          {isRenaming ? (
            <input
              ref={renameInputRef}
              type="text"
              className="doc-title-input"
              aria-label="Rename document"
              value={renameDraft}
              size={Math.max(12, Math.min(36, renameDraft.length + 2))}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  renameInputRef.current?.blur();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelRename();
                }
              }}
            />
          ) : (
            <h1
              className={`doc-title-heading ${onRenameDoc ? 'is-renameable' : ''}`}
              title={onRenameDoc ? `${docName} — Double-click to rename` : docName}
              onDoubleClick={(e) => {
                if (!onRenameDoc) return;
                e.preventDefault();
                e.stopPropagation();
                startRename();
              }}
            >
              {displayTitle}
            </h1>
          )}
          {docKind !== 'markdown' && (
            <span className="format-badge" data-tauri-drag-region>
              {KIND_LABELS[docKind]}
            </span>
          )}
          {focusActive && (
            <button
              type="button"
              className="raw-source-badge"
              onClick={toggleFocusQuick}
              title={scTip(
                `Focus Mode: ${prefs.focusMode === 'sentence' ? 'Sentence' : 'Paragraph'} — click to turn off`,
                'cycle-focus-mode'
              )}
            >
              FOCUS
            </button>
          )}
          {rawSourceActive && (
            <button
              type="button"
              className="raw-source-badge"
              onClick={() => handleToggleRawSource(false)}
              title={scTip('Raw Source active — click for Live Preview', 'toggle-raw-source')}
            >
              RAW
            </button>
          )}

          {saveStatus ? (
            <div
              className="save-status-anchor"
              ref={saveCardRef}
              onMouseEnter={handleSaveMouseEnter}
              onMouseLeave={handleSaveMouseLeave}
            >
              <button
                id="btn-save-status"
                type="button"
                className={`save-status-btn ${statusTone} ${showSaveCard ? 'is-open' : ''}`}
                onClick={() => {
                  setShowAppearance(false);
                  setShowMobileMenu(false);
                  setSaveCardPinned((v) => !v);
                }}
                aria-label={
                  hasSaveError
                    ? 'Save failed'
                    : !effectiveSaved
                      ? 'Saving locally'
                      : hasRemoteConfigured && remoteIsUpToDate
                        ? 'Saved locally and backed up remotely'
                        : 'Saved locally'
                }
                aria-expanded={showSaveCard}
              >
                {hasSaveError ? (
                  <AlertCircle size={13} strokeWidth={1.9} />
                ) : hasRemoteError ? (
                  <CloudOff size={13} strokeWidth={1.9} />
                ) : !effectiveSaved ? (
                  <span className="save-status-dot" aria-hidden="true" />
                ) : hasRemoteConfigured || cloudFolderProvider ? (
                  <Cloud size={13} strokeWidth={1.85} />
                ) : (
                  <Check size={13} strokeWidth={2} />
                )}
              </button>

              {showSavedWhisper && effectiveSaved && !hasSaveError && (
                <span className="save-status-whisper" aria-live="polite">
                  Saved
                </span>
              )}

              {showSaveCard && (
                <div
                  className="save-status-popover"
                  role="dialog"
                  aria-label="Save and backup status"
                >
                  <div className="save-status-rows">
                    {/* 1. Local disk status */}
                    <div className="save-status-row">
                      <div className="save-status-row-top">
                        <span className="save-status-label">
                          <span
                            className={`save-status-bullet ${
                              hasSaveError ? 'is-warn' : !effectiveSaved ? 'is-busy' : 'is-ok'
                            }`}
                          />
                          {hasSaveError
                            ? 'Save failed'
                            : !effectiveSaved
                              ? 'Saving locally…'
                              : saveStatus.runtimeMode === 'browser'
                                ? 'Saved in browser'
                                : 'Saved locally'}
                        </span>
                        <span className="save-status-time">
                          {effectiveSaved && saveStatus.lastSavedAt
                            ? formatRelativeTimestamp(saveStatus.lastSavedAt)
                            : !effectiveSaved
                              ? 'auto'
                              : ''}
                        </span>
                      </div>
                      {hasSaveError ? (
                        <div className="save-status-sub is-error">{saveStatus.saveError}</div>
                      ) : shortLocation ? (
                        <div className="save-status-sub" title={shortLocation}>
                          {shortLocation}
                        </div>
                      ) : null}
                    </div>

                    {/* 2. Remote backup status */}
                    <div className="save-status-row">
                      <div className="save-status-row-top">
                        <span className="save-status-label">
                          <span
                            className={`save-status-bullet ${
                              hasRemoteError
                                ? 'is-warn'
                                : saveStatus.isBackingUpRemote
                                  ? 'is-busy'
                                  : hasRemoteConfigured
                                    ? remoteIsUpToDate
                                      ? 'is-ok'
                                      : ''
                                    : cloudFolderProvider
                                      ? 'is-ok'
                                      : 'is-off'
                            }`}
                          />
                          {saveStatus.isBackingUpRemote
                            ? `Backing up to ${remoteProviderLabel}…`
                            : hasRemoteConfigured
                              ? remoteProviderLabel
                              : cloudFolderProvider
                                ? `Synced via ${cloudFolderProvider}`
                                : 'Local only'}
                        </span>
                        <span className="save-status-time">
                          {hasRemoteConfigured && !saveStatus.isBackingUpRemote
                            ? latestRemoteAt
                              ? formatRelativeTimestamp(latestRemoteAt)
                              : 'Pending'
                            : ''}
                        </span>
                      </div>
                      {hasRemoteError ? (
                        <div className="save-status-sub is-error">
                          {saveStatus.remoteBackupError}
                        </div>
                      ) : hasRemoteConfigured ? (
                        <div className="save-status-sub">
                          {remoteIsUpToDate
                            ? `Up to date · auto every ${saveStatus.intervalMinutes}m`
                            : `Local edits newer · auto every ${saveStatus.intervalMinutes}m`}
                        </div>
                      ) : !cloudFolderProvider ? (
                        <div className="save-status-sub">No remote backup configured</div>
                      ) : null}
                    </div>

                    {/* 3. Local version snapshots */}
                    {(saveStatus.localAutoSnapshot || saveStatus.lastSnapshotAt) && (
                      <div className="save-status-row">
                        <div className="save-status-row-top">
                          <span className="save-status-label">
                            <span className="save-status-bullet is-ok" />
                            Local History
                          </span>
                          <span className="save-status-time">
                            {saveStatus.lastSnapshotAt
                              ? formatRelativeTimestamp(saveStatus.lastSnapshotAt)
                              : 'Auto'}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="save-status-footer">
                    {hasRemoteConfigured && onBackupNow ? (
                      <button
                        type="button"
                        className="save-status-link"
                        disabled={saveStatus.isBackingUpRemote}
                        onClick={() => onBackupNow()}
                      >
                        {saveStatus.isBackingUpRemote ? 'Backing up…' : 'Back up now'}
                      </button>
                    ) : onOpenBackupSettings ? (
                      <button
                        type="button"
                        className="save-status-link"
                        onClick={() => {
                          setSaveCardPinned(false);
                          setSaveCardHover(false);
                          onOpenBackupSettings();
                        }}
                      >
                        Set up backup…
                      </button>
                    ) : onSaveNow ? (
                      <button
                        type="button"
                        className="save-status-link"
                        onClick={() => onSaveNow()}
                      >
                        Save now ({mod}S)
                      </button>
                    ) : (
                      <span />
                    )}

                    <div className="save-status-footer-right">
                      {onRevealActiveDoc && (
                        <button
                          type="button"
                          className="save-status-link"
                          onClick={() => {
                            setSaveCardPinned(false);
                            setSaveCardHover(false);
                            onRevealActiveDoc();
                          }}
                        >
                          {isMac ? 'Finder' : 'Folder'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="save-status-link"
                        onClick={() => {
                          setSaveCardPinned(false);
                          setSaveCardHover(false);
                          onOpenHistory();
                        }}
                      >
                        History
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <span
              className={`save-dot-indicator ${!isSaved ? 'is-dirty' : ''}`}
              title={isSaved ? 'All changes saved' : 'Saving changes…'}
              aria-label={isSaved ? 'Saved' : 'Unsaved changes'}
            />
          )}
        </div>
      </div>

      {/* Native macOS drag spacer */}
      <div className="topbar-drag-spacer" data-tauri-drag-region />

      <div className="topbar-right">
        {/* 1. Quiet Aa Appearance & Typography Popover */}
        <div className="popover-anchor" ref={popoverRef}>
          <button
            id="btn-appearance-menu"
            className={`icon-btn topbar-desktop-only ${showAppearance ? 'is-active' : ''}`}
            onClick={() => {
              setShowMobileMenu(false);
              setShowAppearance((v) => !v);
            }}
            title={scTip('Themes, Typography & Focus', 'toggle-appearance')}
            aria-expanded={showAppearance}
          >
            <span style={{ fontFamily: 'var(--font-serif)', fontSize: 13.5, letterSpacing: '-0.02em' }}>
              Aa
            </span>
          </button>

          {showAppearance && (
            <div
              className="appearance-popover"
              id="appearance-popover"
              role="dialog"
              aria-label="Appearance & Craft"
            >
              <div className="popover-section">
                <div className="popover-label">Theme</div>
                <div className="theme-swatch-grid">
                  {THEME_CATALOG.map((t) => (
                    <button
                      key={t.id}
                      id={`btn-theme-${t.id}`}
                      className={`theme-swatch-btn ${prefs.theme === t.id ? 'is-selected' : ''}`}
                      onClick={() => onUpdatePrefs({ theme: t.id, customTheme: undefined })}
                      title={t.description}
                    >
                      <span
                        className="theme-swatch-chip"
                        style={{ background: t.bg, color: t.ink }}
                      >
                        Aa
                        <span
                          className="theme-swatch-accent-dot"
                          style={{ background: t.accent }}
                        />
                      </span>
                      <span className="theme-swatch-name">{t.label}</span>
                    </button>
                  ))}
                </div>

                {(() => {
                  const baseTheme = THEME_BY_ID[prefs.theme] ?? THEME_BY_ID.paper;
                  const activeCanvas = normalizeHex(prefs.customTheme?.canvas) ?? baseTheme.bg;
                  const activeInk = normalizeHex(prefs.customTheme?.ink) ?? baseTheme.ink;
                  const activeAccent = normalizeHex(prefs.customTheme?.accent) ?? baseTheme.accent;
                  const isCustomized = hasCustomAppearance(prefs);
                  const activeWidth: PageWidthMode = prefs.pageWidth ?? 'standard';
                  const activeSpacing: LineSpacingMode = prefs.lineSpacing ?? 'calm';

                  const updateCustomColor = (
                    field: 'canvas' | 'ink' | 'accent',
                    hex: string
                  ) => {
                    onUpdatePrefs({
                      customTheme: {
                        ...(prefs.customTheme ?? {}),
                        [field]: hex,
                      },
                    });
                  };

                  return (
                    <>
                      <div className="theme-customize-trigger-row">
                        <button
                          id="btn-toggle-theme-customizer"
                          type="button"
                          className="theme-customize-toggle"
                          aria-expanded={showThemeCustomizer}
                          onClick={() => setShowThemeCustomizer((v) => !v)}
                        >
                          {showThemeCustomizer ? (
                            <ChevronDown size={12} />
                          ) : (
                            <ChevronRight size={12} />
                          )}
                          <SlidersHorizontal size={11} />
                          <span>Customize</span>
                          {isCustomized && <span className="theme-customize-active-dot" />}
                        </button>
                        {isCustomized && (
                          <button
                            id="btn-reset-theme-customizer"
                            type="button"
                            className="theme-customize-reset"
                            onClick={() =>
                              onUpdatePrefs({
                                customTheme: undefined,
                                pageWidth: 'standard',
                                lineSpacing: 'calm',
                              })
                            }
                          >
                            Reset
                          </button>
                        )}
                      </div>

                      {showThemeCustomizer && (
                        <div className="theme-customizer-panel" id="theme-customizer-panel">
                          <div className="theme-customizer-colors">
                            <label className="theme-color-field" title="Canvas background color">
                              <span className="theme-color-field-meta">
                                <span className="theme-color-field-label">Canvas</span>
                                <span className="theme-color-field-hex">{activeCanvas}</span>
                              </span>
                              <input
                                id="input-custom-canvas"
                                type="color"
                                className="theme-color-swatch-input"
                                value={activeCanvas}
                                onChange={(e) => updateCustomColor('canvas', e.target.value)}
                                aria-label="Custom canvas color"
                              />
                            </label>

                            <label className="theme-color-field" title="Text ink color">
                              <span className="theme-color-field-meta">
                                <span className="theme-color-field-label">Ink</span>
                                <span className="theme-color-field-hex">{activeInk}</span>
                              </span>
                              <input
                                id="input-custom-ink"
                                type="color"
                                className="theme-color-swatch-input"
                                value={activeInk}
                                onChange={(e) => updateCustomColor('ink', e.target.value)}
                                aria-label="Custom ink color"
                              />
                            </label>
                          </div>

                          <div className="theme-accent-row">
                            <span className="theme-accent-label">Accent</span>
                            <div className="theme-accent-dots">
                              {ACCENT_PRESETS.map((p) => {
                                const selected = activeAccent === p.hex.toLowerCase();
                                return (
                                  <button
                                    key={p.hex}
                                    type="button"
                                    className={`theme-accent-dot-btn ${selected ? 'is-selected' : ''}`}
                                    style={{ background: p.hex }}
                                    title={p.label}
                                    aria-label={`Accent ${p.label}`}
                                    onClick={() => updateCustomColor('accent', p.hex)}
                                  />
                                );
                              })}
                              <input
                                id="input-custom-accent"
                                type="color"
                                className="theme-color-swatch-input"
                                value={activeAccent}
                                onChange={(e) => updateCustomColor('accent', e.target.value)}
                                title="Custom accent color"
                                aria-label="Custom accent color"
                              />
                            </div>
                          </div>

                          <div className="theme-customizer-row">
                            <span className="theme-customizer-sublabel">Page Width</span>
                            <div className="segmented-row">
                              {PAGE_WIDTH_OPTIONS.map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  id={`btn-width-${opt.id}`}
                                  className={`segmented-btn ${activeWidth === opt.id ? 'is-selected' : ''}`}
                                  onClick={() => onUpdatePrefs({ pageWidth: opt.id })}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="theme-customizer-row">
                            <span className="theme-customizer-sublabel">Line Spacing</span>
                            <div className="segmented-row">
                              {LINE_SPACING_OPTIONS.map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  id={`btn-spacing-${opt.id}`}
                                  className={`segmented-btn ${activeSpacing === opt.id ? 'is-selected' : ''}`}
                                  onClick={() => onUpdatePrefs({ lineSpacing: opt.id })}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>

              <div className="popover-section">
                <div className="popover-label-row">
                  <span className="popover-label">Typeface</span>
                  <div className="size-stepper">
                    <button
                      className="size-step-btn"
                      onClick={() =>
                        onUpdatePrefs({ fontSize: Math.max(13, prefs.fontSize - 1) })
                      }
                      disabled={prefs.fontSize <= 13}
                      aria-label="Decrease font size"
                    >
                      −
                    </button>
                    <span className="size-step-val">{prefs.fontSize}px</span>
                    <button
                      className="size-step-btn"
                      onClick={() =>
                        onUpdatePrefs({ fontSize: Math.min(22, prefs.fontSize + 1) })
                      }
                      disabled={prefs.fontSize >= 22}
                      aria-label="Increase font size"
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="segmented-row segmented-row-4">
                  {TYPEFACE_OPTIONS.map((f) => (
                    <button
                      key={f.id}
                      id={`btn-font-${f.id}`}
                      className={`segmented-btn ${prefs.font === f.id ? 'is-selected' : ''}`}
                      onClick={() => onUpdatePrefs({ font: f.id })}
                      title={f.title}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="popover-section">
                <div className="popover-label">Focus Mode</div>
                <div className="segmented-row">
                  {FOCUS_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      id={`btn-focus-${opt.id}`}
                      className={`segmented-btn ${prefs.focusMode === opt.id ? 'is-selected' : ''}`}
                      onClick={() => onUpdatePrefs({ focusMode: opt.id })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="popover-section">
                <div className="popover-label">Drafting Feel</div>
                <div className="craft-toggle-list">
                  <label className="craft-toggle-row">
                    <span>Typewriter Scroll</span>
                    <input
                      id="toggle-typewriter"
                      type="checkbox"
                      checked={prefs.typewriterScroll}
                      onChange={(e) => onUpdatePrefs({ typewriterScroll: e.target.checked })}
                    />
                  </label>
                  <label
                    className="craft-toggle-row"
                    title={scTip(
                      'Keep raw Markdown markers (*, **, #, >) softly dimmed in place. Uncheck to hide markers until clicked.',
                      'toggle-raw-source'
                    )}
                  >
                    <span className="craft-toggle-label-with-kbd">
                      <span>Raw Source</span>
                      {sc('toggle-raw-source') && (
                        <span className="kbd-hint">{sc('toggle-raw-source')}</span>
                      )}
                    </span>
                    <input
                      id="toggle-show-syntax"
                      type="checkbox"
                      checked={rawSourceActive}
                      onChange={(e) => handleToggleRawSource(e.target.checked)}
                    />
                  </label>
                  <label
                    className="craft-toggle-row"
                    title="Automatically convert -- to — (em dash) and ... to … while typing"
                  >
                    <span>Smart Typography (—, …)</span>
                    <input
                      id="toggle-smart-typography"
                      type="checkbox"
                      checked={Boolean(prefs.smartTypography)}
                      onChange={(e) => onUpdatePrefs({ smartTypography: e.target.checked })}
                    />
                  </label>
                  <label
                    className="craft-toggle-row"
                    title="Native macOS spelling underlines and inline autocorrect suggestions (skips code, links, and tags)"
                  >
                    <span>Autocorrect &amp; Spelling</span>
                    <input
                      id="toggle-autocorrect-suggestions"
                      type="checkbox"
                      checked={prefs.autocorrectSuggestions !== false}
                      onChange={(e) => onUpdatePrefs({ autocorrectSuggestions: e.target.checked })}
                    />
                  </label>
                  <label
                    className="craft-toggle-row"
                    title={scTip('Show the bottom rich formatting toolbar', 'toggle-format-bar')}
                  >
                    <span className="craft-toggle-label-with-kbd">
                      <span>Formatting Bar</span>
                      {sc('toggle-format-bar') && (
                        <span className="kbd-hint">{sc('toggle-format-bar')}</span>
                      )}
                    </span>
                    <input
                      id="toggle-format-bar-aa"
                      type="checkbox"
                      checked={showFormatBar}
                      onChange={() => onToggleFormatBar()}
                    />
                  </label>
                  <label
                    className="craft-toggle-row"
                    title="Show subtle left-margin marks for AI edits and external pastes (ignores internal cut/copy)"
                  >
                    <span>Authorship Marks</span>
                    <input
                      id="toggle-show-authorship"
                      type="checkbox"
                      checked={Boolean(prefs.showAuthorship)}
                      onChange={(e) => onUpdatePrefs({ showAuthorship: e.target.checked })}
                    />
                  </label>
                  {docKind === 'fountain' && (
                    <label
                      className="craft-toggle-row"
                      title="Display industry-standard Courier character, parenthetical, and dialogue margins live while drafting"
                    >
                      <span>Live Screenplay Margins</span>
                      <input
                        id="toggle-fountain-margins"
                        type="checkbox"
                        checked={prefs.liveFountainLayout ?? true}
                        onChange={(e) =>
                          onUpdatePrefs({ liveFountainLayout: e.target.checked })
                        }
                      />
                    </label>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 2. Preview (or Prompter for AV scripts) */}
        {onOpenTeleprompter && docKind === 'av' ? (
          <button
            id="btn-open-teleprompter"
            className="icon-btn topbar-prompter-primary"
            onClick={onOpenTeleprompter}
            title={scTip('Open Live Teleprompter', 'open-teleprompter')}
            aria-label="Open Teleprompter"
          >
            <MonitorPlay size={14} strokeWidth={1.5} />
            <span>Prompter</span>
          </button>
        ) : (
          <button
            id="btn-toggle-preview"
            className={`icon-btn ${showPreview ? 'is-active' : ''}`}
            onClick={onTogglePreview}
            title={scTip('Toggle Preview', 'toggle-preview')}
          >
            <Eye size={14} strokeWidth={1.5} />
            <span>Preview</span>
          </button>
        )}

        {/* 3. Publish & Export */}
        <button
          id="btn-open-publish"
          className="icon-btn topbar-desktop-only"
          onClick={onOpenPublish}
          title={scTip('Publish & Export', 'open-publish')}
        >
          <Send size={13} strokeWidth={1.5} />
          <span>Publish</span>
        </button>

        {/* 4. Studio Inspector & Co-Editor */}
        <button
          id="btn-toggle-inspector"
          className={`icon-btn icon-only topbar-desktop-only ${showInspector ? 'is-active' : ''}`}
          onClick={onToggleInspector}
          title={scTip('Toggle Studio Inspector & Co-Editor', 'toggle-inspector')}
          aria-label="Toggle Studio Inspector"
        >
          <PanelRight size={15} strokeWidth={1.5} />
        </button>

        {/* 5. Unified Quiet More Menu (Desktop & Mobile) */}
        <div className="popover-anchor" ref={mobileMenuRef}>
          <button
            id="btn-more-menu"
            className={`icon-btn icon-only ${showMobileMenu ? 'is-active' : ''}`}
            onClick={() => {
              setShowAppearance(false);
              setShowMobileMenu((v) => !v);
            }}
            title="More tools, Shortcuts & Settings"
            aria-label="More options"
            aria-expanded={showMobileMenu}
          >
            <MoreHorizontal size={15} strokeWidth={1.6} />
          </button>

          {showMobileMenu && (
            <div
              className="mobile-overflow-popover"
              role="menu"
              aria-label="Document Controls"
            >
              <button
                id="menu-toggle-focus"
                className={`mobile-overflow-item ${focusActive ? 'is-active' : ''}`}
                role="menuitem"
                title={scTip('Cycle Focus Mode', 'cycle-focus-mode')}
                onClick={() => {
                  toggleFocusQuick();
                  setShowMobileMenu(false);
                }}
              >
                <Focus size={14} strokeWidth={1.5} />
                <span>Focus Mode</span>
                <span className="mobile-overflow-state">
                  {focusActive
                    ? prefs.focusMode === 'sentence'
                      ? 'Sentence'
                      : 'Paragraph'
                    : sc('cycle-focus-mode')}
                </span>
              </button>

              <button
                id="menu-toggle-format-bar"
                className={`mobile-overflow-item ${showFormatBar ? 'is-active' : ''}`}
                role="menuitem"
                title={scTip('Toggle Formatting Bar (BIU)', 'toggle-format-bar')}
                onClick={() => {
                  onToggleFormatBar();
                  setShowMobileMenu(false);
                }}
              >
                <span className="biu-label" style={{ width: 14, textAlign: 'center' }}>
                  <strong>B</strong>
                </span>
                <span>Formatting Bar (BIU)</span>
                <span className="mobile-overflow-state">
                  {showFormatBar ? 'On' : sc('toggle-format-bar')}
                </span>
              </button>

              <button
                className="mobile-overflow-item topbar-mobile-only-item"
                role="menuitem"
                title={scTip('Appearance & Craft', 'toggle-appearance')}
                onClick={() => {
                  setShowMobileMenu(false);
                  setShowAppearance(true);
                }}
              >
                <span
                  style={{
                    fontFamily: 'var(--font-serif)',
                    fontSize: 13,
                    width: 14,
                    textAlign: 'center',
                  }}
                >
                  Aa
                </span>
                <span>Appearance &amp; Craft</span>
                {sc('toggle-appearance') && (
                  <span className="mobile-overflow-state">{sc('toggle-appearance')}</span>
                )}
              </button>

              {docKind === 'av' && onOpenTeleprompter && (
                <button
                  id="btn-toggle-preview"
                  className={`mobile-overflow-item ${showPreview ? 'is-active' : ''}`}
                  role="menuitem"
                  title={scTip('Two-Column Preview', 'toggle-preview')}
                  onClick={() => {
                    onTogglePreview();
                    setShowMobileMenu(false);
                  }}
                >
                  <Eye size={14} strokeWidth={1.5} />
                  <span>Two-Column Preview</span>
                  <span className="mobile-overflow-state">{sc('toggle-preview')}</span>
                </button>
              )}

              {docKind !== 'av' && onOpenTeleprompter && (
                <button
                  className="mobile-overflow-item"
                  role="menuitem"
                  title={scTip('Open Teleprompter', 'open-teleprompter')}
                  onClick={() => {
                    setShowMobileMenu(false);
                    onOpenTeleprompter();
                  }}
                >
                  <MonitorPlay size={14} strokeWidth={1.5} />
                  <span>Teleprompter</span>
                  <span className="mobile-overflow-state">{sc('open-teleprompter')}</span>
                </button>
              )}

              {onToggleSplitDoc && (
                <button
                  id="btn-toggle-split-doc"
                  className={`mobile-overflow-item ${showSplitDoc ? 'is-active' : ''}`}
                  role="menuitem"
                  title={scTip('Toggle Split Document Pane', 'toggle-split')}
                  onClick={() => {
                    setShowMobileMenu(false);
                    onToggleSplitDoc();
                  }}
                >
                  <Columns2 size={14} strokeWidth={1.5} />
                  <span>Split Document</span>
                  <span className="mobile-overflow-state">
                    {showSplitDoc ? 'On' : sc('toggle-split')}
                  </span>
                </button>
              )}

              {onOpenQuickCapture && (
                <button
                  id="btn-quick-capture"
                  className="mobile-overflow-item"
                  role="menuitem"
                  title={scTip('Quick Capture Note', 'quick-capture')}
                  onClick={() => {
                    setShowMobileMenu(false);
                    onOpenQuickCapture();
                  }}
                >
                  <Zap size={14} strokeWidth={1.5} />
                  <span>Quick Capture</span>
                  <span className="mobile-overflow-state">{sc('quick-capture')}</span>
                </button>
              )}

              <div className="doc-menu-divider" />

              <button
                id="btn-open-history"
                className="mobile-overflow-item"
                role="menuitem"
                title={scTip('History & Backups', 'open-history')}
                onClick={() => {
                  setShowMobileMenu(false);
                  onOpenHistory();
                }}
              >
                <History size={14} strokeWidth={1.5} />
                <span>History &amp; Backups</span>
                <span className="mobile-overflow-state">{sc('open-history')}</span>
              </button>

              <button
                className="mobile-overflow-item topbar-mobile-only-item"
                role="menuitem"
                title={scTip('Publish & Export', 'open-publish')}
                onClick={() => {
                  setShowMobileMenu(false);
                  onOpenPublish();
                }}
              >
                <Send size={14} strokeWidth={1.5} />
                <span>Publish &amp; Export</span>
                {sc('open-publish') && (
                  <span className="mobile-overflow-state">{sc('open-publish')}</span>
                )}
              </button>

              <button
                className={`mobile-overflow-item topbar-mobile-only-item ${showInspector ? 'is-active' : ''}`}
                role="menuitem"
                title={scTip('Studio Inspector', 'toggle-inspector')}
                onClick={() => {
                  setShowMobileMenu(false);
                  onToggleInspector();
                }}
              >
                <PanelRight size={14} strokeWidth={1.5} />
                <span>Studio Inspector</span>
                {sc('toggle-inspector') && (
                  <span className="mobile-overflow-state">{sc('toggle-inspector')}</span>
                )}
              </button>

              {onOpenShortcuts && (
                <button
                  id="btn-open-shortcuts"
                  className="mobile-overflow-item"
                  role="menuitem"
                  onClick={() => {
                    setShowMobileMenu(false);
                    onOpenShortcuts();
                  }}
                >
                  <Keyboard size={14} strokeWidth={1.5} />
                  <span>Keyboard Shortcuts</span>
                </button>
              )}

              <button
                id="btn-open-settings"
                className="mobile-overflow-item"
                role="menuitem"
                title={scTip('Open Settings', 'open-settings')}
                onClick={() => {
                  setShowMobileMenu(false);
                  onOpenSettings();
                }}
              >
                <Settings size={14} strokeWidth={1.5} />
                <span>Settings</span>
                <span className="mobile-overflow-state">{sc('open-settings')}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

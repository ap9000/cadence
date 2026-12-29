import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Columns2,
  Eye,
  Focus,
  History,
  MonitorPlay,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Send,
  Settings,
  Zap,
} from 'lucide-react';
import type { AppPreferences, DocKind, EditorFont, FocusMode, ThemeMode } from '../types';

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
  // Upgraded optional props (100% backwards-compatible)
  onOpenTeleprompter?: () => void;
  showSplitDoc?: boolean;
  onToggleSplitDoc?: () => void;
  onOpenQuickCapture?: () => void;
  isRawSource?: boolean;
  onToggleRawSource?: () => void;
  onRenameDoc?: (newName: string) => void | Promise<void>;
}

const KIND_LABELS: Record<DocKind, string> = {
  markdown: 'Markdown',
  fountain: 'Screenplay',
  av: 'AV Script',
};

const THEME_SWATCHES: { id: ThemeMode; label: string; bg: string; ink: string }[] = [
  { id: 'paper', label: 'Paper', bg: '#faf9f6', ink: '#1a1a18' },
  { id: 'light', label: 'Light', bg: '#ffffff', ink: '#141414' },
  { id: 'graphite', label: 'Graphite', bg: '#1a1a1a', ink: '#e8e8e5' },
  { id: 'midnight', label: 'Midnight', bg: '#0d0d0d', ink: '#e0e0dc' },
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
  onOpenTeleprompter,
  showSplitDoc = false,
  onToggleSplitDoc,
  onOpenQuickCapture,
  isRawSource,
  onToggleRawSource,
  onRenameDoc,
}: TopBarProps) {
  const isMac = useMemo(() => detectIsMac(isMacDesktop), [isMacDesktop]);
  const mod = isMac ? '⌘' : 'Ctrl+';
  const shiftMod = isMac ? '⇧⌘' : 'Ctrl+Shift+';

  const [showAppearance, setShowAppearance] = useState(false);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const cancelRenameRef = useRef(false);

  const displayTitle = useMemo(() => docName.replace(EXT_REGEX, ''), [docName]);

  // Exit rename cleanly if the active document changes underneath
  useEffect(() => {
    setIsRenaming(false);
  }, [docName]);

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
    setIsRenaming(true);
  };

  const commitRename = () => {
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false;
      setIsRenaming(false);
      return;
    }
    setIsRenaming(false);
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
    setIsRenaming(false);
  };

  useEffect(() => {
    if (!showAppearance && !showMobileMenu) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (showAppearance && popoverRef.current && !popoverRef.current.contains(target)) {
        setShowAppearance(false);
      }
      if (showMobileMenu && mobileMenuRef.current && !mobileMenuRef.current.contains(target)) {
        setShowMobileMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowAppearance(false);
        setShowMobileMenu(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [showAppearance, showMobileMenu]);

  const rawSourceActive = isRawSource ?? prefs.showMarkdownSyntax;
  const handleToggleRawSource = (checked: boolean) => {
    if (onToggleRawSource) {
      onToggleRawSource();
    } else {
      onUpdatePrefs({ showMarkdownSyntax: checked });
    }
  };

  const hasCraftActive =
    prefs.typewriterScroll ||
    prefs.syntaxHighlight ||
    prefs.styleCheck ||
    Boolean(prefs.smartTypography);

  const focusActive = prefs.focusMode !== 'off';
  const toggleFocusQuick = () => {
    onUpdatePrefs({ focusMode: focusActive ? 'off' : 'paragraph' });
  };

  // When the full-height sidebar is collapsed on macOS, reserve the 78px traffic-light zone
  const needsMacInset = isMacDesktop && !showSidebar;
  const anyPopoverOpen = showAppearance || showMobileMenu || isRenaming;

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
            title={`Show Library (${mod}\\)`}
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
          <span className="format-badge" data-tauri-drag-region>
            {KIND_LABELS[docKind]}
          </span>
          {rawSourceActive && (
            <button
              type="button"
              className="raw-source-badge"
              onClick={() => handleToggleRawSource(false)}
              title={`Raw Source active — click or press ${mod}/ for Live Preview`}
            >
              RAW
            </button>
          )}
          {!isSaved && <span className="save-dot">· Editing</span>}
        </div>
      </div>

      {/* Native macOS drag spacer */}
      <div className="topbar-drag-spacer" data-tauri-drag-region />

      <div className="topbar-right">
        {/* Quick Capture */}
        {onOpenQuickCapture && (
          <button
            id="btn-quick-capture"
            className="icon-btn icon-only topbar-desktop-only"
            onClick={onOpenQuickCapture}
            title={`Quick Capture to Inbox (${shiftMod}N)`}
            aria-label="Quick Capture"
          >
            <Zap size={14} strokeWidth={1.5} />
          </button>
        )}

        {/* 1-Click iA Writer Focus Mode toggle */}
        <button
          id="btn-toggle-focus-mode"
          className={`icon-btn topbar-desktop-only ${focusActive ? 'is-active' : ''}`}
          onClick={toggleFocusQuick}
          title={
            focusActive
              ? `Focus Mode: ${prefs.focusMode === 'sentence' ? 'Sentence' : 'Paragraph'} (${shiftMod}D to cycle)`
              : `Focus Mode — bring current paragraph to forefront (${shiftMod}D)`
          }
          aria-pressed={focusActive}
          aria-label="Toggle Focus Mode"
        >
          <Focus size={14} strokeWidth={1.5} />
          <span>Focus</span>
        </button>

        {/* Quiet Bear-style BIU Formatting Strip Toggle */}
        <button
          id="btn-toggle-format-bar"
          className={`icon-btn topbar-desktop-only ${showFormatBar ? 'is-active' : ''}`}
          onClick={onToggleFormatBar}
          title={`Formatting Bar · ${mod}B Bold · ${mod}I Italic · ${mod}1–3 Headings`}
          aria-pressed={showFormatBar}
          aria-label="Toggle Formatting Bar"
        >
          <span className="biu-label">
            <strong>B</strong>
            <em>I</em>
            <span className="biu-u">U</span>
          </span>
        </button>

        {/* Quiet Aa Appearance & Craft Popover */}
        <div className="popover-anchor" ref={popoverRef}>
          <button
            id="btn-appearance-menu"
            className={`icon-btn topbar-desktop-only ${showAppearance || hasCraftActive ? 'is-active' : ''}`}
            onClick={() => setShowAppearance((v) => !v)}
            title="Themes, Typography, Focus & Craft"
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
                  {THEME_SWATCHES.map((t) => (
                    <button
                      key={t.id}
                      id={`btn-theme-${t.id}`}
                      className={`theme-swatch-btn ${prefs.theme === t.id ? 'is-selected' : ''}`}
                      onClick={() => onUpdatePrefs({ theme: t.id })}
                    >
                      <span
                        className="theme-swatch-chip"
                        style={{ background: t.bg, color: t.ink }}
                      >
                        Aa
                      </span>
                      <span className="theme-swatch-name">{t.label}</span>
                    </button>
                  ))}
                </div>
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
                <div className="popover-label">Drafting Craft</div>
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
                  <label className="craft-toggle-row">
                    <span>Syntax Highlighting</span>
                    <input
                      id="toggle-syntax"
                      type="checkbox"
                      checked={prefs.syntaxHighlight}
                      onChange={(e) => onUpdatePrefs({ syntaxHighlight: e.target.checked })}
                    />
                  </label>
                  <label className="craft-toggle-row">
                    <span>Style Check</span>
                    <input
                      id="toggle-style"
                      type="checkbox"
                      checked={prefs.styleCheck}
                      onChange={(e) => onUpdatePrefs({ styleCheck: e.target.checked })}
                    />
                  </label>
                  <label
                    className="craft-toggle-row"
                    title={`Keep raw Markdown markers (*, **, #, >) softly dimmed in place (${mod}/). Uncheck to hide markers until clicked.`}
                  >
                    <span className="craft-toggle-label-with-kbd">
                      <span>Raw Source</span>
                      <span className="kbd-hint">{mod}/</span>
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

        {/* Split Document View */}
        {onToggleSplitDoc && (
          <button
            id="btn-toggle-split-doc"
            className={`icon-btn icon-only topbar-desktop-only ${showSplitDoc ? 'is-active' : ''}`}
            onClick={onToggleSplitDoc}
            title={`Toggle Split Document (${isMac ? '⌥' : 'Alt'}+Click any doc)`}
            aria-pressed={showSplitDoc}
            aria-label="Toggle Split Document"
          >
            <Columns2 size={14} strokeWidth={1.5} />
          </button>
        )}

        {/* Teleprompter (prominent in TopBar for AV scripts; accessible via shortcut/Preview/Cmd+K for all docs) */}
        {onOpenTeleprompter && docKind === 'av' && (
          <button
            id="btn-open-teleprompter"
            className="icon-btn topbar-prompter-primary"
            onClick={onOpenTeleprompter}
            title={`Open Live Teleprompter (${shiftMod}T)`}
            aria-label="Open Teleprompter"
          >
            <MonitorPlay size={14} strokeWidth={1.5} />
            <span>Prompter</span>
          </button>
        )}

        {/* Preview (kept visible on mobile for non-AV, or desktop-only when AV shows Prompter on mobile) */}
        <button
          id="btn-toggle-preview"
          className={`icon-btn ${showPreview ? 'is-active' : ''} ${docKind === 'av' && onOpenTeleprompter ? 'topbar-desktop-only' : ''}`}
          onClick={onTogglePreview}
          title={`Toggle Preview (${mod}E)`}
        >
          <Eye size={14} strokeWidth={1.5} />
          <span>Preview</span>
        </button>

        <button
          id="btn-open-history"
          className="icon-btn icon-only topbar-desktop-only"
          onClick={onOpenHistory}
          title={`Draft History & Backups (${shiftMod}H)`}
          aria-label="Draft History"
        >
          <History size={14} strokeWidth={1.5} />
        </button>

        <button
          id="btn-open-publish"
          className="icon-btn topbar-desktop-only"
          onClick={onOpenPublish}
          title={`Publish & Export (${shiftMod}P)`}
        >
          <Send size={13} strokeWidth={1.5} />
          <span>Publish</span>
        </button>

        <div className="topbar-divider topbar-desktop-only" />

        <button
          id="btn-toggle-inspector"
          className={`icon-btn icon-only topbar-desktop-only ${showInspector ? 'is-active' : ''}`}
          onClick={onToggleInspector}
          title={`Toggle Studio Inspector (${mod}J)`}
          aria-label="Toggle Studio Inspector"
        >
          <PanelRight size={15} strokeWidth={1.5} />
        </button>

        <button
          id="btn-open-settings"
          className="icon-btn icon-only topbar-desktop-only"
          onClick={onOpenSettings}
          title={`Settings, Connections & Backup (${mod},)`}
          aria-label="Settings"
        >
          <Settings size={14} strokeWidth={1.5} />
        </button>

        {/* Clean Mobile Overflow Popover (<= 820px) */}
        <div className="popover-anchor topbar-mobile-only" ref={mobileMenuRef}>
          <button
            id="btn-mobile-overflow"
            className={`icon-btn icon-only ${showMobileMenu ? 'is-active' : ''}`}
            onClick={() => {
              setShowAppearance(false);
              setShowMobileMenu((v) => !v);
            }}
            title="More options"
            aria-label="More options"
            aria-expanded={showMobileMenu}
          >
            <MoreHorizontal size={16} strokeWidth={1.6} />
          </button>

          {showMobileMenu && (
            <div
              className="mobile-overflow-popover"
              role="menu"
              aria-label="Document Controls"
            >
              <button
                className={`mobile-overflow-item ${focusActive ? 'is-active' : ''}`}
                role="menuitem"
                onClick={() => {
                  toggleFocusQuick();
                  setShowMobileMenu(false);
                }}
              >
                <Focus size={14} strokeWidth={1.5} />
                <span>Focus Mode</span>
                {focusActive && <span className="mobile-overflow-state">On</span>}
              </button>

              <button
                className={`mobile-overflow-item ${showFormatBar ? 'is-active' : ''}`}
                role="menuitem"
                onClick={() => {
                  onToggleFormatBar();
                  setShowMobileMenu(false);
                }}
              >
                <span className="biu-label" style={{ width: 14, textAlign: 'center' }}>
                  <strong>B</strong>
                </span>
                <span>Formatting Bar (BIU)</span>
                {showFormatBar && <span className="mobile-overflow-state">On</span>}
              </button>

              <button
                className="mobile-overflow-item"
                role="menuitem"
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
              </button>

              {docKind === 'av' && onOpenTeleprompter && (
                <button
                  className={`mobile-overflow-item ${showPreview ? 'is-active' : ''}`}
                  role="menuitem"
                  onClick={() => {
                    onTogglePreview();
                    setShowMobileMenu(false);
                  }}
                >
                  <Eye size={14} strokeWidth={1.5} />
                  <span>Two-Column Preview</span>
                </button>
              )}

              {docKind !== 'av' && onOpenTeleprompter && (
                <button
                  className="mobile-overflow-item"
                  role="menuitem"
                  onClick={() => {
                    setShowMobileMenu(false);
                    onOpenTeleprompter();
                  }}
                >
                  <MonitorPlay size={14} strokeWidth={1.5} />
                  <span>Teleprompter</span>
                </button>
              )}

              {onToggleSplitDoc && (
                <button
                  className={`mobile-overflow-item ${showSplitDoc ? 'is-active' : ''}`}
                  role="menuitem"
                  onClick={() => {
                    setShowMobileMenu(false);
                    onToggleSplitDoc();
                  }}
                >
                  <Columns2 size={14} strokeWidth={1.5} />
                  <span>Split Document</span>
                  {showSplitDoc && <span className="mobile-overflow-state">On</span>}
                </button>
              )}

              {onOpenQuickCapture && (
                <button
                  className="mobile-overflow-item"
                  role="menuitem"
                  onClick={() => {
                    setShowMobileMenu(false);
                    onOpenQuickCapture();
                  }}
                >
                  <Zap size={14} strokeWidth={1.5} />
                  <span>Quick Capture</span>
                </button>
              )}

              <div className="doc-menu-divider" />

              <button
                className="mobile-overflow-item"
                role="menuitem"
                onClick={() => {
                  setShowMobileMenu(false);
                  onOpenHistory();
                }}
              >
                <History size={14} strokeWidth={1.5} />
                <span>History &amp; Backups</span>
              </button>

              <button
                className="mobile-overflow-item"
                role="menuitem"
                onClick={() => {
                  setShowMobileMenu(false);
                  onOpenPublish();
                }}
              >
                <Send size={14} strokeWidth={1.5} />
                <span>Publish &amp; Export</span>
              </button>

              <button
                className={`mobile-overflow-item ${showInspector ? 'is-active' : ''}`}
                role="menuitem"
                onClick={() => {
                  setShowMobileMenu(false);
                  onToggleInspector();
                }}
              >
                <PanelRight size={14} strokeWidth={1.5} />
                <span>Studio Inspector</span>
              </button>

              <button
                className="mobile-overflow-item"
                role="menuitem"
                onClick={() => {
                  setShowMobileMenu(false);
                  onOpenSettings();
                }}
              >
                <Settings size={14} strokeWidth={1.5} />
                <span>Settings</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

import { useEffect, useRef, useState } from 'react';
import {
  Eye,
  Focus,
  History,
  PanelLeft,
  PanelRight,
  Send,
  Settings,
} from 'lucide-react';
import type { AppPreferences, DocKind, FocusMode, ThemeMode } from '../types';

interface TopBarProps {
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

const FOCUS_OPTIONS: { id: FocusMode; label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'sentence', label: 'Sentence' },
  { id: 'paragraph', label: 'Paragraph' },
];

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
}: TopBarProps) {
  const [showAppearance, setShowAppearance] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showAppearance) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setShowAppearance(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowAppearance(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [showAppearance]);

  const hasCraftActive =
    prefs.typewriterScroll || prefs.syntaxHighlight || prefs.styleCheck;

  const focusActive = prefs.focusMode !== 'off';
  const toggleFocusQuick = () => {
    onUpdatePrefs({ focusMode: focusActive ? 'off' : 'paragraph' });
  };

  // When the full-height sidebar is collapsed on macOS, reserve the 78px traffic-light zone
  const needsMacInset = isMacDesktop && !showSidebar;

  return (
    <header
      className={`topbar chrome-fade ${needsMacInset ? 'mac-inset' : ''}`}
      data-tauri-drag-region
    >
      <div className="topbar-left" data-tauri-drag-region>
        {!showSidebar && (
          <button
            id="btn-toggle-sidebar"
            className="icon-btn icon-only"
            onClick={onToggleSidebar}
            title="Show Library (⌘\)"
            aria-label="Show Library"
          >
            <PanelLeft size={15} strokeWidth={1.5} />
          </button>
        )}

        <div className="doc-title-bar" data-tauri-drag-region>
          <h1 className="doc-title-heading" title={docName} data-tauri-drag-region>
            {docName.replace(/\.(av\.md|fountain|md|txt)$/i, '')}
          </h1>
          <span className="format-badge" data-tauri-drag-region>
            {KIND_LABELS[docKind]}
          </span>
          {!isSaved && <span className="save-dot">· Editing</span>}
        </div>
      </div>

      {/* Native macOS drag spacer */}
      <div className="topbar-drag-spacer" data-tauri-drag-region />

      <div className="topbar-right">
        {/* 1-Click iA Writer Focus Mode toggle (brings current paragraph to forefront) */}
        <button
          id="btn-toggle-focus-mode"
          className={`icon-btn ${focusActive ? 'is-active' : ''}`}
          onClick={toggleFocusQuick}
          title={
            focusActive
              ? `Focus Mode: ${prefs.focusMode === 'sentence' ? 'Sentence' : 'Paragraph'} (⌘D to turn off)`
              : 'Focus Mode — bring current paragraph to forefront (⌘D)'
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
          className={`icon-btn ${showFormatBar ? 'is-active' : ''}`}
          onClick={onToggleFormatBar}
          title="Formatting Bar (⇧⌘F) · ⌘B Bold · ⌘I Italic · ⌘1–3 Headings"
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
            className={`icon-btn ${showAppearance || hasCraftActive ? 'is-active' : ''}`}
            onClick={() => setShowAppearance((v) => !v)}
            title="Themes, Typography, Focus & Craft"
            aria-expanded={showAppearance}
          >
            <span style={{ fontFamily: 'var(--font-serif)', fontSize: 13.5, letterSpacing: '-0.02em' }}>
              Aa
            </span>
          </button>

          {showAppearance && (
            <div className="appearance-popover" id="appearance-popover" role="dialog" aria-label="Appearance & Craft">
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
                      onClick={() => onUpdatePrefs({ fontSize: Math.max(13, prefs.fontSize - 1) })}
                      aria-label="Decrease font size"
                    >
                      −
                    </button>
                    <span className="size-step-val">{prefs.fontSize}</span>
                    <button
                      className="size-step-btn"
                      onClick={() => onUpdatePrefs({ fontSize: Math.min(22, prefs.fontSize + 1) })}
                      aria-label="Increase font size"
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="segmented-row">
                  {(['mono', 'serif', 'sans'] as const).map((f) => (
                    <button
                      key={f}
                      id={`btn-font-${f}`}
                      className={`segmented-btn ${prefs.font === f ? 'is-selected' : ''}`}
                      onClick={() => onUpdatePrefs({ font: f })}
                    >
                      {f === 'mono' ? 'Mono' : f === 'serif' ? 'Serif' : 'Sans'}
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
                    title="Keep Markdown markers (*, **, #, >) softly dimmed in place with zero text jumping. Uncheck to hide markers until clicked."
                  >
                    <span>Whisper Syntax</span>
                    <input
                      id="toggle-show-syntax"
                      type="checkbox"
                      checked={prefs.showMarkdownSyntax}
                      onChange={(e) => onUpdatePrefs({ showMarkdownSyntax: e.target.checked })}
                    />
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>

        <button
          id="btn-toggle-preview"
          className={`icon-btn ${showPreview ? 'is-active' : ''}`}
          onClick={onTogglePreview}
          title="Toggle Preview (⌘P)"
        >
          <Eye size={14} strokeWidth={1.5} />
          <span>Preview</span>
        </button>

        <button
          id="btn-open-history"
          className="icon-btn icon-only"
          onClick={onOpenHistory}
          title="Draft History & Backups (⌘⇧H)"
          aria-label="Draft History"
        >
          <History size={14} strokeWidth={1.5} />
        </button>

        <button
          id="btn-open-publish"
          className="icon-btn"
          onClick={onOpenPublish}
          title="Publish & Export (⌘⇧P)"
        >
          <Send size={13} strokeWidth={1.5} />
          <span>Publish</span>
        </button>

        <div className="topbar-divider" />

        <button
          id="btn-toggle-inspector"
          className={`icon-btn icon-only ${showInspector ? 'is-active' : ''}`}
          onClick={onToggleInspector}
          title="Toggle Studio Inspector"
          aria-label="Toggle Studio Inspector"
        >
          <PanelRight size={15} strokeWidth={1.5} />
        </button>

        <button
          id="btn-open-settings"
          className="icon-btn icon-only"
          onClick={onOpenSettings}
          title="Settings, Connections & Backup (⌘,)"
          aria-label="Settings"
        >
          <Settings size={14} strokeWidth={1.5} />
        </button>
      </div>
    </header>
  );
}

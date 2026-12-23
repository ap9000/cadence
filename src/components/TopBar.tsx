import {
  AlignCenter,
  BookOpen,
  Eye,
  Focus,
  History,
  PanelLeft,
  PanelRight,
  Send,
  Settings,
  Sparkles,
  Type,
  Wand2,
} from 'lucide-react';
import type { AppPreferences, DocKind, FocusMode, ThemeMode } from '../types';

interface TopBarProps {
  docName: string;
  docKind: DocKind;
  isSaved: boolean;
  prefs: AppPreferences;
  showSidebar: boolean;
  showPreview: boolean;
  showInspector: boolean;
  onToggleSidebar: () => void;
  onTogglePreview: () => void;
  onToggleInspector: () => void;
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

const FOCUS_CYCLE: FocusMode[] = ['off', 'sentence', 'paragraph'];
const THEME_CYCLE: ThemeMode[] = ['paper', 'daylight', 'ink'];

export function TopBar({
  docName,
  docKind,
  isSaved,
  prefs,
  showSidebar,
  showPreview,
  showInspector,
  onToggleSidebar,
  onTogglePreview,
  onToggleInspector,
  onUpdatePrefs,
  onOpenHistory,
  onOpenPublish,
  onOpenSettings,
}: TopBarProps) {
  const cycleFocus = () => {
    const next = FOCUS_CYCLE[(FOCUS_CYCLE.indexOf(prefs.focusMode) + 1) % FOCUS_CYCLE.length];
    onUpdatePrefs({ focusMode: next });
  };

  const cycleTheme = () => {
    const next = THEME_CYCLE[(THEME_CYCLE.indexOf(prefs.theme) + 1) % THEME_CYCLE.length];
    onUpdatePrefs({ theme: next });
  };

  const cycleFont = () => {
    const fonts: AppPreferences['font'][] = ['mono', 'serif', 'sans'];
    const next = fonts[(fonts.indexOf(prefs.font) + 1) % fonts.length];
    onUpdatePrefs({ font: next });
  };

  return (
    <header className="topbar chrome-fade">
      <div className="topbar-left">
        <button
          id="btn-toggle-sidebar"
          className={`icon-btn icon-only ${showSidebar ? 'is-active' : ''}`}
          onClick={onToggleSidebar}
          title="Toggle Library (⌘\)"
          aria-label="Toggle Library"
        >
          <PanelLeft size={16} />
        </button>

        <div className="topbar-divider" />

        <div className="doc-title-bar">
          <h1 className="doc-title-heading" title={docName}>
            {docName.replace(/\.(av\.md|fountain|md|txt)$/i, '')}
          </h1>
          <span className="format-badge">{KIND_LABELS[docKind]}</span>
          <span className="save-dot">{isSaved ? 'Saved' : 'Editing…'}</span>
        </div>
      </div>

      <div className="topbar-right">
        <button
          id="btn-focus-mode"
          className={`icon-btn ${prefs.focusMode !== 'off' ? 'is-active' : ''}`}
          onClick={cycleFocus}
          title="Focus Mode: Off / Sentence / Paragraph"
        >
          <Focus size={14} />
          <span>
            {prefs.focusMode === 'off'
              ? 'Focus'
              : prefs.focusMode === 'sentence'
                ? 'Sentence'
                : 'Paragraph'}
          </span>
        </button>

        <button
          id="btn-typewriter"
          className={`icon-btn icon-only ${prefs.typewriterScroll ? 'is-active' : ''}`}
          onClick={() => onUpdatePrefs({ typewriterScroll: !prefs.typewriterScroll })}
          title="Typewriter Scroll (center active line)"
          aria-label="Typewriter Scroll"
        >
          <AlignCenter size={15} />
        </button>

        <button
          id="btn-syntax-highlight"
          className={`icon-btn ${prefs.syntaxHighlight ? 'is-active' : ''}`}
          onClick={() => onUpdatePrefs({ syntaxHighlight: !prefs.syntaxHighlight })}
          title="Syntax Highlighting (parts of speech)"
        >
          <Wand2 size={14} />
          <span>Syntax</span>
        </button>

        <button
          id="btn-style-check"
          className={`icon-btn ${prefs.styleCheck ? 'is-active' : ''}`}
          onClick={() => onUpdatePrefs({ styleCheck: !prefs.styleCheck })}
          title="Style Check (clichés, filler, passive voice)"
        >
          <BookOpen size={14} />
          <span>Style</span>
        </button>

        <div className="topbar-divider" />

        <button
          id="btn-cycle-font"
          className="icon-btn"
          onClick={cycleFont}
          title="Switch editor typeface (Mono / Serif / Sans)"
        >
          <Type size={14} />
          <span style={{ textTransform: 'capitalize' }}>{prefs.font}</span>
        </button>

        <button
          id="btn-cycle-theme"
          className="icon-btn"
          onClick={cycleTheme}
          title="Switch theme (Paper / Daylight / Ink)"
        >
          <span style={{ textTransform: 'capitalize' }}>{prefs.theme}</span>
        </button>

        <div className="topbar-divider" />

        <button
          id="btn-toggle-preview"
          className={`icon-btn ${showPreview ? 'is-active' : ''}`}
          onClick={onTogglePreview}
          title="Toggle Formatted Preview (⌘P)"
        >
          <Eye size={14} />
          <span>Preview</span>
        </button>

        <button
          id="btn-open-history"
          className="icon-btn icon-only"
          onClick={onOpenHistory}
          title="Draft History & Cloud Backups (⌘⇧H)"
          aria-label="Draft History"
        >
          <History size={15} />
        </button>

        <button
          id="btn-open-publish"
          className="icon-btn"
          onClick={onOpenPublish}
          title="Publish & Smart Export (⌘⇧P)"
        >
          <Send size={13} />
          <span>Publish</span>
        </button>

        <button
          id="btn-toggle-inspector"
          className={`icon-btn ${showInspector ? 'is-active' : ''}`}
          onClick={onToggleInspector}
          title="Toggle Co-Editor & Outline"
        >
          <Sparkles size={14} />
          <span>Studio</span>
          <PanelRight size={14} />
        </button>

        <button
          id="btn-open-settings"
          className="icon-btn icon-only"
          onClick={onOpenSettings}
          title="Settings, Connections & Backup (⌘,)"
          aria-label="Settings"
        >
          <Settings size={15} />
        </button>
      </div>
    </header>
  );
}

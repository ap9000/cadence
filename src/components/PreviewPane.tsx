import { Fragment, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  FileText,
  MonitorPlay,
  Printer,
  Send,
  Sparkles,
  Stamp,
  StickyNote,
  UserCheck,
} from 'lucide-react';
import type { DocKind, ExportFormat, WorkspaceDocument } from '../types';
import { renderMarkdownHtml, resolveContentBlocks } from '../services/markdown';
import { parseFountain, renderFountainHtml } from '../services/fountain';
import { formatDuration, getAvCueSpec, parseAvScript } from '../services/avScript';
import {
  parseInlineMarkdown,
  unescapeInlineMarkdown,
  type RichInlineNode,
} from '../services/inlineMarkdown';

export interface PreviewPaneProps {
  docKind: DocKind;
  content: string;
  speakingWpm: number;
  docPath?: string;
  workspaceDocuments?: WorkspaceDocument[];
  onOpenPublish?: () => void;
  includeNonPrintingFountain?: boolean;
  onToggleNonPrintingFountain?: () => void;
  highlightCharacter?: string | null;
  onHighlightCharacter?: (char: string | null) => void;
  syncScrollLine?: number | null;
  onClickLine?: (line: number) => void;
  onOpenTeleprompter?: () => void;
  onExportFormat?: (format: ExportFormat) => void;
  onOpenWikiLink?: (target: string) => void;
}

interface ExportMenuOption {
  format: ExportFormat;
  label: string;
  ext: string;
}

function getExportOptions(docKind: DocKind): ExportMenuOption[] {
  if (docKind === 'fountain') {
    return [
      { format: 'pdf', label: 'Screenplay PDF', ext: '.pdf' },
      { format: 'fdx', label: 'Final Draft', ext: '.fdx' },
      { format: 'docx', label: 'Word Document', ext: '.docx' },
      { format: 'html', label: 'Web Preview', ext: '.html' },
      { format: 'fountain', label: 'Fountain Source', ext: '.fountain' },
    ];
  }
  if (docKind === 'av') {
    return [
      { format: 'pdf', label: 'AV Script PDF', ext: '.pdf' },
      { format: 'srt', label: 'Subtitles', ext: '.srt' },
      { format: 'docx', label: 'Word Document', ext: '.docx' },
      { format: 'html', label: 'Two-Column HTML', ext: '.html' },
      { format: 'markdown', label: 'Markdown Source', ext: '.md' },
    ];
  }
  return [
    { format: 'pdf', label: 'Typeset PDF', ext: '.pdf' },
    { format: 'docx', label: 'Word Document', ext: '.docx' },
    { format: 'epub', label: 'EPUB Book', ext: '.epub' },
    { format: 'html', label: 'Standalone HTML', ext: '.html' },
    { format: 'markdown', label: 'Markdown Source', ext: '.md' },
  ];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeSafeLink(rawUrl: string): string | null {
  const url = rawUrl.trim();
  if (!url) return null;
  let compact = '';
  for (let i = 0; i < url.length; i++) {
    if (url.charCodeAt(i) > 0x20) compact += url[i].toLowerCase();
  }
  if (
    compact.startsWith('javascript:') ||
    compact.startsWith('vbscript:') ||
    compact.startsWith('data:')
  ) {
    return null;
  }
  if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url) || url.startsWith('#')) {
    return url;
  }
  return null;
}

function renderAvInlineSlice(
  raw: string,
  start: number,
  end: number,
  nodes: RichInlineNode[]
): string {
  let out = '';
  let cursor = start;

  for (const node of nodes) {
    if (node.from > cursor) {
      out += escapeHtml(unescapeInlineMarkdown(raw.slice(cursor, node.from)));
    }
    const innerStart = node.from + node.openLen;
    const innerEnd = node.to - node.closeLen;

    if (node.kind === 'code') {
      out += `<code>${escapeHtml(raw.slice(innerStart, innerEnd))}</code>`;
    } else if (node.kind === 'link') {
      const label = escapeHtml(unescapeInlineMarkdown(node.label ?? raw.slice(innerStart, innerEnd)));
      const safe = sanitizeSafeLink(node.target ?? '');
      if (safe) {
        out += `<a href="${escapeHtml(safe)}" target="_blank" rel="noreferrer">${label}</a>`;
      } else {
        out += label;
      }
    } else if (node.kind === 'wikilink') {
      const target = node.target ?? raw.slice(innerStart, innerEnd);
      const label = node.label ?? target;
      out += `<span class="md-wikilink" data-wikilink="${escapeHtml(target)}" role="link" tabindex="0">${escapeHtml(label)}</span>`;
    } else if (node.kind === 'image') {
      const alt = node.label ?? '';
      out += escapeHtml(unescapeInlineMarkdown(alt));
    } else if (node.kind === 'footnote') {
      const id = node.target ?? raw.slice(innerStart, innerEnd);
      out += `<sup class="md-footnote-ref">[${escapeHtml(id)}]</sup>`;
    } else {
      const inner = renderAvInlineSlice(raw, innerStart, innerEnd, node.children || []);
      if (node.kind === 'bold-italic') out += `<strong><em>${inner}</em></strong>`;
      else if (node.kind === 'bold') out += `<strong>${inner}</strong>`;
      else if (node.kind === 'italic') out += `<em>${inner}</em>`;
      else if (node.kind === 'underline') out += `<u>${inner}</u>`;
      else if (node.kind === 'strike') out += `<del>${inner}</del>`;
    }
    cursor = node.to;
  }

  if (cursor < end) {
    out += escapeHtml(unescapeInlineMarkdown(raw.slice(cursor, end)));
  }
  return out;
}

function renderAvInlineHtml(line: string): string {
  const nodes = parseInlineMarkdown(line, {
    mode: 'markdown',
    wikilinks: true,
    footnotes: true,
  });
  return renderAvInlineSlice(line, 0, line.length, nodes);
}

export function PreviewPane({
  docKind,
  content,
  speakingWpm,
  docPath = '',
  workspaceDocuments,
  onOpenPublish,
  includeNonPrintingFountain,
  onToggleNonPrintingFountain,
  highlightCharacter,
  onHighlightCharacter,
  syncScrollLine,
  onClickLine,
  onOpenTeleprompter,
  onExportFormat,
  onOpenWikiLink,
}: PreviewPaneProps) {
  // Defer heavy parsing & HTML rendering so keystrokes never stutter
  const deferredContent = useDeferredValue(content);

  const [copied, setCopied] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  // Fountain preview controls (with controlled prop override support)
  const [fountainPaginated, setFountainPaginated] = useState(true);
  const [localNonPrinting, setLocalNonPrinting] = useState(false);
  const [localHighlightChar, setLocalHighlightChar] = useState<string | null>(null);
  const [watermarkEnabled, setWatermarkEnabled] = useState(false);
  const [watermarkText, setWatermarkText] = useState('CONFIDENTIAL');
  const [expandContentBlocks, setExpandContentBlocks] = useState(true);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const lastPreviewClickTsRef = useRef(0);

  const effectiveNonPrinting = includeNonPrintingFountain ?? localNonPrinting;
  const effectiveHighlightChar =
    highlightCharacter !== undefined ? highlightCharacter : localHighlightChar;

  const handleToggleNonPrinting = () => {
    if (onToggleNonPrintingFountain) {
      onToggleNonPrintingFountain();
    } else {
      setLocalNonPrinting((v) => !v);
    }
  };

  const handleChangeHighlightChar = (next: string | null) => {
    if (onHighlightCharacter) {
      onHighlightCharacter(next);
    } else {
      setLocalHighlightChar(next);
    }
  };

  const contentBlockResolution = useMemo(() => {
    if (docKind !== 'markdown' || !workspaceDocuments || workspaceDocuments.length === 0) {
      return { resolvedContent: deferredContent, includedPaths: [] as string[], unresolvedRefs: [] as string[] };
    }
    return resolveContentBlocks(deferredContent, workspaceDocuments, docPath);
  }, [docKind, deferredContent, workspaceDocuments, docPath]);

  const effectiveMdContent =
    expandContentBlocks && contentBlockResolution.includedPaths.length > 0
      ? contentBlockResolution.resolvedContent
      : deferredContent;

  const renderedMd = useMemo(
    () => (docKind === 'markdown' ? renderMarkdownHtml(effectiveMdContent) : ''),
    [docKind, effectiveMdContent]
  );

  const parsedFountain = useMemo(
    () => (docKind === 'fountain' ? parseFountain(deferredContent) : null),
    [docKind, deferredContent]
  );

  const renderedFountain = useMemo(
    () =>
      parsedFountain
        ? renderFountainHtml(parsedFountain, {
            paginate: fountainPaginated,
            includeNonPrinting: effectiveNonPrinting,
            highlightCharacter: effectiveHighlightChar || undefined,
            watermark: watermarkEnabled && watermarkText.trim() ? watermarkText.trim() : undefined,
          })
        : '',
    [
      parsedFountain,
      fountainPaginated,
      effectiveNonPrinting,
      effectiveHighlightChar,
      watermarkEnabled,
      watermarkText,
    ]
  );

  const parsedAv = useMemo(
    () => (docKind === 'av' ? parseAvScript(deferredContent, speakingWpm) : null),
    [docKind, deferredContent, speakingWpm]
  );

  const exportOptions = useMemo(() => getExportOptions(docKind), [docKind]);

  // Clean up copy feedback timer
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Close export dropdown on outside click or Escape
  useEffect(() => {
    if (!exportOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [exportOpen]);

  // Gentle sync-scroll when editor cursor moves
  useEffect(() => {
    if (syncScrollLine == null || syncScrollLine <= 0) return;
    if (Date.now() - lastPreviewClickTsRef.current < 380) return;

    const container = scrollRef.current;
    if (!container) return;

    const nodes = container.querySelectorAll<HTMLElement>('[data-line]');
    if (nodes.length === 0) return;

    let bestEl: HTMLElement | null = null;
    let bestLine = -1;

    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      const ln = Number(el.dataset.line);
      if (!Number.isFinite(ln)) continue;
      if (ln === syncScrollLine) {
        bestEl = el;
        bestLine = ln;
        break;
      }
      if (ln < syncScrollLine && ln > bestLine) {
        bestEl = el;
        bestLine = ln;
      }
    }

    if (!bestEl) return;

    const containerRect = container.getBoundingClientRect();
    const elRect = bestEl.getBoundingClientRect();
    const relTop = elRect.top - containerRect.top;
    const comfortablyVisible =
      relTop >= containerRect.height * 0.12 && relTop <= containerRect.height * 0.72;

    if (!comfortablyVisible) {
      const targetTop = Math.max(
        0,
        container.scrollTop + relTop - containerRect.height * 0.28
      );
      container.scrollTo({ top: targetTop, behavior: 'smooth' });
    }
  }, [syncScrollLine, docKind]);

  const handleCopyPlain = useCallback(() => {
    if (!navigator.clipboard?.writeText) return;
    navigator.clipboard
      .writeText(content)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, 2000);
      })
      .catch(() => {});
  }, [content]);

  // Delegated click handler for WikiLinks, footnotes, and data-line click-to-jump
  const handleArticleClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Don't hijack drag text selection
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;

      const wikiEl = target.closest<HTMLElement>('[data-wikilink]');
      if (wikiEl) {
        e.preventDefault();
        e.stopPropagation();
        const wikiTarget = wikiEl.dataset.wikilink;
        if (wikiTarget && onOpenWikiLink) {
          onOpenWikiLink(wikiTarget);
        }
        return;
      }

      const fnLink = target.closest<HTMLAnchorElement>('a[data-footnote]');
      if (fnLink) {
        e.preventDefault();
        const href = fnLink.getAttribute('href');
        if (href && href.startsWith('#') && scrollRef.current) {
          const dest = scrollRef.current.querySelector<HTMLElement>(
            `[id="${CSS.escape(href.slice(1))}"]`
          );
          dest?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }

      if (target.closest('a[href]')) return;

      if (onClickLine) {
        const lineEl = target.closest<HTMLElement>('[data-line]');
        if (lineEl) {
          const ln = Number(lineEl.dataset.line);
          if (Number.isFinite(ln) && ln > 0) {
            lastPreviewClickTsRef.current = Date.now();
            onClickLine(ln);
          }
        }
      }
    },
    [onClickLine, onOpenWikiLink]
  );

  const handleArticleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const target = e.target as HTMLElement | null;
      const wikiEl = target?.closest<HTMLElement>('[data-wikilink]');
      if (wikiEl?.dataset.wikilink && onOpenWikiLink) {
        e.preventDefault();
        onOpenWikiLink(wikiEl.dataset.wikilink);
      }
    },
    [onOpenWikiLink]
  );

  const fountainSceneCount = useMemo(
    () => parsedFountain?.scenes.filter((s) => s.kind === 'scene').length || 0,
    [parsedFountain]
  );

  return (
    <section className="preview-pane" aria-label="Formatted Preview">
      <div className="preview-toolbar">
        <span className="preview-toolbar-summary">
          {docKind === 'markdown' && 'Editorial Typeset Preview'}
          {docKind === 'fountain' &&
            `Courier Screenplay · ${parsedFountain?.pageCount || parsedFountain?.estimatedPages || 0}p (${fountainSceneCount} scenes)`}
          {docKind === 'av' &&
            `Two-Column AV · ${parsedAv?.totalSpokenWords || 0} spoken words · ~${formatDuration(
              parsedAv?.totalDurationSec || 0
            )} @ ${speakingWpm} WPM`}
        </span>

        <div className="preview-toolbar-actions">
          {onOpenTeleprompter && (
            <button
              type="button"
              className={`icon-btn ${docKind === 'av' ? 'is-active preview-prompter-btn' : ''}`}
              onClick={onOpenTeleprompter}
              title="Open Interactive Teleprompter"
            >
              <MonitorPlay size={13} />
              <span>Teleprompter</span>
            </button>
          )}

          <button
            type="button"
            className={`icon-btn ${copied ? 'is-copied' : ''}`}
            onClick={handleCopyPlain}
            title="Copy source text"
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? 'Copied ✓' : 'Copy'}</span>
          </button>

          {onExportFormat ? (
            <div className="preview-export-anchor" ref={exportMenuRef}>
              <button
                type="button"
                className={`icon-btn ${exportOpen ? 'is-active' : ''}`}
                onClick={() => setExportOpen((v) => !v)}
                aria-expanded={exportOpen}
                aria-haspopup="menu"
                title="Export document"
              >
                <Download size={13} />
                <span>Export</span>
                <ChevronDown size={11} />
              </button>
              {exportOpen && (
                <div className="preview-export-menu" role="menu">
                  {exportOptions.map((opt) => (
                    <button
                      key={opt.format}
                      type="button"
                      role="menuitem"
                      className="preview-export-item"
                      onClick={() => {
                        setExportOpen(false);
                        onExportFormat(opt.format);
                      }}
                    >
                      <span>{opt.label}</span>
                      <span className="preview-export-ext">{opt.ext}</span>
                    </button>
                  ))}
                  <div className="preview-export-divider" />
                  <button
                    type="button"
                    role="menuitem"
                    className="preview-export-item"
                    onClick={() => {
                      setExportOpen(false);
                      window.print();
                    }}
                  >
                    <span>Print Dialog…</span>
                    <Printer size={12} />
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="icon-btn"
              onClick={() => window.print()}
              title="Print or Save as PDF"
            >
              <Printer size={13} />
              <span>PDF / Print</span>
            </button>
          )}

          {onOpenPublish && (
            <button
              type="button"
              className="icon-btn is-active"
              onClick={onOpenPublish}
              title="Publish Draft"
            >
              <Send size={13} />
              <span>Publish…</span>
            </button>
          )}
        </div>
      </div>

      {/* Markdown Content Blocks (/chapter.md) indicator bar */}
      {docKind === 'markdown' && contentBlockResolution.includedPaths.length > 0 && (
        <div className="preview-subbar" role="toolbar" aria-label="Content block transclusion">
          <div className="preview-subbar-group">
            <button
              type="button"
              className={`preview-pill-btn ${expandContentBlocks ? 'is-active' : ''}`}
              onClick={() => setExpandContentBlocks((v) => !v)}
              title="Toggle expanding /file.md Content Blocks in preview"
            >
              <FileText size={11} />
              <span>
                {expandContentBlocks ? 'Expanded' : 'Expand'}{' '}
                {contentBlockResolution.includedPaths.length}{' '}
                {contentBlockResolution.includedPaths.length === 1 ? 'block' : 'blocks'}
              </span>
            </button>
            <span className="muted-caption" style={{ fontSize: 11 }}>
              {contentBlockResolution.includedPaths.map((p) => p.split('/').pop()).join(' · ')}
            </span>
          </div>
        </div>
      )}

      {/* Fountain Compact Preview Controls */}
      {docKind === 'fountain' && parsedFountain && (
        <div className="preview-subbar" role="toolbar" aria-label="Screenplay preview options">
          <div className="preview-subbar-group">
            <button
              type="button"
              className={`preview-pill-btn ${fountainPaginated ? 'is-active' : ''}`}
              onClick={() => setFountainPaginated((v) => !v)}
              title="Toggle true 12pt Courier paginated sheets vs continuous scroll"
            >
              <FileText size={11} />
              <span>Pages</span>
            </button>

            <button
              type="button"
              className={`preview-pill-btn ${effectiveNonPrinting ? 'is-active' : ''}`}
              onClick={handleToggleNonPrinting}
              title="Show or hide non-printing # sections, = synopses, [[notes]], and /* boneyard */"
            >
              <StickyNote size={11} />
              <span>Notes</span>
            </button>

            <button
              type="button"
              className={`preview-pill-btn ${watermarkEnabled ? 'is-active' : ''}`}
              onClick={() => setWatermarkEnabled((v) => !v)}
              title="Toggle diagonal draft watermark on screenplay pages"
            >
              <Stamp size={11} />
              <span>Watermark</span>
            </button>

            {watermarkEnabled && (
              <input
                type="text"
                className="preview-watermark-input"
                value={watermarkText}
                onChange={(e) => setWatermarkText(e.target.value)}
                placeholder="Watermark text…"
                aria-label="Watermark text"
                maxLength={40}
              />
            )}
          </div>

          {parsedFountain.characters.length > 0 && (
            <label className="preview-spotlight-picker" title="Spotlight a character's dialogue">
              <UserCheck size={11} />
              <span>Spotlight</span>
              <select
                className="preview-spotlight-select"
                value={effectiveHighlightChar || ''}
                onChange={(e) => handleChangeHighlightChar(e.target.value || null)}
                aria-label="Spotlight character"
              >
                <option value="">All Characters</option>
                {parsedFountain.characters.map((ch) => (
                  <option key={ch} value={ch}>
                    {ch}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      <div ref={scrollRef} className="preview-scroll">
        {docKind === 'markdown' && (
          <article
            className={`md-preview ${onClickLine ? 'is-clickable' : ''}`}
            onClick={handleArticleClick}
            onKeyDown={handleArticleKeyDown}
            dangerouslySetInnerHTML={{ __html: renderedMd }}
          />
        )}

        {docKind === 'fountain' && (
          <article
            className={`fountain-preview ${fountainPaginated ? 'is-paginated' : ''} ${
              onClickLine ? 'is-clickable' : ''
            }`}
            onClick={handleArticleClick}
            dangerouslySetInnerHTML={{ __html: renderedFountain }}
          />
        )}

        {docKind === 'av' && parsedAv && (
          <article
            className={`av-preview ${onClickLine ? 'is-clickable' : ''}`}
            onClick={handleArticleClick}
            onKeyDown={handleArticleKeyDown}
          >
            <div className="av-preview-header">
              <div className="av-preview-title-wrap">
                <h2 className="av-preview-title">{parsedAv.title}</h2>
                <span className="av-preview-sub">
                  {parsedAv.totalSpokenWords} spoken words · {speakingWpm} WPM
                </span>
              </div>
              <div className="av-preview-header-right">
                <span className="av-preview-timing">
                  EST. RUNTIME {formatDuration(parsedAv.totalDurationSec)}
                </span>
                {onOpenTeleprompter && (
                  <button
                    type="button"
                    className="icon-btn is-active"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenTeleprompter();
                    }}
                    title="Launch Teleprompter for this script"
                  >
                    <MonitorPlay size={13} />
                    <span>Prompter</span>
                  </button>
                )}
              </div>
            </div>

            <table className="av-table">
              <thead>
                <tr>
                  <th>Visual / Cue</th>
                  <th>Spoken Audio</th>
                  <th style={{ textAlign: 'right' }}>Time</th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  let lastRenderedSubBeatId = '';
                  return parsedAv.rows.map((row) => {
                    const showSubBeat =
                      Boolean(row.subBeat && row.subBeatId) &&
                      row.subBeatId !== lastRenderedSubBeatId;
                    if (row.subBeatId) lastRenderedSubBeatId = row.subBeatId;

                    const isSilentTimed = row.spoken.length === 0 && row.cueDurationSec > 0;

                    return (
                      <Fragment key={row.id}>
                        {row.beat && (
                          <tr className="av-beat-row" data-line={row.line}>
                            <td colSpan={3}>
                              <div className="av-beat-row-inner">
                                <span>{row.beat}</span>
                                <span className="av-beat-timestamp">
                                  {formatDuration(row.startSec)}
                                </span>
                              </div>
                            </td>
                          </tr>
                        )}
                        {showSubBeat && (
                          <tr className="av-subbeat-row" data-line={row.line}>
                            <td colSpan={3}>{row.subBeat}</td>
                          </tr>
                        )}
                        <tr
                          className={`av-content-row ${isSilentTimed ? 'is-silent-cue' : ''}`}
                          data-line={row.line}
                        >
                          <td className="av-col-visual">
                            {row.cues.length === 0 ? (
                              <span className="av-empty-dash">—</span>
                            ) : (
                              row.cues.map((cue, i) => {
                                const spec = getAvCueSpec(cue.tag);
                                return (
                                  <div
                                    key={`${row.id}-cue-${i}`}
                                    className="av-cue-item"
                                    data-line={cue.line}
                                  >
                                    <span
                                      className="av-cue-chip"
                                      data-cue-tone={spec?.tone || 'gray'}
                                      style={{
                                        ['--cue-color' as string]: spec?.color,
                                        ['--cue-bg' as string]: spec?.bgColor,
                                      }}
                                    >
                                      {cue.tag}
                                    </span>
                                    {cue.durationSec ? (
                                      <span className="av-cue-duration-pill">
                                        {cue.durationSec}s
                                      </span>
                                    ) : null}
                                    <span className="av-cue-detail-text">{cue.detail}</span>
                                  </div>
                                );
                              })
                            )}
                          </td>
                          <td className="av-col-audio">
                            {row.spoken.length === 0 ? (
                              <span className="av-silent-hold">
                                <Sparkles size={11} />
                                {row.cueDurationSec > 0
                                  ? `Timed visual / pause beat (${row.cueDurationSec}s)`
                                  : 'Visual cue only'}
                              </span>
                            ) : (
                              row.spoken.map((line, i) => {
                                const lineNum = row.spokenLines[i]?.line ?? row.line;
                                return (
                                  <p
                                    key={`${row.id}-sp-${i}`}
                                    data-line={lineNum}
                                    style={{ margin: i === 0 ? 0 : '0.6em 0 0' }}
                                    dangerouslySetInnerHTML={{ __html: renderAvInlineHtml(line) }}
                                  />
                                );
                              })
                            )}
                          </td>
                          <td className="av-col-time">
                            <div className="av-time-start">{formatDuration(row.startSec)}</div>
                            <div className="av-time-dur">+{formatDuration(row.durationSec)}</div>
                          </td>
                        </tr>
                      </Fragment>
                    );
                  });
                })()}
              </tbody>
            </table>
          </article>
        )}
      </div>
    </section>
  );
}

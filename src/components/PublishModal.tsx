import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Film,
  GitBranch,
  Globe,
  ListVideo,
  MessageSquare,
  Send,
  Settings,
  Sparkles,
  Video,
  Wifi,
  X,
} from 'lucide-react';
import type {
  ConnectionsState,
  DocKind,
  DocMeta,
  ExportFormat,
  PublicationRecord,
  PublishProviderId,
  WorkspaceDocument,
} from '../types';
import { exportDocument } from '../services/exporter';
import {
  buildGithubFilePath,
  buildGithubMarkdown,
  buildPublishHtml,
  buildTeleprompterText,
  buildYoutubeChapters,
  copyRichHtmlForSubstack,
  extractDocTitle,
  publishDocument,
} from '../services/publishing';
import {
  buildFcpxml,
  buildPremiereMarkersCsv,
  buildResolveEdl,
  formatSocialThread,
  triggerTextDownload,
  type SocialThreadPlatform,
} from '../services/nleExport';
import { isRemoteMode } from '../services/remoteClient';

export interface PublishModalProps {
  doc: WorkspaceDocument;
  docMeta: DocMeta;
  connections: ConnectionsState;
  speakingWpm: number;
  includeNonPrinting?: boolean;
  onPublished: (record: PublicationRecord) => void;
  onCreatePrePublishSnapshot: () => Promise<void>;
  onOpenConnections: () => void;
  onUpdateTags?: (tags: string[]) => void;
  onImportFdx?: (title: string, fountainContent: string) => void;
  onClose: () => void;
}

interface ProviderOption {
  id: PublishProviderId;
  label: string;
  subtitle: string;
  recommended?: boolean;
}

interface NativeExportOption {
  format: ExportFormat;
  badge: string;
  label: string;
  detail: string;
}

function getOrderedProviders(kind: DocKind): ProviderOption[] {
  if (kind === 'fountain') {
    return [
      {
        id: 'google',
        label: 'Google Docs / Drive',
        subtitle: 'Courier screenplay layout',
        recommended: true,
      },
      {
        id: 'github',
        label: 'GitHub',
        subtitle: 'Raw .fountain commit / PR',
        recommended: true,
      },
      {
        id: 'ghost',
        label: 'Ghost',
        subtitle: 'HTML screenplay post',
      },
      {
        id: 'wordpress',
        label: 'WordPress',
        subtitle: 'HTML screenplay post',
      },
    ];
  }
  if (kind === 'av') {
    return [
      {
        id: 'google',
        label: 'Google Docs / Drive',
        subtitle: '2-column AV production table',
        recommended: true,
      },
      {
        id: 'github',
        label: 'GitHub',
        subtitle: 'Raw .av.md commit / PR',
        recommended: true,
      },
      {
        id: 'ghost',
        label: 'Ghost',
        subtitle: 'AV table HTML draft',
      },
      {
        id: 'wordpress',
        label: 'WordPress',
        subtitle: 'AV table HTML draft',
      },
    ];
  }
  return [
    {
      id: 'ghost',
      label: 'Ghost',
      subtitle: 'Semantic HTML draft / post',
      recommended: true,
    },
    {
      id: 'github',
      label: 'GitHub',
      subtitle: 'Markdown + YAML frontmatter',
      recommended: true,
    },
    {
      id: 'google',
      label: 'Google Docs / Drive',
      subtitle: 'Editable Google Doc',
    },
    {
      id: 'wordpress',
      label: 'WordPress',
      subtitle: 'WP REST API draft / post',
    },
  ];
}

function getNativeExportsForKind(kind: DocKind): NativeExportOption[] {
  const commonTail: NativeExportOption[] = [
    { format: 'epub', badge: '.EPUB', label: 'EPUB Ebook', detail: 'Reflowable reader' },
    { format: 'html', badge: '.HTML', label: 'Standalone HTML', detail: 'Self-contained page' },
  ];

  if (kind === 'fountain') {
    return [
      { format: 'pdf', badge: '.PDF', label: 'Screenplay PDF', detail: 'Courier Letter pages' },
      { format: 'fdx', badge: '.FDX', label: 'Final Draft', detail: 'Industry XML exchange' },
      { format: 'fountain', badge: '.FOUNTAIN', label: 'Fountain', detail: 'Plain screenplay text' },
      { format: 'docx', badge: '.DOCX', label: 'Word Doc', detail: 'Formatted manuscript' },
      ...commonTail,
    ];
  }
  if (kind === 'av') {
    return [
      { format: 'pdf', badge: '.PDF', label: 'AV Script PDF', detail: '2-column cue table' },
      { format: 'srt', badge: '.SRT', label: 'Subtitles', detail: 'Timed caption track' },
      { format: 'docx', badge: '.DOCX', label: 'Word Doc', detail: 'Production script' },
      { format: 'markdown', badge: '.MD', label: 'Markdown', detail: 'Raw .av.md source' },
      ...commonTail,
    ];
  }
  return [
    { format: 'pdf', badge: '.PDF', label: 'Typeset PDF', detail: 'Print-ready manuscript' },
    { format: 'docx', badge: '.DOCX', label: 'Word Doc', detail: 'Editable .docx' },
    { format: 'markdown', badge: '.MD', label: 'Markdown', detail: 'Plain .md source' },
    ...commonTail,
  ];
}

function renderProviderIcon(id: PublishProviderId, size = 15) {
  switch (id) {
    case 'google':
      return <FileText size={size} />;
    case 'github':
      return <GitBranch size={size} />;
    case 'ghost':
      return <BookOpen size={size} />;
    case 'wordpress':
      return <Globe size={size} />;
  }
}

function formatDocKindLabel(kind: DocKind): string {
  if (kind === 'fountain') return 'Fountain';
  if (kind === 'av') return 'AV Script';
  return 'Markdown';
}

function formatShortTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function tagsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, idx) => v === b[idx]);
}

export function PublishModal({
  doc,
  docMeta,
  connections,
  speakingWpm,
  includeNonPrinting = false,
  onPublished,
  onCreatePrePublishSnapshot,
  onOpenConnections,
  onUpdateTags,
  onClose,
}: PublishModalProps) {
  const remoteMode = isRemoteMode();
  const providerOptions = useMemo(() => getOrderedProviders(doc.kind), [doc.kind]);
  const nativeExports = useMemo(() => getNativeExportsForKind(doc.kind), [doc.kind]);

  const [modalTab, setModalTab] = useState<'export' | 'publish'>(() =>
    providerOptions.some((p) => connections[p.id]?.connected) ? 'publish' : 'export'
  );
  const [selectedProvider, setSelectedProvider] = useState<PublishProviderId>(() => {
    const firstConnected = providerOptions.find((p) => connections[p.id]?.connected);
    return firstConnected ? firstConnected.id : providerOptions[0].id;
  });

  const [title, setTitle] = useState(() => extractDocTitle(doc));
  const [status, setStatus] = useState<'draft' | 'published'>('draft');
  const [openPr, setOpenPr] = useState(true);
  const [tagsInput, setTagsInput] = useState(() => (docMeta.tags || []).join(', '));
  const [createSnapshot, setCreateSnapshot] = useState(true);
  const [updateExisting, setUpdateExisting] = useState(true);

  const [showPreview, setShowPreview] = useState(false);
  const [previewMode, setPreviewMode] = useState<'rendered' | 'source'>('rendered');

  const [publishing, setPublishing] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<ExportFormat | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<PublicationRecord | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const [exportNotice, setExportNotice] = useState<{ kind: string; message: string } | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const parsedTags = useMemo(
    () =>
      tagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    [tagsInput]
  );

  const persistTagsIfChanged = (tags: string[]) => {
    if (!onUpdateTags) return;
    const prevTags = docMeta.tags || [];
    if (!tagsEqual(prevTags, tags)) {
      onUpdateTags(tags);
    }
  };

  const activeAccount = connections[selectedProvider];
  const canPublishActive = activeAccount.connected || remoteMode;
  const existingRecord = docMeta.publications?.[selectedProvider];
  const isUpdatingExisting = Boolean(existingRecord && updateExisting);

  const previewHtml = useMemo(
    () =>
      buildPublishHtml(doc, speakingWpm, {
        includeNonPrinting,
      }),
    [doc, speakingWpm, includeNonPrinting]
  );

  const previewGithubContent = useMemo(
    () => buildGithubMarkdown(doc, parsedTags, status === 'draft', title),
    [doc, parsedTags, status, title]
  );

  const computedGithubPath = useMemo(
    () => buildGithubFilePath(connections.github, doc, title),
    [connections.github, doc, title]
  );

  const handleSelectProvider = (id: PublishProviderId) => {
    setSelectedProvider(id);
    setError(null);
    setLastResult(null);
    setUpdateExisting(true);
  };

  const handleSmartExport = async (kind: 'rich' | 'teleprompter' | 'chapters') => {
    setError(null);
    try {
      if (kind === 'rich') {
        const res = await copyRichHtmlForSubstack(doc, speakingWpm, title);
        setExportNotice({
          kind: 'rich',
          message:
            res.format === 'html'
              ? 'Copied rich formatted HTML — paste directly into Substack, Medium, or Google Docs.'
              : 'Clipboard restricted rich HTML — copied clean plain text (frontmatter stripped).',
        });
      } else if (kind === 'teleprompter') {
        const text = buildTeleprompterText(doc.content);
        await navigator.clipboard.writeText(text);
        const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
        setExportNotice({
          kind: 'teleprompter',
          message: `Copied clean teleprompter script (${wordCount} spoken words, visual cues stripped).`,
        });
      } else {
        const chapters = buildYoutubeChapters(doc.content, speakingWpm);
        await navigator.clipboard.writeText(chapters);
        const count = chapters.split('\n').filter(Boolean).length;
        setExportNotice({
          kind: 'chapters',
          message: `Copied ${count} YouTube chapter timestamp${count === 1 ? '' : 's'} (${speakingWpm} WPM).`,
        });
      }
      window.setTimeout(() => {
        setExportNotice((curr) => (curr?.kind === kind ? null : curr));
      }, 4000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to copy to clipboard.');
    }
  };

  const handleNativeExport = async (format: ExportFormat) => {
    setError(null);
    setExportingFormat(format);
    try {
      const result = await exportDocument({
        doc,
        format,
        speakingWpm,
        includeNonPrinting,
      });
      if (result.canceled) return;
      if (result.ok) {
        setExportNotice({
          kind: `file:${format}`,
          message: result.message,
        });
      } else {
        setError(result.message || `Export to .${format} failed.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to export .${format}.`);
    } finally {
      setExportingFormat(null);
    }
  };

  const handleNleExport = (kind: 'edl' | 'fcpxml' | 'premiere-csv') => {
    setError(null);
    const stem =
      (title || doc.name.replace(/\.(av\.md|fountain|md|txt)$/i, ''))
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'cadence-timeline';
    try {
      if (kind === 'edl') {
        triggerTextDownload(`${stem}.edl`, buildResolveEdl(doc.content, title, speakingWpm));
        setExportNotice({
          kind: 'nle:edl',
          message: `Downloaded ${stem}.edl for DaVinci Resolve Timeline Markers.`,
        });
      } else if (kind === 'fcpxml') {
        triggerTextDownload(
          `${stem}.fcpxml`,
          buildFcpxml(doc.content, title, speakingWpm),
          'application/xml;charset=utf-8'
        );
        setExportNotice({
          kind: 'nle:fcpxml',
          message: `Downloaded ${stem}.fcpxml for Final Cut Pro / DaVinci Resolve.`,
        });
      } else {
        triggerTextDownload(
          `${stem}-markers.csv`,
          buildPremiereMarkersCsv(doc.content, speakingWpm),
          'text/csv;charset=utf-8'
        );
        setExportNotice({
          kind: 'nle:premiere-csv',
          message: `Downloaded ${stem}-markers.csv for Premiere Pro.`,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate timeline markers.');
    }
  };

  const handleSocialCopy = async (platform: SocialThreadPlatform) => {
    setError(null);
    try {
      const formatted = formatSocialThread(doc.content, platform);
      await navigator.clipboard.writeText(formatted);
      const label =
        platform === 'x' ? 'X thread' : platform === 'bluesky' ? 'Bluesky thread' : 'LinkedIn post';
      setExportNotice({
        kind: `social:${platform}`,
        message: `Copied formatted ${label} to clipboard.`,
      });
      window.setTimeout(() => {
        setExportNotice((curr) => (curr?.kind === `social:${platform}` ? null : curr));
      }, 3600);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to copy formatted thread.');
    }
  };

  const handlePublish = async () => {
    setError(null);
    setLastResult(null);
    setPublishing(true);

    // Persist edited tags to doc metadata right away
    persistTagsIfChanged(parsedTags);

    try {
      if (createSnapshot) {
        await onCreatePrePublishSnapshot();
      }

      const record = await publishDocument({
        provider: selectedProvider,
        account: activeAccount,
        doc,
        title: title.trim() || extractDocTitle(doc),
        tags: parsedTags,
        status,
        openPr: selectedProvider === 'github' ? openPr : undefined,
        speakingWpm,
        existingRemoteId: isUpdatingExisting ? existingRecord?.remoteId : undefined,
      });

      setLastResult(record);
      onPublished(record);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPublishing(false);
    }
  };

  const handleCopyRemoteUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const primaryActionLabel = useMemo(() => {
    if (publishing) return 'Publishing…';
    if (selectedProvider === 'github') {
      if (openPr) return 'Open Pull Request';
      return isUpdatingExisting ? 'Update File on GitHub' : 'Commit to GitHub';
    }
    if (selectedProvider === 'google') {
      return isUpdatingExisting ? 'Update Google Doc' : 'Push to Google Docs';
    }
    if (isUpdatingExisting) {
      return status === 'published' ? 'Update Published Post' : 'Update Existing Draft';
    }
    return status === 'published' ? 'Publish Live' : 'Push Draft';
  }, [publishing, selectedProvider, openPr, isUpdatingExisting, status]);

  const activeProviderMeta =
    providerOptions.find((p) => p.id === selectedProvider) || providerOptions[0];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ maxWidth: modalTab === 'export' ? 720 : 860 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Publish and Export Document"
      >
        {/* Header */}
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <h2 className="modal-title">Publish &amp; Export</h2>
            <span className="format-badge">{formatDocKindLabel(doc.kind)}</span>
            <span
              style={{
                fontSize: 12,
                color: 'var(--ink-muted)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {doc.path}
            </span>
          </div>
          <button
            type="button"
            className="icon-btn icon-only"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Clean 2-Tab Switch */}
        <div
          className="inspector-tabs"
          style={{ padding: '4px 20px 0', background: 'var(--bg-surface)' }}
        >
          <button
            id="tab-publish-export"
            type="button"
            className={`inspector-tab ${modalTab === 'export' ? 'is-active' : ''}`}
            onClick={() => setModalTab('export')}
          >
            <Download size={13} />
            <span>Export &amp; Copy</span>
          </button>
          <button
            id="tab-publish-online"
            type="button"
            className={`inspector-tab ${modalTab === 'publish' ? 'is-active' : ''}`}
            onClick={() => setModalTab('publish')}
          >
            <Send size={13} />
            <span>Publish Online</span>
          </button>
        </div>

        {/* TAB 1: EXPORT & COPY */}
        {modalTab === 'export' && (
          <div
            style={{
              padding: '18px 20px',
              overflowY: 'auto',
              maxHeight: 'calc(84vh - 160px)',
              display: 'flex',
              flexDirection: 'column',
              gap: 18,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span className="panel-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Download size={12} />
                  <span>Files</span>
                </span>
                <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                  Offline-ready · zero external services
                </span>
              </div>

              <div className="export-grid">
                {nativeExports.map((item) => {
                  const isBusy = exportingFormat === item.format;
                  const isDone = exportNotice?.kind === `file:${item.format}`;
                  return (
                    <button
                      key={item.format}
                      id={`btn-native-export-${item.format}`}
                      type="button"
                      className="export-format-btn"
                      disabled={exportingFormat !== null}
                      onClick={() => void handleNativeExport(item.format)}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          width: '100%',
                          gap: 6,
                        }}
                      >
                        <span className="format-badge" style={{ fontSize: 10 }}>
                          {item.badge}
                        </span>
                        {isDone && (
                          <Check size={12} style={{ color: 'var(--diff-add-ink)' }} />
                        )}
                      </div>
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-primary)' }}>
                        {isBusy ? 'Exporting…' : item.label}
                      </span>
                      <span style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                        {item.detail}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {doc.kind === 'av' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span className="panel-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Film size={12} />
                    <span>NLE Timeline Markers</span>
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                    24fps timecode @ {speakingWpm} WPM
                  </span>
                </div>
                <div className="export-grid">
                  <button
                    id="btn-export-resolve-edl"
                    type="button"
                    className="export-format-btn"
                    onClick={() => handleNleExport('edl')}
                  >
                    <span className="format-badge" style={{ fontSize: 10 }}>.EDL</span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-primary)' }}>
                      DaVinci Resolve
                    </span>
                    <span style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                      Color-coded CMX 3600 markers
                    </span>
                  </button>
                  <button
                    id="btn-export-fcpxml"
                    type="button"
                    className="export-format-btn"
                    onClick={() => handleNleExport('fcpxml')}
                  >
                    <span className="format-badge" style={{ fontSize: 10 }}>.FCPXML</span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-primary)' }}>
                      Final Cut Pro
                    </span>
                    <span style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                      FCPXML 1.10 timeline guide
                    </span>
                  </button>
                  <button
                    id="btn-export-premiere-csv"
                    type="button"
                    className="export-format-btn"
                    onClick={() => handleNleExport('premiere-csv')}
                  >
                    <span className="format-badge" style={{ fontSize: 10 }}>.CSV</span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-primary)' }}>
                      Premiere Pro
                    </span>
                    <span style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                      Timed marker spreadsheet
                    </span>
                  </button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span className="panel-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Copy size={12} />
                <span>Smart Copy</span>
              </span>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(195px, 1fr))', gap: 8 }}>
                <button
                  id="btn-export-rich-copy"
                  type="button"
                  className="secondary-btn"
                  style={{ justifyContent: 'flex-start', height: 'auto', padding: '8px 10px', fontSize: 12 }}
                  onClick={() => void handleSmartExport('rich')}
                >
                  {exportNotice?.kind === 'rich' ? (
                    <Check size={14} style={{ color: 'var(--diff-add-ink)', flexShrink: 0 }} />
                  ) : (
                    <Sparkles size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  )}
                  <div style={{ textAlign: 'left', lineHeight: 1.3 }}>
                    <div style={{ fontWeight: 500 }}>Substack / Medium</div>
                    <div style={{ fontSize: 10.5, color: 'var(--ink-muted)', fontWeight: 400 }}>
                      Rich HTML clipboard
                    </div>
                  </div>
                </button>

                {doc.kind === 'av' && (
                  <>
                    <button
                      id="btn-export-teleprompter"
                      type="button"
                      className="secondary-btn"
                      style={{ justifyContent: 'flex-start', height: 'auto', padding: '8px 10px', fontSize: 12 }}
                      onClick={() => void handleSmartExport('teleprompter')}
                    >
                      {exportNotice?.kind === 'teleprompter' ? (
                        <Check size={14} style={{ color: 'var(--diff-add-ink)', flexShrink: 0 }} />
                      ) : (
                        <Video size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                      )}
                      <div style={{ textAlign: 'left', lineHeight: 1.3 }}>
                        <div style={{ fontWeight: 500 }}>Teleprompter Text</div>
                        <div style={{ fontSize: 10.5, color: 'var(--ink-muted)', fontWeight: 400 }}>
                          Spoken lines, cues stripped
                        </div>
                      </div>
                    </button>

                    <button
                      id="btn-export-youtube-chapters"
                      type="button"
                      className="secondary-btn"
                      style={{ justifyContent: 'flex-start', height: 'auto', padding: '8px 10px', fontSize: 12 }}
                      onClick={() => void handleSmartExport('chapters')}
                    >
                      {exportNotice?.kind === 'chapters' ? (
                        <Check size={14} style={{ color: 'var(--diff-add-ink)', flexShrink: 0 }} />
                      ) : (
                        <ListVideo size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                      )}
                      <div style={{ textAlign: 'left', lineHeight: 1.3 }}>
                        <div style={{ fontWeight: 500 }}>YouTube Chapters</div>
                        <div style={{ fontSize: 10.5, color: 'var(--ink-muted)', fontWeight: 400 }}>
                          Timestamps @ {speakingWpm} WPM
                        </div>
                      </div>
                    </button>
                  </>
                )}

                <button
                  id="btn-copy-social-x"
                  type="button"
                  className="secondary-btn"
                  style={{ justifyContent: 'flex-start', height: 'auto', padding: '8px 10px', fontSize: 12 }}
                  onClick={() => void handleSocialCopy('x')}
                >
                  {exportNotice?.kind === 'social:x' ? (
                    <Check size={14} style={{ color: 'var(--diff-add-ink)', flexShrink: 0 }} />
                  ) : (
                    <MessageSquare size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  )}
                  <div style={{ textAlign: 'left', lineHeight: 1.3 }}>
                    <div style={{ fontWeight: 500 }}>X Thread</div>
                    <div style={{ fontSize: 10.5, color: 'var(--ink-muted)', fontWeight: 400 }}>
                      Numbered 280-char posts
                    </div>
                  </div>
                </button>

                <button
                  id="btn-copy-social-bluesky"
                  type="button"
                  className="secondary-btn"
                  style={{ justifyContent: 'flex-start', height: 'auto', padding: '8px 10px', fontSize: 12 }}
                  onClick={() => void handleSocialCopy('bluesky')}
                >
                  {exportNotice?.kind === 'social:bluesky' ? (
                    <Check size={14} style={{ color: 'var(--diff-add-ink)', flexShrink: 0 }} />
                  ) : (
                    <MessageSquare size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  )}
                  <div style={{ textAlign: 'left', lineHeight: 1.3 }}>
                    <div style={{ fontWeight: 500 }}>Bluesky Thread</div>
                    <div style={{ fontSize: 10.5, color: 'var(--ink-muted)', fontWeight: 400 }}>
                      Numbered 300-char posts
                    </div>
                  </div>
                </button>

                <button
                  id="btn-copy-social-linkedin"
                  type="button"
                  className="secondary-btn"
                  style={{ justifyContent: 'flex-start', height: 'auto', padding: '8px 10px', fontSize: 12 }}
                  onClick={() => void handleSocialCopy('linkedin')}
                >
                  {exportNotice?.kind === 'social:linkedin' ? (
                    <Check size={14} style={{ color: 'var(--diff-add-ink)', flexShrink: 0 }} />
                  ) : (
                    <MessageSquare size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  )}
                  <div style={{ textAlign: 'left', lineHeight: 1.3 }}>
                    <div style={{ fontWeight: 500 }}>LinkedIn Post</div>
                    <div style={{ fontSize: 10.5, color: 'var(--ink-muted)', fontWeight: 400 }}>
                      Clean plain-text spacing
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {exportNotice && (
              <div
                className="ai-notice"
                style={{ display: 'flex', alignItems: 'center', gap: 8 }}
              >
                <CheckCircle2 size={15} style={{ color: 'var(--diff-add-ink)', flexShrink: 0 }} />
                <span>{exportNotice.message}</span>
              </div>
            )}

            {error && (
              <div className="ai-error" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertCircle size={15} style={{ flexShrink: 0 }} />
                <span>{error}</span>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: PUBLISH ONLINE */}
        {modalTab === 'publish' && (
        <div
          className="modal-split-grid"
          style={{
            minHeight: 460,
            maxHeight: 'calc(86vh - 160px)',
            overflow: 'hidden',
          }}
        >
          {/* Left Column: Cloud Destinations */}
          <aside
            style={{
              borderRight: '1px solid var(--border-hairline)',
              background: 'var(--bg-surface)',
              padding: '14px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              overflowY: 'auto',
            }}
          >
            <div
              className="panel-label"
              style={{ padding: '0 6px 4px', display: 'flex', justifyContent: 'space-between' }}
            >
              <span>Destinations</span>
              <button
                type="button"
                className="text-link-btn"
                style={{ fontSize: 11, textTransform: 'none', letterSpacing: 0 }}
                onClick={onOpenConnections}
              >
                Manage
              </button>
            </div>

            {providerOptions.map((opt) => {
              const isSelected = selectedProvider === opt.id;
              const conn = connections[opt.id];
              const pub = docMeta.publications?.[opt.id];
              const isReady = conn?.connected || remoteMode;
              return (
                <button
                  key={opt.id}
                  id={`btn-publish-dest-${opt.id}`}
                  type="button"
                  onClick={() => handleSelectProvider(opt.id)}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '9px 10px',
                    borderRadius: 'var(--radius-sm)',
                    border: `1px solid ${
                      isSelected ? 'var(--accent)' : 'var(--border-hairline)'
                    }`,
                    background: isSelected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                    transition: 'border-color 140ms ease, background 140ms ease',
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
                        gap: 7,
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: isSelected ? 'var(--accent)' : 'var(--ink-primary)',
                      }}
                    >
                      {renderProviderIcon(opt.id, 14)}
                      <span>{opt.label}</span>
                    </span>
                    <span
                      title={
                        conn?.connected
                          ? 'Connected'
                          : remoteMode
                            ? 'Proxied via paired desktop'
                            : 'Not connected'
                      }
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 99,
                        background: isReady ? 'var(--diff-add-ink)' : 'var(--ink-faint)',
                        flexShrink: 0,
                      }}
                    />
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                      {opt.subtitle}
                    </span>
                    {pub && (
                      <span className="diff-badge" style={{ fontSize: 9.5, padding: '1px 5px' }}>
                        {pub.status === 'published' ? 'Live' : 'Draft'}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </aside>

          {/* Right Column: Cloud Destination Configuration & Preview */}
          <div
            style={{
              padding: '18px 20px',
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              minWidth: 0,
            }}
          >
            {/* Destination Summary Header */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                paddingBottom: 10,
                borderBottom: '1px solid var(--border-hairline)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <div
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-hairline)',
                    color: 'var(--accent)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {renderProviderIcon(selectedProvider, 15)}
                </div>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--ink-primary)' }}>
                    {activeProviderMeta.label}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                    {activeAccount.connected
                      ? `Connected${activeAccount.accountLabel ? ` · ${activeAccount.accountLabel}` : ''}`
                      : remoteMode
                        ? 'Publishing through paired desktop Keychain'
                        : 'Not connected yet'}
                  </div>
                </div>
              </div>

              {activeAccount.connected ? (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '3px 9px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 500,
                    background: 'var(--diff-add-bg)',
                    color: 'var(--diff-add-ink)',
                  }}
                >
                  <CheckCircle2 size={12} />
                  <span>Ready</span>
                </span>
              ) : remoteMode ? (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '3px 9px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 500,
                    background: 'var(--diff-add-bg)',
                    color: 'var(--diff-add-ink)',
                  }}
                >
                  <Wifi size={12} />
                  <span>Desktop Bridge</span>
                </span>
              ) : (
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ height: 28, fontSize: 12 }}
                  onClick={onOpenConnections}
                >
                  <Settings size={13} />
                  <span>Configure Connection</span>
                </button>
              )}
            </div>

            {!canPublishActive && (
              <div
                className="ai-notice"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ fontSize: 12 }}>
                  Connect <strong>{activeProviderMeta.label}</strong> in Settings → Connections to
                  push directly from Cadence.
                </span>
                <button
                  type="button"
                  className="primary-btn"
                  style={{ height: 28, padding: '0 10px', fontSize: 11.5, flexShrink: 0 }}
                  onClick={onOpenConnections}
                >
                  Open Connections
                </button>
              </div>
            )}

            {/* Existing Publication Banner */}
            {existingRecord && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-hairline)',
                  background: 'var(--bg-surface)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                    fontSize: 12,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span className="diff-badge">
                      {existingRecord.status === 'published' ? 'Published' : 'Existing Draft'}
                    </span>
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      Last pushed {formatShortTimestamp(existingRecord.publishedAt)}
                    </span>
                  </span>
                  <a
                    href={existingRecord.remoteUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-link-btn"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      textDecoration: 'none',
                    }}
                  >
                    <span>Open Remote</span>
                    <ExternalLink size={11} />
                  </a>
                </div>
                {selectedProvider !== 'github' && (
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11.5,
                      color: 'var(--ink-secondary)',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={updateExisting}
                      onChange={(e) => setUpdateExisting(e.target.checked)}
                    />
                    <span>Update existing remote document instead of creating a duplicate</span>
                  </label>
                )}
              </div>
            )}

            {/* Title Input */}
            <div className="field-group">
              <label className="field-label" htmlFor="publish-title-input">
                Document Title
              </label>
              <input
                id="publish-title-input"
                type="text"
                className="studio-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Untitled Draft"
              />
            </div>

            {/* Provider-Specific Controls */}
            {(selectedProvider === 'ghost' || selectedProvider === 'wordpress') && (
              <div className="modal-form-grid-2">
                <div className="field-group">
                  <label className="field-label">Publish Status</label>
                  <div className="modal-form-grid-2" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className={`provider-pill ${status === 'draft' ? 'is-active' : ''}`}
                      style={{ padding: '7px 8px', fontSize: 12 }}
                      onClick={() => setStatus('draft')}
                    >
                      Draft
                    </button>
                    <button
                      type="button"
                      className={`provider-pill ${status === 'published' ? 'is-active' : ''}`}
                      style={{ padding: '7px 8px', fontSize: 12 }}
                      onClick={() => setStatus('published')}
                    >
                      Publish Live
                    </button>
                  </div>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="publish-tags-input">
                    Tags{' '}
                    <span style={{ color: 'var(--ink-muted)', fontWeight: 400 }}>
                      (comma-separated)
                    </span>
                  </label>
                  <input
                    id="publish-tags-input"
                    type="text"
                    className="studio-input"
                    placeholder="essays, software, craft"
                    value={tagsInput}
                    onChange={(e) => setTagsInput(e.target.value)}
                    onBlur={() => persistTagsIfChanged(parsedTags)}
                  />
                </div>
              </div>
            )}

            {selectedProvider === 'github' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div
                  style={{
                    padding: '9px 11px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-hairline)',
                    background: 'var(--bg-surface)',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11.5,
                    color: 'var(--ink-secondary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  <div>
                    <strong>Repo:</strong>{' '}
                    {connections.github.repo ||
                      (remoteMode
                        ? '(uses desktop default repo)'
                        : '(not set — configure in Connections)')}
                  </div>
                  <div>
                    <strong>Target:</strong> {connections.github.branch || 'main'} →{' '}
                    {computedGithubPath}
                  </div>
                </div>

                <div className="modal-form-grid-2">
                  <div className="field-group">
                    <label className="field-label">Frontmatter Status</label>
                    <div className="modal-form-grid-2" style={{ gap: 6 }}>
                      <button
                        type="button"
                        className={`provider-pill ${status === 'draft' ? 'is-active' : ''}`}
                        style={{ padding: '7px 8px', fontSize: 12 }}
                        onClick={() => setStatus('draft')}
                      >
                        Draft
                      </button>
                      <button
                        type="button"
                        className={`provider-pill ${status === 'published' ? 'is-active' : ''}`}
                        style={{ padding: '7px 8px', fontSize: 12 }}
                        onClick={() => setStatus('published')}
                      >
                        Publish Live
                      </button>
                    </div>
                  </div>

                  <div className="field-group">
                    <label className="field-label" htmlFor="publish-gh-tags-input">
                      Frontmatter Tags
                    </label>
                    <input
                      id="publish-gh-tags-input"
                      type="text"
                      className="studio-input"
                      placeholder="essays, craft"
                      value={tagsInput}
                      onChange={(e) => setTagsInput(e.target.value)}
                      onBlur={() => persistTagsIfChanged(parsedTags)}
                      disabled={doc.kind !== 'markdown'}
                    />
                  </div>
                </div>

                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 7,
                    fontSize: 12.5,
                    cursor: 'pointer',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={openPr}
                    onChange={(e) => setOpenPr(e.target.checked)}
                  />
                  <span>Open a Pull Request on a new branch instead of committing directly</span>
                </label>
              </div>
            )}

            {selectedProvider === 'google' && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-hairline)',
                  background: 'var(--bg-surface)',
                  fontSize: 12,
                  color: 'var(--ink-secondary)',
                  lineHeight: 1.5,
                }}
              >
                <div>
                  <strong>Drive Folder:</strong> {connections.google.driveFolder || 'Cadence Drafts'}
                </div>
                <div>
                  <strong>Output Format:</strong>{' '}
                  {doc.kind === 'fountain'
                    ? 'Industry-standard inline-styled Courier screenplay Google Doc'
                    : doc.kind === 'av'
                      ? `2-column AV script table (Visual / Cue | Spoken Audio | Time @ ${speakingWpm} WPM)`
                      : 'Clean semantic HTML converted natively to an editable Google Doc'}
                </div>
              </div>
            )}

            {/* Collapsible Output Payload Preview */}
            <div
              style={{
                border: '1px solid var(--border-hairline)',
                borderRadius: 'var(--radius-sm)',
                overflow: 'hidden',
              }}
            >
              <button
                type="button"
                onClick={() => setShowPreview((v) => !v)}
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  background: 'var(--bg-surface)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  fontWeight: 500,
                  color: 'var(--ink-secondary)',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {showPreview ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span>Output Payload Preview</span>
                </span>
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 10.5,
                    color: 'var(--ink-muted)',
                  }}
                >
                  {selectedProvider === 'github'
                    ? doc.kind === 'markdown'
                      ? 'Markdown + YAML'
                      : `Raw ${formatDocKindLabel(doc.kind)}`
                    : 'Semantic HTML'}
                </span>
              </button>

              {showPreview && (
                <div
                  style={{
                    borderTop: '1px solid var(--border-hairline)',
                    background: 'var(--bg-canvas)',
                  }}
                >
                  {selectedProvider !== 'github' && (
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'flex-end',
                        gap: 6,
                        padding: '6px 10px',
                        borderBottom: '1px solid var(--border-hairline)',
                        background: 'var(--bg-surface)',
                      }}
                    >
                      <button
                        type="button"
                        className={`filter-tab ${previewMode === 'rendered' ? 'is-active' : ''}`}
                        style={{ flex: 'none', padding: '0 8px' }}
                        onClick={() => setPreviewMode('rendered')}
                      >
                        Rendered
                      </button>
                      <button
                        type="button"
                        className={`filter-tab ${previewMode === 'source' ? 'is-active' : ''}`}
                        style={{ flex: 'none', padding: '0 8px' }}
                        onClick={() => setPreviewMode('source')}
                      >
                        HTML Source
                      </button>
                    </div>
                  )}

                  {selectedProvider === 'github' || previewMode === 'source' ? (
                    <pre
                      style={{
                        margin: 0,
                        padding: 12,
                        maxHeight: 200,
                        overflow: 'auto',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11.5,
                        lineHeight: 1.55,
                        color: 'var(--ink-secondary)',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                      }}
                    >
                      {selectedProvider === 'github' ? previewGithubContent : previewHtml}
                    </pre>
                  ) : (
                    <div
                      style={{
                        padding: 14,
                        maxHeight: 220,
                        overflow: 'auto',
                        background: '#ffffff',
                        color: '#1b1a17',
                        fontSize: 13,
                        lineHeight: 1.6,
                      }}
                      dangerouslySetInnerHTML={{ __html: previewHtml }}
                    />
                  )}
                </div>
              )}
            </div>

            {/* Pre-Publish Local Snapshot Option */}
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                fontSize: 12.5,
                cursor: 'pointer',
                color: 'var(--ink-primary)',
              }}
            >
              <input
                type="checkbox"
                checked={createSnapshot}
                onChange={(e) => setCreateSnapshot(e.target.checked)}
              />
              <span>Create local snapshot before publishing</span>
            </label>

            {/* Error Notice */}
            {error && (
              <div
                className="ai-error"
                style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}
              >
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>{error}</span>
              </div>
            )}

            {/* Success Result Banner */}
            {lastResult && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--diff-add-bg)',
                  color: 'var(--diff-add-ink)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    fontSize: 12.5,
                    fontWeight: 600,
                  }}
                >
                  <CheckCircle2 size={15} />
                  <span>
                    {lastResult.status === 'published'
                      ? 'Published successfully!'
                      : 'Draft pushed successfully!'}
                  </span>
                </div>
                <div
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 11.5,
                    wordBreak: 'break-all',
                    opacity: 0.92,
                  }}
                >
                  {lastResult.remoteUrl}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <a
                    href={lastResult.remoteUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="primary-btn"
                    style={{
                      height: 28,
                      padding: '0 10px',
                      fontSize: 12,
                      textDecoration: 'none',
                    }}
                  >
                    <ExternalLink size={12} />
                    <span>Open Remote Draft</span>
                  </a>
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                    onClick={() => void handleCopyRemoteUrl(lastResult.remoteUrl)}
                  >
                    {copiedUrl ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedUrl ? 'Copied URL' : 'Copy URL'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
        )}

        {/* Footer */}
        <div
          className="modal-footer"
          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
        >
          <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
            {modalTab === 'export'
              ? 'Files export locally with zero external dependencies.'
              : activeAccount.connected
                ? `Destination: ${activeProviderMeta.label}${
                    activeAccount.accountLabel ? ` (${activeAccount.accountLabel})` : ''
                  }`
                : remoteMode
                  ? `Destination: ${activeProviderMeta.label} (via paired desktop)`
                  : 'Connect a provider in Settings → Sync & Publish to publish online.'}
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="secondary-btn" onClick={onClose}>
              Close
            </button>
            {modalTab === 'publish' && (
              <button
                id="btn-confirm-publish"
                type="button"
                className="primary-btn"
                disabled={publishing || !canPublishActive}
                onClick={() => void handlePublish()}
              >
                <Send size={13} />
                <span>{primaryActionLabel}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

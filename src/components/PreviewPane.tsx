import { Fragment, useMemo } from 'react';
import { Copy, Printer, Send } from 'lucide-react';
import type { DocKind } from '../types';
import { renderMarkdownHtml } from '../services/markdown';
import { parseFountain, renderFountainHtml } from '../services/fountain';
import { formatDuration, parseAvScript } from '../services/avScript';

interface PreviewPaneProps {
  docKind: DocKind;
  content: string;
  speakingWpm: number;
  onOpenPublish?: () => void;
}

export function PreviewPane({ docKind, content, speakingWpm, onOpenPublish }: PreviewPaneProps) {
  const renderedMd = useMemo(
    () => (docKind === 'markdown' ? renderMarkdownHtml(content) : ''),
    [docKind, content]
  );

  const parsedFountain = useMemo(
    () => (docKind === 'fountain' ? parseFountain(content) : null),
    [docKind, content]
  );

  const renderedFountain = useMemo(
    () => (parsedFountain ? renderFountainHtml(parsedFountain) : ''),
    [parsedFountain]
  );

  const parsedAv = useMemo(
    () => (docKind === 'av' ? parseAvScript(content, speakingWpm) : null),
    [docKind, content, speakingWpm]
  );

  const handleCopyPlain = () => {
    navigator.clipboard?.writeText(content).catch(() => {});
  };

  return (
    <section className="preview-pane" aria-label="Formatted Preview">
      <div className="preview-toolbar">
        <span>
          {docKind === 'markdown' && 'Editorial Typeset Preview'}
          {docKind === 'fountain' &&
            `Courier Screenplay · ~${parsedFountain?.estimatedPages || 0} pages (${
              parsedFountain?.scenes.filter((s) => s.kind === 'scene').length || 0
            } scenes)`}
          {docKind === 'av' &&
            `Two-Column AV Script · ${parsedAv?.totalSpokenWords || 0} spoken words · ~${formatDuration(
              parsedAv?.totalDurationSec || 0
            )} @ ${speakingWpm} WPM`}
        </span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button className="icon-btn" onClick={handleCopyPlain} title="Copy plain text">
            <Copy size={13} />
            <span>Copy</span>
          </button>
          <button className="icon-btn" onClick={() => window.print()} title="Print or Save as PDF">
            <Printer size={13} />
            <span>PDF / Print</span>
          </button>
          {onOpenPublish && (
            <button className="icon-btn is-active" onClick={onOpenPublish} title="Publish Draft (⌘⇧P)">
              <Send size={13} />
              <span>Publish…</span>
            </button>
          )}
        </div>
      </div>

      <div className="preview-scroll">
        {docKind === 'markdown' && (
          <article className="md-preview" dangerouslySetInnerHTML={{ __html: renderedMd }} />
        )}

        {docKind === 'fountain' && (
          <article
            className="fountain-preview"
            dangerouslySetInnerHTML={{ __html: renderedFountain }}
          />
        )}

        {docKind === 'av' && parsedAv && (
          <article className="av-preview">
            <div className="av-preview-header">
              <h2 className="av-preview-title">{parsedAv.title}</h2>
              <span className="av-preview-timing">
                EST. RUNTIME {formatDuration(parsedAv.totalDurationSec)}
              </span>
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
                {parsedAv.rows.map((row) => (
                  <Fragment key={row.id}>
                    {row.beat && (
                      <tr className="av-beat-row">
                        <td colSpan={3}>{row.beat}</td>
                      </tr>
                    )}
                    <tr className="av-content-row">
                      <td className="av-col-visual">
                        {row.cues.length === 0 ? (
                          <span style={{ color: 'var(--ink-faint)' }}>—</span>
                        ) : (
                          row.cues.map((cue, i) => (
                            <div key={i} className="av-cue-item">
                              <span className="av-cue-chip">{cue.tag}</span>
                              <span>{cue.detail}</span>
                            </div>
                          ))
                        )}
                      </td>
                      <td className="av-col-audio">
                        {row.spoken.map((line, i) => {
                          const formatted = line
                            .replace(/&/g, '&amp;')
                            .replace(/</g, '&lt;')
                            .replace(/>/g, '&gt;')
                            .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
                            .replace(/\*([^*]+)\*/g, '<em>$1</em>');
                          return (
                            <p
                              key={i}
                              style={{ margin: i === 0 ? 0 : '0.6em 0 0' }}
                              dangerouslySetInnerHTML={{ __html: formatted }}
                            />
                          );
                        })}
                      </td>
                      <td className="av-col-time">{formatDuration(row.durationSec)}</td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </article>
        )}
      </div>
    </section>
  );
}

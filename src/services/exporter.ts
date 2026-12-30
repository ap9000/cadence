import type { ExportFormat, WorkspaceDocument } from '../types';
import { buildAvSrt, parseAvScript } from './avScript';
import { fdxToFountain, fountainToFdx } from './fdx';
import { parseFountain } from './fountain';
import { buildPublishHtml, extractDocTitle, slugifyTitle } from './publishing';
import { isTauriRuntime } from './storage';

export interface ExportDocumentOptions {
  doc: WorkspaceDocument;
  format: ExportFormat;
  html?: string;
  speakingWpm?: number;
  author?: string;
  watermark?: string;
  includeNonPrinting?: boolean;
  outputPath?: string;
}

export interface ExportDocumentResult {
  ok: boolean;
  canceled?: boolean;
  format: ExportFormat;
  path?: string | null;
  bytesWritten?: number;
  mimeType?: string;
  engine: string;
  fallbackPrint?: boolean;
  message: string;
}

interface TauriExportResponse {
  ok: boolean;
  format: string;
  path?: string | null;
  bytesWritten: number;
  mimeType: string;
  dataBase64?: string | null;
  engine: string;
  fallbackPrint: boolean;
  message: string;
}

const FORMAT_META: Record<
  ExportFormat,
  { ext: string; label: string; mime: string }
> = {
  pdf: { ext: 'pdf', label: 'PDF Document', mime: 'application/pdf' },
  docx: {
    ext: 'docx',
    label: 'Word Document (.docx)',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  fdx: { ext: 'fdx', label: 'Final Draft (.fdx)', mime: 'application/xml' },
  epub: { ext: 'epub', label: 'EPUB Ebook (.epub)', mime: 'application/epub+zip' },
  html: { ext: 'html', label: 'Standalone HTML (.html)', mime: 'text/html; charset=utf-8' },
  fountain: {
    ext: 'fountain',
    label: 'Fountain Screenplay (.fountain)',
    mime: 'text/plain; charset=utf-8',
  },
  markdown: {
    ext: 'md',
    label: 'Markdown (.md)',
    mime: 'text/markdown; charset=utf-8',
  },
  srt: {
    ext: 'srt',
    label: 'SubRip Subtitles (.srt)',
    mime: 'application/x-subrip; charset=utf-8',
  },
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildDefaultFilename(doc: WorkspaceDocument, format: ExportFormat): string {
  const title = extractDocTitle(doc);
  const slug = slugifyTitle(title) || 'cadence-export';
  const ext = FORMAT_META[format].ext;
  return `${slug}.${ext}`;
}

export function buildStandaloneHtmlDocument(params: {
  title: string;
  bodyHtml: string;
  docKind: WorkspaceDocument['kind'];
  author?: string;
}): string {
  const { title, bodyHtml, docKind, author } = params;
  const authorMeta = author ? `\n  <meta name="author" content="${escapeHtml(author)}" />` : '';

  const baseCss =
    docKind === 'fountain'
      ? `
    @page { size: letter; margin: 0.75in 1in; }
    body { margin: 0; padding: 32px 24px; background: #ffffff; color: #111111; }
    @media print { body { padding: 0; } }
  `
      : `
    @page { margin: 0.85in; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 48px 24px 72px;
      background: #ffffff;
      color: #1b1a17;
      font-family: Georgia, 'Newsreader', 'Times New Roman', serif;
      font-size: 16px;
      line-height: 1.72;
    }
    main {
      max-width: 720px;
      margin: 0 auto;
    }
    h1, h2, h3, h4, h5, h6 {
      font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif;
      color: #141311;
      line-height: 1.25;
      margin-top: 1.6em;
      margin-bottom: 0.55em;
    }
    h1 { font-size: 1.9em; margin-top: 0; }
    h2 { font-size: 1.35em; border-bottom: 1px solid #e7e2d9; padding-bottom: 0.25em; }
    p { margin: 0 0 1em 0; }
    blockquote {
      margin: 1.2em 0;
      padding: 0.4em 0 0.4em 1.1em;
      border-left: 3px solid #c6beb0;
      color: #4a463f;
    }
    blockquote.md-callout {
      padding: 0.75em 1em;
      border-radius: 6px;
      background: #f7f5f0;
      border-left: 3px solid #9c4622;
    }
    blockquote.md-callout .md-callout-title {
      font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif;
      font-size: 0.82em;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      margin-bottom: 0.35em;
      color: #9c4622;
    }
    pre {
      background: #f5f3ee;
      padding: 12px 14px;
      border-radius: 6px;
      overflow-x: auto;
      font-family: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13px;
      line-height: 1.5;
    }
    code {
      font-family: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.88em;
      background: #f5f3ee;
      padding: 0.1em 0.32em;
      border-radius: 3px;
    }
    pre code { background: none; padding: 0; }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 1.2em 0;
      font-size: 0.94em;
    }
    th, td {
      border: 1px solid #dfd9ce;
      padding: 8px 10px;
      text-align: left;
    }
    th { background: #f7f5f0; font-weight: 600; }
    img { max-width: 100%; height: auto; border-radius: 4px; }
    hr { border: none; border-top: 1px solid #dfd9ce; margin: 2em 0; }
    @media print {
      body { padding: 0; }
      main { max-width: none; }
    }
  `;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />${authorMeta}
  <title>${escapeHtml(title)}</title>
  <style>${baseCss}</style>
</head>
<body>
  <main>
${bodyHtml}
  </main>
</body>
</html>`;
}

function triggerBlobDownload(data: string | BlobPart, filename: string, mimeType: string): number {
  const blob = new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return blob.size;
}

function printHtmlDocument(standaloneHtml: string): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  // Print via an isolated hidden iframe so only the manuscript is printed (not app chrome)
  try {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(iframe);

    const win = iframe.contentWindow;
    const doc = iframe.contentDocument || win?.document;
    if (!win || !doc) {
      document.body.removeChild(iframe);
      window.print();
      return;
    }

    doc.open();
    doc.write(standaloneHtml);
    doc.close();

    const cleanup = () => {
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    };

    window.setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        window.print();
      } finally {
        window.setTimeout(cleanup, 1500);
      }
    }, 150);
  } catch {
    window.print();
  }
}

/**
 * Unified manuscript export across Desktop (Tauri native Save Dialog + Rust `export_document_file`)
 * and Browser/PWA (client-side `.fdx`, `.srt`, `.html`, `.fountain`, `.md` Blob downloads + print-to-PDF).
 */
export async function exportDocument(
  options: ExportDocumentOptions
): Promise<ExportDocumentResult> {
  const {
    doc,
    format,
    html,
    speakingWpm = 145,
    author,
    watermark,
    includeNonPrinting = false,
    outputPath,
  } = options;

  const title = extractDocTitle(doc);
  const meta = FORMAT_META[format];
  const defaultFilename = buildDefaultFilename(doc, format);

  const bodyHtml =
    html ||
    buildPublishHtml(doc, speakingWpm, {
      includeNonPrinting,
      paginateFountain: true,
      watermark,
    });
  const standaloneHtml = buildStandaloneHtmlDocument({
    title,
    bodyHtml,
    docKind: doc.kind,
    author,
  });

  if (isTauriRuntime()) {
    let targetPath = outputPath?.trim() || '';
    if (!targetPath) {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const selected = await save({
        title: `Export ${meta.label}`,
        defaultPath: defaultFilename,
        filters: [{ name: meta.label, extensions: [meta.ext] }],
      });
      if (!selected) {
        return {
          ok: false,
          canceled: true,
          format,
          engine: 'dialog',
          message: 'Export canceled.',
        };
      }
      targetPath = selected;
    }

    const fountainJson =
      format === 'fdx' && doc.kind === 'fountain'
        ? (() => {
            const parsed = parseFountain(doc.content);
            return {
              titlePage: parsed.titlePage,
              elements: parsed.tokens,
            };
          })()
        : undefined;

    const fdxXml = format === 'fdx' ? fountainToFdx(doc.content) : undefined;

    const { invoke } = await import('@tauri-apps/api/core');
    const res = await invoke<TauriExportResponse>('export_document_file', {
      req: {
        format: format === 'markdown' ? 'md' : format,
        title,
        content: doc.content,
        docKind: doc.kind,
        html: format === 'html' || format === 'pdf' ? standaloneHtml : bodyHtml,
        fountainJson,
        fdxXml,
        speakingWpm,
        outputPath: targetPath,
        author: author?.trim() || null,
      },
    });

    if (format === 'pdf' && res.fallbackPrint) {
      printHtmlDocument(standaloneHtml);
      return {
        ok: true,
        format: 'pdf',
        path: null,
        bytesWritten: 0,
        mimeType: 'application/pdf',
        engine: res.engine || 'print-fallback',
        fallbackPrint: true,
        message:
          res.message ||
          'Opened native Print dialog (choose "Save as PDF"). Install Typst or Pandoc for direct one-click PDF export.',
      };
    }

    return {
      ok: res.ok,
      format,
      path: res.path,
      bytesWritten: res.bytesWritten,
      mimeType: res.mimeType,
      engine: res.engine,
      fallbackPrint: res.fallbackPrint,
      message: res.message,
    };
  }

  // Browser / PWA fallback exports
  if (format === 'pdf') {
    printHtmlDocument(standaloneHtml);
    return {
      ok: true,
      format: 'pdf',
      mimeType: meta.mime,
      engine: 'browser-print',
      fallbackPrint: true,
      message: 'Opened browser print dialog — choose "Save as PDF".',
    };
  }

  if (format === 'fdx') {
    const xml = fountainToFdx(doc.content);
    const bytesWritten = triggerBlobDownload(xml, defaultFilename, meta.mime);
    return {
      ok: true,
      format: 'fdx',
      path: defaultFilename,
      bytesWritten,
      mimeType: meta.mime,
      engine: 'browser-fdx',
      message: `Downloaded Final Draft screenplay (${defaultFilename}).`,
    };
  }

  if (format === 'srt') {
    const parsed = parseAvScript(doc.content, speakingWpm);
    const srt = buildAvSrt(parsed, speakingWpm);
    const bytesWritten = triggerBlobDownload(srt, defaultFilename, meta.mime);
    return {
      ok: true,
      format: 'srt',
      path: defaultFilename,
      bytesWritten,
      mimeType: meta.mime,
      engine: 'browser-srt',
      message: `Downloaded timed subtitles (${defaultFilename}).`,
    };
  }

  if (format === 'html') {
    const bytesWritten = triggerBlobDownload(standaloneHtml, defaultFilename, meta.mime);
    return {
      ok: true,
      format: 'html',
      path: defaultFilename,
      bytesWritten,
      mimeType: meta.mime,
      engine: 'browser-html',
      message: `Downloaded standalone HTML (${defaultFilename}).`,
    };
  }

  if (format === 'fountain') {
    const bytesWritten = triggerBlobDownload(doc.content, defaultFilename, meta.mime);
    return {
      ok: true,
      format: 'fountain',
      path: defaultFilename,
      bytesWritten,
      mimeType: meta.mime,
      engine: 'browser-raw',
      message: `Downloaded Fountain screenplay (${defaultFilename}).`,
    };
  }

  if (format === 'markdown') {
    const bytesWritten = triggerBlobDownload(doc.content, defaultFilename, meta.mime);
    return {
      ok: true,
      format: 'markdown',
      path: defaultFilename,
      bytesWritten,
      mimeType: meta.mime,
      engine: 'browser-raw',
      message: `Downloaded Markdown file (${defaultFilename}).`,
    };
  }

  // .docx / .epub in browser-only mode: provide a clean HTML fallback download + clear guidance
  const htmlFallbackName = `${slugifyTitle(title) || 'cadence-export'}.html`;
  const bytesWritten = triggerBlobDownload(
    standaloneHtml,
    htmlFallbackName,
    FORMAT_META.html.mime
  );
  return {
    ok: true,
    format,
    path: htmlFallbackName,
    bytesWritten,
    mimeType: FORMAT_META.html.mime,
    engine: 'browser-html-fallback',
    message: `Native .${meta.ext} packaging runs in the Cadence desktop app. Downloaded styled HTML (${htmlFallbackName}) which opens cleanly in Word, Pages, and Calibre.`,
  };
}

/**
 * Converts a Final Draft `.fdx` XML screenplay into clean idiomatic `.fountain` text.
 */
export function importFdxFile(xmlText: string): string {
  return fdxToFountain(xmlText);
}

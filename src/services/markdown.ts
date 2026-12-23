import type { OutlineItem } from '../types';
import { parseInlineMarkdown, type InlineNode } from './inlineMarkdown';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInlineSlice(raw: string, start: number, end: number, nodes: InlineNode[]): string {
  let out = '';
  let cursor = start;

  for (const node of nodes) {
    if (node.from > cursor) {
      out += escapeHtml(raw.slice(cursor, node.from));
    }
    const innerStart = node.from + node.openLen;
    const innerEnd = node.to - node.closeLen;

    if (node.kind === 'code') {
      out += `<code>${escapeHtml(raw.slice(innerStart, innerEnd))}</code>`;
    } else if (node.kind === 'link') {
      const label = escapeHtml(raw.slice(innerStart, innerEnd));
      const urlRaw = raw.slice(innerEnd + 2, node.to - 1);
      if (/^https?:\/\//i.test(urlRaw)) {
        out += `<a href="${escapeHtml(urlRaw)}" target="_blank" rel="noreferrer">${label}</a>`;
      } else {
        out += escapeHtml(raw.slice(node.from, node.to));
      }
    } else {
      const innerHtml = renderInlineSlice(raw, innerStart, innerEnd, node.children || []);
      if (node.kind === 'bold-italic') out += `<strong><em>${innerHtml}</em></strong>`;
      else if (node.kind === 'bold') out += `<strong>${innerHtml}</strong>`;
      else if (node.kind === 'italic') out += `<em>${innerHtml}</em>`;
      else if (node.kind === 'underline') out += `<u>${innerHtml}</u>`;
      else if (node.kind === 'strike') out += `<del>${innerHtml}</del>`;
    }

    cursor = node.to;
  }

  if (cursor < end) {
    out += escapeHtml(raw.slice(cursor, end));
  }
  return out;
}

function renderInline(raw: string): string {
  return renderInlineSlice(raw, 0, raw.length, parseInlineMarkdown(raw));
}

export function extractMarkdownOutline(content: string): OutlineItem[] {
  const lines = content.split('\n');
  const items: OutlineItem[] = [];
  lines.forEach((line, idx) => {
    const m = line.match(/^(#{1,4})\s+(.+)$/);
    if (m) {
      items.push({
        id: `h-${idx + 1}`,
        label: m[2].trim(),
        line: idx + 1,
        level: m[1].length,
        kind: 'heading',
      });
    }
  });
  return items;
}

export function renderMarkdownHtml(content: string): string {
  const lines = content.split('\n');
  const html: string[] = [];
  let inList = false;
  let inCode = false;
  let codeLines: string[] = [];
  let paraBuffer: string[] = [];

  const flushPara = () => {
    if (paraBuffer.length > 0) {
      html.push(`<p>${renderInline(paraBuffer.join(' '))}</p>`);
      paraBuffer = [];
    }
  };

  const closeList = () => {
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine;

    if (line.trim().startsWith('```')) {
      flushPara();
      closeList();
      if (inCode) {
        html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      flushPara();
      closeList();
      continue;
    }

    if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
      flushPara();
      closeList();
      html.push('<hr />');
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      flushPara();
      closeList();
      const lvl = heading[1].length;
      html.push(`<h${lvl}>${renderInline(heading[2])}</h${lvl}>`);
      continue;
    }

    if (trimmed.startsWith('>')) {
      flushPara();
      closeList();
      html.push(`<blockquote><p>${renderInline(trimmed.replace(/^>\s?/, ''))}</p></blockquote>`);
      continue;
    }

    const listMatch = trimmed.match(/^[-*+]\s+(.+)$/);
    if (listMatch) {
      flushPara();
      if (!inList) {
        html.push('<ul>');
        inList = true;
      }
      html.push(`<li>${renderInline(listMatch[1])}</li>`);
      continue;
    }

    closeList();
    paraBuffer.push(trimmed);
  }

  flushPara();
  closeList();
  if (inCode && codeLines.length) {
    html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  }

  return html.join('\n');
}

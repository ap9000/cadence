import { parseFountain, type FountainNote, type FountainToken } from './fountain';

const NOTE_COLOR_TO_HEX: Record<string, string> = {
  red: '#FF3B30',
  blue: '#007AFF',
  green: '#34C759',
  yellow: '#FFCC00',
  orange: '#FF9500',
  purple: '#AF52DE',
  pink: '#FF2D55',
  gray: '#8E8E93',
  cyan: '#32ADE6',
  magenta: '#E83E8C',
  brown: '#A2845E',
};

const HEX_TO_NOTE_COLOR: Record<string, string> = Object.fromEntries(
  Object.entries(NOTE_COLOR_TO_HEX).map(([name, hex]) => [hex.toUpperCase(), name])
);

const SCENE_HEADING_AUTO_RE =
  /^(?:INT\.\/EXT\.?|INT\/EXT\.?|I\/E\.?|INT\.|EXT\.|EST\.|(?:INT|EXT|EST)\s)/i;
const STANDARD_TRANSITION_RE = /^[A-Z0-9\s]+TO:$/;
const BUILTIN_TRANSITIONS = new Set([
  'FADE IN:',
  'FADE OUT.',
  'FADE TO BLACK.',
  'CUT TO BLACK.',
]);

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g,
    (full, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default:
          if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const cp = parseInt(entity.slice(2), 16);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
          }
          if (entity.startsWith('#')) {
            const cp = parseInt(entity.slice(1), 10);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
          }
          return full;
      }
    }
  );
}

interface StyledRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

/**
 * Parse Fountain inline emphasis markers (***, **, *, _) into styled text runs
 * suitable for FDX <Text Style="..."> emission.
 */
function parseFountainInlineRuns(input: string): StyledRun[] {
  const runs: StyledRun[] = [];
  let bold = false;
  let italic = false;
  let underline = false;
  let buf = '';

  const flush = () => {
    if (!buf) return;
    const prev = runs[runs.length - 1];
    if (prev && prev.bold === bold && prev.italic === italic && prev.underline === underline) {
      prev.text += buf;
    } else {
      runs.push({ text: buf, bold, italic, underline });
    }
    buf = '';
  };

  let i = 0;
  while (i < input.length) {
    // Escaped \* or \_
    if (input[i] === '\\' && i + 1 < input.length && (input[i + 1] === '*' || input[i + 1] === '_')) {
      buf += input[i + 1];
      i += 2;
      continue;
    }

    // *** bold+italic ***
    if (input.startsWith('***', i)) {
      if (bold && italic) {
        flush();
        bold = false;
        italic = false;
        i += 3;
        continue;
      }
      if (!bold && !italic && input.indexOf('***', i + 3) !== -1) {
        flush();
        bold = true;
        italic = true;
        i += 3;
        continue;
      }
    }

    // ** bold **
    if (input.startsWith('**', i)) {
      if (bold) {
        flush();
        bold = false;
        i += 2;
        continue;
      }
      if (input.indexOf('**', i + 2) !== -1) {
        flush();
        bold = true;
        i += 2;
        continue;
      }
    }

    // * italic *
    if (input[i] === '*') {
      if (italic) {
        flush();
        italic = false;
        i += 1;
        continue;
      }
      if (input.indexOf('*', i + 1) !== -1) {
        flush();
        italic = true;
        i += 1;
        continue;
      }
    }

    // _ underline _
    if (input[i] === '_') {
      if (underline) {
        flush();
        underline = false;
        i += 1;
        continue;
      }
      if (input.indexOf('_', i + 1) !== -1) {
        flush();
        underline = true;
        i += 1;
        continue;
      }
    }

    buf += input[i];
    i += 1;
  }

  flush();
  return runs.length > 0 ? runs : [{ text: '', bold: false, italic: false, underline: false }];
}

function buildFdxStyleAttr(run: StyledRun, forceItalic = false): string {
  const styles: string[] = [];
  if (run.bold) styles.push('Bold');
  if (run.italic || forceItalic) styles.push('Italic');
  if (run.underline) styles.push('Underline');
  return styles.length > 0 ? ` Style="${styles.join('+')}"` : '';
}

function renderFdxTextRuns(text: string, indent: string, forceItalic = false): string[] {
  const runs = parseFountainInlineRuns(text);
  return runs.map((run) => {
    const attr = buildFdxStyleAttr(run, forceItalic);
    return `${indent}<Text${attr}>${escapeXml(run.text)}</Text>`;
  });
}

function noteColorToFdxHex(color?: string): string {
  if (!color) return '#FFCC00';
  const lower = color.toLowerCase();
  if (NOTE_COLOR_TO_HEX[lower]) return NOTE_COLOR_TO_HEX[lower];
  if (/^#[0-9a-f]{3,6}$/i.test(color)) return color.toUpperCase();
  return '#FFCC00';
}

function fdxHexToNoteColor(hex?: string, nameAttr?: string): string | undefined {
  if (nameAttr) {
    const lowerName = nameAttr.trim().toLowerCase();
    if (NOTE_COLOR_TO_HEX[lowerName]) return lowerName;
  }
  if (!hex) return undefined;
  const upper = hex.trim().toUpperCase();
  if (HEX_TO_NOTE_COLOR[upper]) return HEX_TO_NOTE_COLOR[upper];
  // Check 12-char FDX colors like #FFFF3B3B3030 -> #FF3B30
  if (/^#[0-9A-F]{12}$/.test(upper)) {
    const shortHex = `#${upper.slice(1, 3)}${upper.slice(5, 7)}${upper.slice(9, 11)}`;
    if (HEX_TO_NOTE_COLOR[shortHex]) return HEX_TO_NOTE_COLOR[shortHex];
    return shortHex.toLowerCase();
  }
  if (/^#[0-9A-F]{6}$/.test(upper)) {
    if (upper === '#FFCC00') return undefined; // default note color
    return upper.toLowerCase();
  }
  return undefined;
}

function renderScriptNoteXml(note: Pick<FountainNote, 'text' | 'color'>, indent: string): string {
  const hex = noteColorToFdxHex(note.color);
  const nameAttr = note.color && !note.color.startsWith('#') ? ` Name="${escapeXml(note.color)}"` : '';
  const lines = note.text.split('\n');
  const paras = lines
    .map(
      (line) =>
        `${indent}  <Paragraph>\n${indent}    <Text>${escapeXml(line)}</Text>\n${indent}  </Paragraph>`
    )
    .join('\n');
  return `${indent}<ScriptNote Color="${escapeXml(hex)}"${nameAttr}>\n${paras}\n${indent}</ScriptNote>`;
}

interface PendingNote {
  text: string;
  color?: string;
}

function renderParagraphXml(
  tok: FountainToken,
  opts: {
    indent: string;
    startsNewPage?: boolean;
    attachedNotes?: PendingNote[];
  }
): string {
  const { indent, startsNewPage, attachedNotes = [] } = opts;
  const attrs: string[] = [];
  let forceItalic = false;

  switch (tok.type) {
    case 'scene_heading':
      attrs.push('Type="Scene Heading"');
      if (tok.sceneNumber) {
        attrs.push(`Number="${escapeXml(tok.sceneNumber)}"`);
      }
      break;
    case 'action':
      attrs.push('Type="Action"');
      break;
    case 'character':
      attrs.push('Type="Character"');
      break;
    case 'parenthetical':
      attrs.push('Type="Parenthetical"');
      break;
    case 'dialogue':
      attrs.push('Type="Dialogue"');
      break;
    case 'transition':
      attrs.push('Type="Transition"');
      break;
    case 'centered':
      attrs.push('Alignment="Center"', 'Type="Action"');
      break;
    case 'lyric':
      attrs.push('Type="General"');
      forceItalic = true;
      break;
    default:
      attrs.push('Type="General"');
      break;
  }

  if (startsNewPage) {
    attrs.push('StartsNewPage="Yes"');
  }

  const innerLines: string[] = [];
  innerLines.push(...renderFdxTextRuns(tok.text, `${indent}  `, forceItalic));

  const allNotes: PendingNote[] = [...attachedNotes];
  if (tok.notes && tok.notes.length > 0) {
    for (const n of tok.notes) {
      allNotes.push({ text: n.text, color: n.color });
    }
  }
  for (const n of allNotes) {
    innerLines.push(renderScriptNoteXml(n, `${indent}  `));
  }

  return `${indent}<Paragraph ${attrs.join(' ')}>\n${innerLines.join('\n')}\n${indent}</Paragraph>`;
}

function renderTitlePageXml(
  titlePage: Record<string, string>,
  titlePageLines: Record<string, string[]>
): string {
  if (Object.keys(titlePage).length === 0) return '';

  const paras: string[] = [];
  const pushField = (key: string, alignment: 'Center' | 'Left' | 'Right', bold = false) => {
    const lines = titlePageLines[key]?.length
      ? titlePageLines[key]
      : titlePage[key]
        ? titlePage[key].split('\n')
        : [];
    for (const line of lines) {
      const styleAttr = bold ? ' Style="Bold"' : '';
      paras.push(
        `      <Paragraph Alignment="${alignment}">\n        <Text${styleAttr}>${escapeXml(
          line
        )}</Text>\n      </Paragraph>`
      );
    }
  };

  const pushBlank = (count = 1) => {
    for (let k = 0; k < count; k++) {
      paras.push('      <Paragraph Alignment="Center">\n        <Text></Text>\n      </Paragraph>');
    }
  };

  if (titlePage.title) {
    pushField('title', 'Center', true);
    pushBlank(1);
  }
  if (titlePage.credit) {
    pushField('credit', 'Center');
    pushBlank(1);
  }
  if (titlePage.author) {
    pushField('author', 'Center');
  } else if (titlePage.authors) {
    pushField('authors', 'Center');
  }
  if (titlePage.source) {
    pushBlank(1);
    pushField('source', 'Center');
  }

  const bottomFields: [string, string][] = [
    ['draft date', 'Draft date'],
    ['date', 'Date'],
    ['contact', 'Contact'],
    ['copyright', 'Copyright'],
    ['notes', 'Notes'],
  ];
  let addedBottomSpacer = false;
  for (const [key, label] of bottomFields) {
    if (!titlePage[key]) continue;
    if (!addedBottomSpacer) {
      pushBlank(2);
      addedBottomSpacer = true;
    }
    const lines = titlePageLines[key]?.length ? titlePageLines[key] : titlePage[key].split('\n');
    const alignment = key === 'draft date' || key === 'date' ? 'Right' : 'Left';
    lines.forEach((line, idx) => {
      const text = idx === 0 && (key === 'notes' || key === 'copyright') ? `${label}: ${line}` : line;
      paras.push(
        `      <Paragraph Alignment="${alignment}" Label="${escapeXml(label)}">\n        <Text>${escapeXml(
          text
        )}</Text>\n      </Paragraph>`
      );
    });
  }

  if (paras.length === 0) return '';
  return `  <TitlePage>\n    <Content>\n${paras.join('\n')}\n    </Content>\n  </TitlePage>`;
}

/**
 * Convert a `.fountain` screenplay string into valid Final Draft `.fdx` XML (v5 schema).
 */
export function fountainToFdx(content: string): string {
  const parsed = parseFountain(content);
  const bodyBlocks: string[] = [];

  let pendingPageBreak = false;
  let pendingNotes: PendingNote[] = [];

  const tokens = parsed.tokens;
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];

    // Skip non-printing metadata/blank/boneyard/section/synopsis
    if (
      tok.type === 'title_meta' ||
      tok.type === 'blank' ||
      tok.type === 'boneyard' ||
      tok.type === 'section' ||
      tok.type === 'synopsis'
    ) {
      i++;
      continue;
    }

    if (tok.type === 'page_break') {
      pendingPageBreak = true;
      i++;
      continue;
    }

    if (tok.type === 'note') {
      pendingNotes.push({ text: tok.text, color: tok.color });
      i++;
      continue;
    }

    // Handle Dual Dialogue: collect dual: 'left' block + dual: 'right' block
    if (tok.type === 'character' && tok.dual === 'left') {
      const leftTokens: FountainToken[] = [tok];
      i++;
      while (
        i < tokens.length &&
        (tokens[i].type === 'dialogue' ||
          tokens[i].type === 'parenthetical' ||
          tokens[i].type === 'lyric') &&
        tokens[i].dual === 'left'
      ) {
        leftTokens.push(tokens[i]);
        i++;
      }

      // Skip blank / non-printing tokens between left and right dual blocks
      while (
        i < tokens.length &&
        (tokens[i].type === 'blank' ||
          tokens[i].type === 'boneyard' ||
          tokens[i].type === 'note')
      ) {
        if (tokens[i].type === 'note') {
          pendingNotes.push({ text: tokens[i].text, color: tokens[i].color });
        }
        i++;
      }

      const rightTokens: FountainToken[] = [];
      if (i < tokens.length && tokens[i].type === 'character' && tokens[i].dual === 'right') {
        rightTokens.push(tokens[i]);
        i++;
        while (
          i < tokens.length &&
          (tokens[i].type === 'dialogue' ||
            tokens[i].type === 'parenthetical' ||
            tokens[i].type === 'lyric') &&
          tokens[i].dual === 'right'
        ) {
          rightTokens.push(tokens[i]);
          i++;
        }
      }

      if (rightTokens.length > 0) {
        const startAttr = pendingPageBreak ? ' StartsNewPage="Yes"' : '';
        pendingPageBreak = false;

        const innerParas: string[] = [];
        leftTokens.forEach((lt, idx) => {
          innerParas.push(
            renderParagraphXml(lt, {
              indent: '        ',
              attachedNotes: idx === 0 ? pendingNotes : [],
            })
          );
          if (idx === 0) pendingNotes = [];
        });
        for (const rt of rightTokens) {
          innerParas.push(renderParagraphXml(rt, { indent: '        ' }));
        }

        bodyBlocks.push(
          `    <Paragraph${startAttr}>\n      <DualDialogue>\n${innerParas.join(
            '\n'
          )}\n      </DualDialogue>\n    </Paragraph>`
        );
        continue;
      }

      // Fallback if left wasn't followed by right
      for (const lt of leftTokens) {
        bodyBlocks.push(
          renderParagraphXml(lt, {
            indent: '    ',
            startsNewPage: pendingPageBreak,
            attachedNotes: pendingNotes,
          })
        );
        pendingPageBreak = false;
        pendingNotes = [];
      }
      continue;
    }

    bodyBlocks.push(
      renderParagraphXml(tok, {
        indent: '    ',
        startsNewPage: pendingPageBreak,
        attachedNotes: pendingNotes,
      })
    );
    pendingPageBreak = false;
    pendingNotes = [];
    i++;
  }

  // Emit any trailing standalone notes as a General paragraph carrying ScriptNotes
  if (pendingNotes.length > 0) {
    const notesXml = pendingNotes.map((n) => renderScriptNoteXml(n, '      ')).join('\n');
    bodyBlocks.push(`    <Paragraph Type="General">\n      <Text></Text>\n${notesXml}\n    </Paragraph>`);
  }

  const titlePageXml = renderTitlePageXml(parsed.titlePage, parsed.titlePageLines);
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>',
    '<FinalDraft DocumentType="Script" Template="No" Version="5">',
    '  <Content>',
    ...bodyBlocks,
    '  </Content>',
  ];
  if (titlePageXml) {
    parts.push(titlePageXml);
  }
  parts.push('</FinalDraft>');

  return parts.join('\n');
}

// ============================================================================
// Lightweight Zero-Dependency XML AST Parser (Safe in Browser & Node)
// ============================================================================

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

function parseXmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function parseXmlDocument(xml: string): XmlNode | null {
  const root: XmlNode = { tag: '__root__', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];

  let i = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      const tail = decodeXmlEntities(xml.slice(i));
      if (stack.length > 0) stack[stack.length - 1].text += tail;
      break;
    }

    if (lt > i) {
      const chunk = decodeXmlEntities(xml.slice(i, lt));
      stack[stack.length - 1].text += chunk;
    }

    // Comment <!-- ... -->
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      const cdata = end === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      stack[stack.length - 1].text += cdata;
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Processing instruction <? ... ?> or DOCTYPE <! ... >
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Find closing '>' respecting quoted attribute values
    let gt = -1;
    let quoteChar: string | null = null;
    for (let j = lt + 1; j < len; j++) {
      const ch = xml[j];
      if (quoteChar) {
        if (ch === quoteChar) quoteChar = null;
      } else if (ch === '"' || ch === "'") {
        quoteChar = ch;
      } else if (ch === '>') {
        gt = j;
        break;
      }
    }
    if (gt === -1) break;

    const tagContent = xml.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (!tagContent) continue;

    // Closing tag </Tag>
    if (tagContent.startsWith('/')) {
      const closeName = tagContent.slice(1).trim();
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s].tag === closeName) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    const selfClosing = tagContent.endsWith('/');
    const cleanContent = selfClosing ? tagContent.slice(0, -1).trim() : tagContent;
    const spaceIdx = cleanContent.search(/\s/);
    const tagName = spaceIdx === -1 ? cleanContent : cleanContent.slice(0, spaceIdx);
    const attrRaw = spaceIdx === -1 ? '' : cleanContent.slice(spaceIdx + 1);

    const node: XmlNode = {
      tag: tagName,
      attrs: attrRaw ? parseXmlAttrs(attrRaw) : {},
      children: [],
      text: '',
    };

    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root.children.find((c) => c.tag === 'FinalDraft') ?? root.children[0] ?? null;
}

function findChild(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find((c) => c.tag === tag);
}

function findChildren(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((c) => c.tag === tag);
}

function formatRunToFountain(text: string, styleAttr: string): string {
  if (!text) return '';
  const styles = new Set(
    styleAttr
      .split(/[+,\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const hasBold = styles.has('bold');
  const hasItalic = styles.has('italic');
  const hasUnderline = styles.has('underline');

  if (!hasBold && !hasItalic && !hasUnderline) return text;

  // Preserve leading/trailing whitespace outside emphasis markers
  const lead = text.match(/^\s*/)?.[0] ?? '';
  const trail = text.match(/\s*$/)?.[0] ?? '';
  const core = text.slice(lead.length, text.length - trail.length);
  if (!core) return text;

  let out = core;
  if (hasUnderline) out = `_${out}_`;
  if (hasBold && hasItalic) out = `***${out}***`;
  else if (hasBold) out = `**${out}**`;
  else if (hasItalic) out = `*${out}*`;

  return `${lead}${out}${trail}`;
}

function extractParagraphText(para: XmlNode, preserveStyles = true): {
  text: string;
  plainText: string;
  allItalic: boolean;
} {
  const textNodes = findChildren(para, 'Text');
  if (textNodes.length === 0) {
    const raw = para.text.trim();
    return { text: raw, plainText: raw, allItalic: false };
  }

  // Merge adjacent runs with identical style attributes so words aren't split across markers
  const merged: { text: string; style: string }[] = [];
  for (const tn of textNodes) {
    const style = (tn.attrs.Style || '').trim();
    const content = tn.text;
    const prev = merged[merged.length - 1];
    if (prev && prev.style.toLowerCase() === style.toLowerCase()) {
      prev.text += content;
    } else {
      merged.push({ text: content, style });
    }
  }

  const nonEmptyRuns = merged.filter((m) => m.text.trim().length > 0);
  const allItalic =
    nonEmptyRuns.length > 0 &&
    nonEmptyRuns.every((r) => r.style.toLowerCase().split(/[+,\s]+/).includes('italic'));

  const plainText = merged.map((m) => m.text).join('');
  if (!preserveStyles) {
    return { text: plainText, plainText, allItalic };
  }

  const styled = merged.map((m) => formatRunToFountain(m.text, m.style)).join('');
  return { text: styled, plainText, allItalic };
}

function extractParagraphNotes(para: XmlNode): string[] {
  const noteNodes = findChildren(para, 'ScriptNote');
  const results: string[] = [];

  for (const note of noteNodes) {
    const noteParas = findChildren(note, 'Paragraph');
    const body =
      noteParas.length > 0
        ? noteParas
            .map((np) => extractParagraphText(np, false).plainText)
            .join('\n')
            .trim()
        : note.text.trim();
    if (!body) continue;

    const colorName = fdxHexToNoteColor(note.attrs.Color, note.attrs.Name);
    results.push(colorName ? `[[${colorName}: ${body}]]` : `[[${body}]]`);
  }

  return results;
}

function extractTitlePageToFountain(root: XmlNode): string[] {
  const titlePageNode = findChild(root, 'TitlePage');
  if (!titlePageNode) return [];

  const contentNode = findChild(titlePageNode, 'Content');
  if (!contentNode) return [];

  const paras = findChildren(contentNode, 'Paragraph');
  const entries: { key: string; lines: string[] }[] = [];
  const addEntry = (key: string, value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const existing = entries.find((e) => e.key.toLowerCase() === key.toLowerCase());
    if (existing) {
      existing.lines.push(trimmed);
    } else {
      entries.push({ key, lines: [trimmed] });
    }
  };

  // Track positional centered lines when Label attributes aren't present (standard Final Draft files)
  const unlabeledCenter: string[] = [];
  const unlabeledLeft: string[] = [];
  const unlabeledRight: string[] = [];

  for (const p of paras) {
    const { plainText } = extractParagraphText(p, false);
    const trimmed = plainText.trim();
    if (!trimmed) continue;

    const label = p.attrs.Label?.trim();
    if (label) {
      const stripped = trimmed.replace(new RegExp(`^${label}\\s*:\\s*`, 'i'), '').trim();
      addEntry(label, stripped || trimmed);
      continue;
    }

    // Check explicit "Key: Value" prefix
    const kv = trimmed.match(/^(Title|Credit|Author|Authors|Source|Draft date|Date|Contact|Copyright|Notes)\s*:\s*(.+)$/i);
    if (kv) {
      addEntry(kv[1], kv[2]);
      continue;
    }

    const align = (p.attrs.Alignment || 'Left').toLowerCase();
    if (align === 'center') {
      unlabeledCenter.push(trimmed);
    } else if (align === 'right') {
      unlabeledRight.push(trimmed);
    } else {
      unlabeledLeft.push(trimmed);
    }
  }

  if (unlabeledCenter.length > 0) {
    addEntry('Title', unlabeledCenter[0]);
    if (unlabeledCenter.length === 2) {
      addEntry('Author', unlabeledCenter[1]);
    } else if (unlabeledCenter.length >= 3) {
      addEntry('Credit', unlabeledCenter[1]);
      addEntry('Author', unlabeledCenter[2]);
      for (let k = 3; k < unlabeledCenter.length; k++) {
        addEntry('Source', unlabeledCenter[k]);
      }
    }
  }

  for (const line of unlabeledRight) {
    addEntry('Draft date', line);
  }
  for (const line of unlabeledLeft) {
    addEntry('Contact', line);
  }

  const out: string[] = [];
  for (const entry of entries) {
    if (entry.lines.length === 1) {
      out.push(`${entry.key}: ${entry.lines[0]}`);
    } else {
      out.push(`${entry.key}:`);
      for (const l of entry.lines) {
        out.push(`    ${l}`);
      }
    }
  }
  return out;
}

function formatFdxParagraphToFountain(
  para: XmlNode,
  opts: {
    dualRight?: boolean;
    prevWasDialoguePart?: boolean;
  }
): { lines: string[]; isDialoguePart: boolean; notes: string[] } {
  const type = (para.attrs.Type || 'Action').trim();
  const alignment = (para.attrs.Alignment || '').trim().toLowerCase();
  const sceneNum = para.attrs.Number?.trim();
  const notes = extractParagraphNotes(para);
  const { text, plainText, allItalic } = extractParagraphText(para, true);
  const trimmed = text.trim();
  const plainTrimmed = plainText.trim();

  const out: string[] = [];
  if (para.attrs.StartsNewPage === 'Yes') {
    out.push('===');
    out.push('');
  }

  if (!trimmed) {
    if (type === 'Dialogue' && opts.prevWasDialoguePart) {
      return { lines: ['  '], isDialoguePart: true, notes };
    }
    return { lines: out, isDialoguePart: false, notes };
  }

  switch (type) {
    case 'Scene Heading': {
      let heading = trimmed.toUpperCase();
      if (!SCENE_HEADING_AUTO_RE.test(plainTrimmed)) {
        heading = `.${heading}`;
      }
      if (sceneNum) {
        heading = `${heading} #${sceneNum}#`;
      }
      out.push(heading);
      return { lines: out, isDialoguePart: false, notes };
    }

    case 'Shot': {
      const shotLine = trimmed.toUpperCase();
      out.push(SCENE_HEADING_AUTO_RE.test(plainTrimmed) ? shotLine : `.${shotLine}`);
      return { lines: out, isDialoguePart: false, notes };
    }

    case 'Character': {
      let cue = trimmed.toUpperCase();
      // Check if base name needs forced @ (e.g. contains lowercase in source or starts with special char)
      const baseWithoutExt = plainTrimmed.replace(/\s*\([^)]*\)\s*$/, '').trim();
      if (baseWithoutExt !== baseWithoutExt.toUpperCase() || !/[A-Z]/.test(baseWithoutExt)) {
        cue = `@${trimmed}`;
      }
      if (opts.dualRight) {
        cue = `${cue} ^`;
      }
      out.push(cue);
      return { lines: out, isDialoguePart: true, notes };
    }

    case 'Parenthetical': {
      const paren = trimmed.startsWith('(') && trimmed.endsWith(')') ? trimmed : `(${trimmed})`;
      out.push(paren);
      return { lines: out, isDialoguePart: true, notes };
    }

    case 'Dialogue': {
      out.push(trimmed);
      return { lines: out, isDialoguePart: true, notes };
    }

    case 'Transition': {
      const upper = plainTrimmed.toUpperCase();
      if (STANDARD_TRANSITION_RE.test(upper) || BUILTIN_TRANSITIONS.has(upper)) {
        out.push(trimmed.toUpperCase());
      } else {
        out.push(`> ${trimmed}`);
      }
      return { lines: out, isDialoguePart: false, notes };
    }

    case 'Lyrics': {
      out.push(`~${plainTrimmed}`);
      return { lines: out, isDialoguePart: Boolean(opts.prevWasDialoguePart), notes };
    }

    case 'General': {
      if (allItalic) {
        out.push(`~${plainTrimmed}`);
        return { lines: out, isDialoguePart: Boolean(opts.prevWasDialoguePart), notes };
      }
      if (alignment === 'center') {
        out.push(`> ${trimmed} <`);
        return { lines: out, isDialoguePart: false, notes };
      }
      out.push(trimmed);
      return { lines: out, isDialoguePart: false, notes };
    }

    case 'Action':
    default: {
      if (alignment === 'center') {
        out.push(`> ${trimmed} <`);
        return { lines: out, isDialoguePart: false, notes };
      }
      // Escape action lines that would accidentally parse as scene heading or transition
      let actionLine = trimmed;
      if (
        SCENE_HEADING_AUTO_RE.test(plainTrimmed) ||
        STANDARD_TRANSITION_RE.test(plainTrimmed) ||
        BUILTIN_TRANSITIONS.has(plainTrimmed.toUpperCase())
      ) {
        actionLine = `!${actionLine}`;
      }
      out.push(actionLine);
      return { lines: out, isDialoguePart: false, notes };
    }
  }
}

/**
 * Parse a Final Draft `.fdx` XML string back into clean, idiomatic `.fountain` plain text.
 * Preserves Title Page, Scene Numbers, Dual Dialogue (`^`), ScriptNotes (`[[...]]`),
 * Page Breaks (`===`), and inline Bold/Italic/Underline styles.
 */
export function fdxToFountain(xml: string): string {
  const root = parseXmlDocument(xml);
  if (!root) return '';

  const outputLines: string[] = [];

  // 1. Title Page
  const titleLines = extractTitlePageToFountain(root);
  if (titleLines.length > 0) {
    outputLines.push(...titleLines, '');
  }

  // 2. Body Content
  const contentNode = findChild(root, 'Content');
  if (!contentNode) {
    return outputLines.join('\n').trim();
  }

  let prevWasDialoguePart = false;

  const pushBlankIfNeeded = () => {
    if (outputLines.length > 0 && outputLines[outputLines.length - 1] !== '') {
      outputLines.push('');
    }
  };

  for (const child of contentNode.children) {
    if (child.tag === 'ScriptNote') {
      const noteParas = findChildren(child, 'Paragraph');
      const body =
        noteParas.length > 0
          ? noteParas
              .map((np) => extractParagraphText(np, false).plainText)
              .join('\n')
              .trim()
          : child.text.trim();
      if (body) {
        pushBlankIfNeeded();
        const colorName = fdxHexToNoteColor(child.attrs.Color, child.attrs.Name);
        outputLines.push(colorName ? `[[${colorName}: ${body}]]` : `[[${body}]]`);
      }
      prevWasDialoguePart = false;
      continue;
    }

    if (child.tag !== 'Paragraph') continue;
    const para = child;
    const dualNode = findChild(para, 'DualDialogue');
    if (dualNode) {
      pushBlankIfNeeded();
      if (para.attrs.StartsNewPage === 'Yes') {
        outputLines.push('===', '');
      }

      const dualParas = findChildren(dualNode, 'Paragraph');
      let charSeenCount = 0;
      let innerPrevDialogue = false;
      const dualNotes: string[] = [];

      for (const dp of dualParas) {
        const dpType = (dp.attrs.Type || '').trim();
        let isRightChar = false;
        if (dpType === 'Character') {
          charSeenCount++;
          if (charSeenCount === 2) {
            pushBlankIfNeeded();
            isRightChar = true;
            innerPrevDialogue = false;
          }
        }
        const formatted = formatFdxParagraphToFountain(dp, {
          dualRight: isRightChar,
          prevWasDialoguePart: innerPrevDialogue,
        });
        outputLines.push(...formatted.lines);
        dualNotes.push(...formatted.notes);
        innerPrevDialogue = formatted.isDialoguePart;
      }

      if (dualNotes.length > 0) {
        pushBlankIfNeeded();
        for (const n of dualNotes) outputLines.push(n);
      }

      prevWasDialoguePart = false;
      pushBlankIfNeeded();
      continue;
    }

    const type = (para.attrs.Type || 'Action').trim();
    const startsDialogueBlock = type === 'Character';
    const continuesDialogueBlock =
      (type === 'Dialogue' || type === 'Parenthetical') && prevWasDialoguePart;

    if (!continuesDialogueBlock) {
      pushBlankIfNeeded();
    }

    const formatted = formatFdxParagraphToFountain(para, {
      prevWasDialoguePart: continuesDialogueBlock,
    });

    if (formatted.lines.length > 0) {
      outputLines.push(...formatted.lines);
    }

    if (formatted.notes.length > 0) {
      if (formatted.lines.length > 0 && !continuesDialogueBlock && !startsDialogueBlock) {
        // Append inline note cleanly on same line or right after
        outputLines[outputLines.length - 1] = `${outputLines[outputLines.length - 1]} ${formatted.notes.join(' ')}`;
      } else {
        pushBlankIfNeeded();
        for (const n of formatted.notes) outputLines.push(n);
      }
    }

    prevWasDialoguePart = formatted.isDialoguePart;
  }

  // Normalize excessive consecutive blank lines and trim edges
  const cleaned: string[] = [];
  for (const line of outputLines) {
    if (line === '' && (cleaned.length === 0 || cleaned[cleaned.length - 1] === '')) {
      continue;
    }
    cleaned.push(line);
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === '') {
    cleaned.pop();
  }

  return cleaned.join('\n');
}

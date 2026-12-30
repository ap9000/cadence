/**
 * Markdown Pipe Table Operations
 *
 * Pure, deterministic helpers for editing GFM pipe tables inside CodeMirror 6:
 * - Detect whether a cursor line sits inside a pipe table
 * - Navigate cells with Tab / Shift+Tab (auto-adding a row on Tab from last cell)
 * - Insert / remove rows and columns
 * - Cycle column alignment (left / center / right)
 * - Auto-format pipe widths so source tables stay crisp in plain text
 */

export type TableAlign = 'left' | 'center' | 'right';

export interface PipeTableBlock {
  startLine: number; // 1-indexed
  endLine: number;   // 1-indexed inclusive
  colCount: number;
  alignments: TableAlign[];
  /** rows[0] = header, rows[1..] = body rows (separator line omitted) */
  rows: string[][];
  /** 0 = header, -1 = separator line, 1.. = body row index */
  cursorRowKind: 'header' | 'separator' | 'body';
  cursorRowIndex: number; // index into `rows` (or 0 for separator)
  cursorColIndex: number;
}

const SEPARATOR_CELL_RE = /^:?-{1,}:?$/;

export function isPipeTableLine(line: string): boolean {
  const t = line.trim();
  if (!t || !t.includes('|')) return false;
  // Must have at least 2 cells or leading/trailing pipe
  return t.startsWith('|') || t.endsWith('|') || t.split('|').length >= 2;
}

export function isSeparatorLine(line: string): boolean {
  const cells = splitPipeRow(line);
  if (cells.length === 0) return false;
  return cells.every((c) => SEPARATOR_CELL_RE.test(c.trim()));
}

export function splitPipeRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      cur += '\\|';
      i++;
      continue;
    }
    if (trimmed[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseAlign(cell: string): TableAlign {
  const t = cell.trim();
  const left = t.startsWith(':');
  const right = t.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  return 'left';
}

function formatSeparatorCell(align: TableAlign, width: number): string {
  const w = Math.max(3, width);
  if (align === 'center') return `:${'-'.repeat(Math.max(1, w - 2))}:`;
  if (align === 'right') return `${'-'.repeat(Math.max(2, w - 1))}:`;
  return '-'.repeat(w);
}

/** Find which column index (0-based) a 0-based column offset within `line` belongs to. */
export function getColumnIndexAtOffset(line: string, colOffset: number): number {
  const trimmedLeading = line.length - line.trimStart().length;
  let pos = trimmedLeading;
  if (line[pos] === '|') pos++;
  let colIdx = 0;
  for (let i = pos; i < Math.min(colOffset, line.length); i++) {
    if (line[i] === '\\' && i + 1 < line.length && line[i + 1] === '|') {
      i++;
      continue;
    }
    if (line[i] === '|') {
      colIdx++;
    }
  }
  return colIdx;
}

/** Detect if 1-indexed `cursorLine` is inside a valid GFM pipe table. */
export function findPipeTableAtLine(
  docText: string,
  cursorLine: number,
  cursorColOffset = 0
): PipeTableBlock | null {
  const lines = docText.split('\n');
  const idx = cursorLine - 1;
  if (idx < 0 || idx >= lines.length) return null;
  if (!isPipeTableLine(lines[idx])) return null;

  let start = idx;
  while (start > 0 && isPipeTableLine(lines[start - 1])) start--;
  let end = idx;
  while (end + 1 < lines.length && isPipeTableLine(lines[end + 1])) end++;

  // A valid GFM table has at least 2 lines, with line start+1 being the separator
  if (end - start < 1 || !isSeparatorLine(lines[start + 1])) {
    return null;
  }

  const headerCells = splitPipeRow(lines[start]);
  const sepCells = splitPipeRow(lines[start + 1]);
  let colCount = Math.max(headerCells.length, sepCells.length, 1);

  const bodyRows: string[][] = [];
  for (let r = start + 2; r <= end; r++) {
    const cells = splitPipeRow(lines[r]);
    if (cells.length > colCount) colCount = cells.length;
    bodyRows.push(cells);
  }

  const normalizeRow = (cells: string[]): string[] => {
    const out = cells.slice(0, colCount);
    while (out.length < colCount) out.push('');
    return out;
  };

  const alignments: TableAlign[] = [];
  for (let c = 0; c < colCount; c++) {
    alignments.push(parseAlign(sepCells[c] || '---'));
  }

  const rows = [normalizeRow(headerCells), ...bodyRows.map(normalizeRow)];
  const cursorRowKind: PipeTableBlock['cursorRowKind'] =
    idx === start ? 'header' : idx === start + 1 ? 'separator' : 'body';
  const cursorRowIndex = idx === start ? 0 : idx === start + 1 ? 0 : idx - start - 1;
  const cursorColIndex = Math.min(colCount - 1, Math.max(0, getColumnIndexAtOffset(lines[idx], cursorColOffset)));

  return {
    startLine: start + 1,
    endLine: end + 1,
    colCount,
    alignments,
    rows,
    cursorRowKind,
    cursorRowIndex,
    cursorColIndex,
  };
}

/** Format a PipeTableBlock cleanly with padded columns. */
export function serializePipeTable(rows: string[][], alignments: TableAlign[]): string[] {
  const colCount = Math.max(alignments.length, ...rows.map((r) => r.length), 1);
  const widths = new Array<number>(colCount).fill(3);
  for (const row of rows) {
    for (let c = 0; c < colCount; c++) {
      widths[c] = Math.max(widths[c], (row[c] || '').length);
    }
  }

  const formatRow = (row: string[]): string => {
    const cells: string[] = [];
    for (let c = 0; c < colCount; c++) {
      const val = row[c] || '';
      const pad = Math.max(0, widths[c] - val.length);
      const align = alignments[c] || 'left';
      if (align === 'right') {
        cells.push(`${' '.repeat(pad)}${val}`);
      } else if (align === 'center') {
        const leftPad = Math.floor(pad / 2);
        const rightPad = pad - leftPad;
        cells.push(`${' '.repeat(leftPad)}${val}${' '.repeat(rightPad)}`);
      } else {
        cells.push(`${val}${' '.repeat(pad)}`);
      }
    }
    return `| ${cells.join(' | ')} |`;
  };

  const sep = `| ${alignments
    .slice(0, colCount)
    .map((a, i) => formatSeparatorCell(a, widths[i]))
    .join(' | ')} |`;

  const out: string[] = [];
  if (rows.length > 0) out.push(formatRow(rows[0]));
  out.push(sep);
  for (let i = 1; i < rows.length; i++) {
    out.push(formatRow(rows[i]));
  }
  return out;
}

/** Compute the character range (within a serialized pipe line) of cell `colIdx`'s trimmed content. */
export function findCellRangeInLine(line: string, colIdx: number): { from: number; to: number } {
  let pipeCount = 0;
  let cellStart = 0;
  let cellEnd = line.length;

  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && i + 1 < line.length && line[i + 1] === '|') {
      i++;
      continue;
    }
    if (line[i] === '|') {
      if (pipeCount === colIdx) {
        cellStart = i + 1;
      } else if (pipeCount === colIdx + 1) {
        cellEnd = i;
        break;
      }
      pipeCount++;
    }
  }

  // Trim outer padding spaces so typing replaces cell content cleanly
  let from = cellStart;
  let to = cellEnd;
  while (from < to && line[from] === ' ') from++;
  while (to > from && line[to - 1] === ' ') to--;
  if (from === to && cellStart + 1 <= cellEnd) {
    // Empty cell: place caret right after leading single space
    from = Math.min(cellEnd, cellStart + 1);
    to = from;
  }
  return { from, to };
}

export type TableActionKind =
  | 'format'
  | 'add-row-below'
  | 'delete-row'
  | 'add-col-right'
  | 'delete-col'
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | 'tab-next'
  | 'tab-prev'
  | 'enter-next-row';

export interface TableEditResult {
  /** 1-indexed start/end lines in original doc to replace */
  startLine: number;
  endLine: number;
  replacementText: string;
  /** Target line (1-indexed) and character offsets inside that line to select */
  selectLine: number;
  selectFromCol: number;
  selectToCol: number;
}

export function applyPipeTableAction(
  table: PipeTableBlock,
  action: TableActionKind
): TableEditResult | null {
  const rows = table.rows.map((r) => [...r]);
  const alignments = [...table.alignments];
  let targetRow = table.cursorRowIndex; // index into `rows`
  let targetCol = table.cursorColIndex;

  if (action === 'add-row-below') {
    const insertAt = table.cursorRowKind === 'header' || table.cursorRowKind === 'separator' ? 1 : targetRow + 1;
    rows.splice(insertAt, 0, new Array<string>(table.colCount).fill(''));
    targetRow = insertAt;
    targetCol = 0;
  } else if (action === 'delete-row') {
    if (rows.length <= 1 || table.cursorRowKind !== 'body') return null;
    rows.splice(targetRow, 1);
    targetRow = Math.min(targetRow, rows.length - 1);
  } else if (action === 'add-col-right') {
    const insertAt = targetCol + 1;
    alignments.splice(insertAt, 0, 'left');
    for (let r = 0; r < rows.length; r++) {
      rows[r].splice(insertAt, 0, r === 0 ? 'Column' : '');
    }
    targetCol = insertAt;
  } else if (action === 'delete-col') {
    if (alignments.length <= 1) return null;
    alignments.splice(targetCol, 1);
    for (const r of rows) {
      r.splice(targetCol, 1);
    }
    targetCol = Math.min(targetCol, alignments.length - 1);
  } else if (action === 'align-left' || action === 'align-center' || action === 'align-right') {
    alignments[targetCol] =
      action === 'align-center' ? 'center' : action === 'align-right' ? 'right' : 'left';
  } else if (action === 'tab-next') {
    if (table.cursorRowKind === 'separator') {
      if (rows.length < 2) rows.push(new Array<string>(alignments.length).fill(''));
      targetRow = 1;
      targetCol = 0;
    } else if (targetCol + 1 < alignments.length) {
      targetCol++;
    } else if (targetRow + 1 < rows.length) {
      targetRow++;
      targetCol = 0;
    } else {
      // Auto-append a fresh row on Tab from the very last cell!
      rows.push(new Array<string>(alignments.length).fill(''));
      targetRow = rows.length - 1;
      targetCol = 0;
    }
  } else if (action === 'enter-next-row') {
    if (table.cursorRowKind === 'header' || table.cursorRowKind === 'separator') {
      if (rows.length < 2) rows.push(new Array<string>(alignments.length).fill(''));
      targetRow = 1;
    } else if (targetRow + 1 < rows.length) {
      targetRow++;
    } else {
      rows.push(new Array<string>(alignments.length).fill(''));
      targetRow = rows.length - 1;
    }
  } else if (action === 'tab-prev') {
    if (table.cursorRowKind === 'separator') {
      targetRow = 0;
      targetCol = alignments.length - 1;
    } else if (targetCol > 0) {
      targetCol--;
    } else if (targetRow > 0) {
      targetRow--;
      targetCol = alignments.length - 1;
    }
  }

  const formattedLines = serializePipeTable(rows, alignments);
  // Map rows index -> line index in formattedLines (0 -> 0, >=1 -> index+1 because separator is at 1)
  const lineOffset = targetRow === 0 ? 0 : targetRow + 1;
  const targetLineStr = formattedLines[Math.min(lineOffset, formattedLines.length - 1)] || '';
  const { from, to } = findCellRangeInLine(targetLineStr, targetCol);

  return {
    startLine: table.startLine,
    endLine: table.endLine,
    replacementText: formattedLines.join('\n'),
    selectLine: table.startLine + lineOffset,
    selectFromCol: from,
    selectToCol: to,
  };
}

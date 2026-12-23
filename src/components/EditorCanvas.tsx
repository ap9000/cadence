import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bold,
  Check,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  MessageSquareText,
  Minus,
  Quote,
  Scissors,
  Sparkles,
  Strikethrough,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AppPreferences,
  AuthorshipSpan,
  DiffProposal,
  DocKind,
  EditorialActionId,
  StyleIssue,
} from '../types';
import { classifyWord } from '../services/styleEngine';
import { computeWordDiff } from '../services/diffEngine';
import {
  applyFormatAction,
  computeMinimalDiff,
  handleSmartEnter,
  handleSmartListTab,
  handleSmartWrapKey,
  type FormatActionId,
  type FormatEditResult,
} from '../services/formatEngine';

interface SelectionRange {
  start: number;
  end: number;
  text: string;
}

interface EditorCanvasProps {
  content: string;
  docKind: DocKind;
  prefs: AppPreferences;
  showFormatBar: boolean;
  styleIssues: StyleIssue[];
  authorshipSpans: AuthorshipSpan[];
  pendingDiff: DiffProposal | null;
  aiBusy: boolean;
  jumpToLineRequest: { line: number; seq: number } | null;
  onChange: (next: string) => void;
  onSelectionChange: (sel: SelectionRange) => void;
  onTypingActivity: () => void;
  onTriggerEditorial: (action: EditorialActionId) => void;
  onAcceptDiff: () => void;
  onRejectDiff: () => void;
  onCloseFormatBar: () => void;
}

const SCENE_HEADING_RE = /^(INT\.|EXT\.|EST\.|INT\.\/EXT\.|I\/E\.)/i;
const TRANSITION_RE = /^([A-Z0-9\s]+TO:|FADE IN:|FADE OUT\.|CUT TO BLACK\.)$/;
const AV_CUE_RE = /^\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD)\s*:?.*\]$/i;

// Matches inline Markdown constructs while preserving exact character count & offsets
const INLINE_MD_RE =
  /(\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\)|(?<!\*)\*(?:[^*\s]|[^*\s][^*\n]*?[^*\s])\*(?!\*)|(?<![A-Za-z0-9_])_(?:[^_\s]|[^_\s][^_\n]*?[^_\s])_(?![A-Za-z0-9_]))/g;

function getSentenceBounds(text: string, cursor: number): [number, number] {
  let start = cursor;
  while (start > 0) {
    const ch = text[start - 1];
    if (ch === '\n' || ch === '.' || ch === '!' || ch === '?') break;
    start--;
  }
  while (start < cursor && /\s/.test(text[start])) start++;

  let end = cursor;
  while (end < text.length) {
    const ch = text[end];
    if (ch === '\n') break;
    if (ch === '.' || ch === '!' || ch === '?') {
      end++;
      break;
    }
    end++;
  }
  return [start, end];
}

function getParagraphBounds(lines: string[], cursorLineIdx: number): [number, number] {
  let start = cursorLineIdx;
  while (start > 0 && lines[start - 1].trim() !== '') start--;
  let end = cursorLineIdx;
  while (end < lines.length - 1 && lines[end + 1].trim() !== '') end++;
  return [start, end];
}

export function EditorCanvas({
  content,
  docKind,
  prefs,
  showFormatBar,
  styleIssues,
  authorshipSpans,
  pendingDiff,
  aiBusy,
  jumpToLineRequest,
  onChange,
  onSelectionChange,
  onTypingActivity,
  onTriggerEditorial,
  onAcceptDiff,
  onRejectDiff,
  onCloseFormatBar,
}: EditorCanvasProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [cursorPos, setCursorPos] = useState(0);
  const [selection, setSelection] = useState<SelectionRange>({ start: 0, end: 0, text: '' });

  const lines = useMemo(() => content.split('\n'), [content]);

  // Compute 0-indexed line for each character offset and line start offsets
  const lineStarts = useMemo(() => {
    const starts: number[] = [];
    let offset = 0;
    for (const line of lines) {
      starts.push(offset);
      offset += line.length + 1;
    }
    return starts;
  }, [lines]);

  const cursorLineIdx = useMemo(() => {
    let idx = 0;
    for (let i = 0; i < lineStarts.length; i++) {
      if (lineStarts[i] <= cursorPos) idx = i;
      else break;
    }
    return idx;
  }, [lineStarts, cursorPos]);

  const activeParagraph = useMemo(
    () => getParagraphBounds(lines, cursorLineIdx),
    [lines, cursorLineIdx]
  );

  const activeSentence = useMemo(
    () => getSentenceBounds(content, cursorPos),
    [content, cursorPos]
  );

  // Set of 1-indexed lines with AI authorship gutter marks
  const aiAuthoredLines = useMemo(() => {
    const set = new Set<number>();
    if (!prefs.showAuthorship) return set;
    for (const span of authorshipSpans) {
      for (let l = span.startLine; l <= span.endLine; l++) {
        set.add(l);
      }
    }
    return set;
  }, [authorshipSpans, prefs.showAuthorship]);

  // Map style issues by 1-indexed line for fast highlight rendering
  const issuesByLine = useMemo(() => {
    const map = new Map<number, StyleIssue[]>();
    if (!prefs.styleCheck) return map;
    for (const iss of styleIssues) {
      const list = map.get(iss.line) || [];
      list.push(iss);
      map.set(iss.line, list);
    }
    return map;
  }, [styleIssues, prefs.styleCheck]);

  // Handle jump-to-line from Outline or Style Check clicks
  useEffect(() => {
    if (!jumpToLineRequest || !textareaRef.current || !scrollRef.current) return;
    const targetIdx = Math.max(0, Math.min(lines.length - 1, jumpToLineRequest.line - 1));
    const offset = lineStarts[targetIdx] ?? 0;
    const ta = textareaRef.current;
    ta.focus();
    ta.setSelectionRange(offset, offset);
    setCursorPos(offset);

    const lineHeightPx = prefs.fontSize * 1.82;
    const targetY = Math.max(0, targetIdx * lineHeightPx - scrollRef.current.clientHeight * 0.3);
    scrollRef.current.scrollTo({ top: targetY, behavior: 'smooth' });
  }, [jumpToLineRequest, lineStarts, lines.length, prefs.fontSize]);

  // Typewriter Scroll: keep active line smoothly centered
  const syncTypewriterScroll = useCallback(
    (pos: number) => {
      if (!prefs.typewriterScroll || !scrollRef.current) return;
      let lIdx = 0;
      for (let i = 0; i < lineStarts.length; i++) {
        if (lineStarts[i] <= pos) lIdx = i;
        else break;
      }
      const lineHeightPx = prefs.fontSize * 1.82;
      const desiredTop = Math.max(0, lIdx * lineHeightPx - scrollRef.current.clientHeight * 0.36);
      scrollRef.current.scrollTo({ top: desiredTop, behavior: 'smooth' });
    },
    [prefs.typewriterScroll, prefs.fontSize, lineStarts]
  );

  const syncSelection = useCallback(
    (ta: HTMLTextAreaElement) => {
      const start = ta.selectionStart ?? 0;
      const end = ta.selectionEnd ?? 0;
      setCursorPos(start);
      const nextSel: SelectionRange = {
        start,
        end,
        text: end > start ? ta.value.slice(start, end) : '',
      };
      setSelection(nextSel);
      onSelectionChange(nextSel);
    },
    [onSelectionChange]
  );

  /**
   * Applies a programmatic edit while preserving native Cmd+Z undo whenever possible
   * and cleanly restoring the caret/selection range.
   */
  const commitFormatEdit = useCallback(
    (result: FormatEditResult) => {
      const ta = textareaRef.current;
      if (!ta) {
        onChange(result.value);
        return;
      }

      const prevValue = ta.value;
      if (result.value === prevValue) {
        ta.focus();
        ta.setSelectionRange(result.selStart, result.selEnd);
        syncSelection(ta);
        return;
      }

      const diff = computeMinimalDiff(prevValue, result.value);
      ta.focus();
      ta.setSelectionRange(diff.start, diff.end);

      let appliedViaExecCommand = false;
      try {
        if (typeof document.execCommand === 'function') {
          appliedViaExecCommand = document.execCommand('insertText', false, diff.insert);
        }
      } catch {
        appliedViaExecCommand = false;
      }

      if (!appliedViaExecCommand || ta.value !== result.value) {
        onChange(result.value);
      }

      const nextSel: SelectionRange = {
        start: result.selStart,
        end: result.selEnd,
        text: result.selEnd > result.selStart ? result.value.slice(result.selStart, result.selEnd) : '',
      };
      setCursorPos(result.selStart);
      setSelection(nextSel);
      onSelectionChange(nextSel);

      requestAnimationFrame(() => {
        if (!textareaRef.current) return;
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(result.selStart, result.selEnd);
        syncTypewriterScroll(result.selStart);
      });
    },
    [onChange, onSelectionChange, syncSelection, syncTypewriterScroll]
  );

  const handleFormatAction = useCallback(
    (action: FormatActionId) => {
      const ta = textareaRef.current;
      const value = ta ? ta.value : content;
      const s = ta ? (ta.selectionStart ?? selection.start) : selection.start;
      const e = ta ? (ta.selectionEnd ?? selection.end) : selection.end;
      const result = applyFormatAction(action, value, s, e, docKind);
      commitFormatEdit(result);
    },
    [content, selection.start, selection.end, docKind, commitFormatEdit]
  );

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    const s = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    const mod = e.metaKey || e.ctrlKey;

    if (mod) {
      const key = e.key.toLowerCase();
      if (key === 'b' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleFormatAction('bold');
        return;
      }
      if (key === 'i' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleFormatAction('italic');
        return;
      }
      if (key === 'k' && (e.shiftKey || s !== end)) {
        // Cmd+K with selected text (or Shift+Cmd+K anytime) inserts a Markdown link
        e.preventDefault();
        e.stopPropagation();
        handleFormatAction('link');
        return;
      }
      if ((key === 'x' && e.shiftKey) || (key === 'u' && e.altKey)) {
        e.preventDefault();
        handleFormatAction('strike');
        return;
      }
      if (key === 'e' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleFormatAction('code');
        return;
      }
      if (e.key === '1' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleFormatAction(docKind === 'fountain' ? 'ft-scene' : 'h1');
        return;
      }
      if (e.key === '2' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleFormatAction(docKind === 'fountain' ? 'ft-character' : 'h2');
        return;
      }
      if (e.key === '3' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleFormatAction(docKind === 'fountain' ? 'ft-parenthetical' : 'h3');
        return;
      }
      if (e.shiftKey && (e.key === '8' || e.key === '*')) {
        e.preventDefault();
        handleFormatAction('bullet-list');
        return;
      }
      if (e.shiftKey && (e.key === '7' || e.key === '&')) {
        e.preventDefault();
        handleFormatAction('numbered-list');
        return;
      }
      if (e.shiftKey && (e.key === '.' || e.key === '>')) {
        e.preventDefault();
        handleFormatAction('quote');
        return;
      }
      return;
    }

    // Smart Enter for lists & blockquotes
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      const smartEnter = handleSmartEnter(ta.value, s, end);
      if (smartEnter) {
        e.preventDefault();
        commitFormatEdit(smartEnter);
        return;
      }
    }

    // Tab / Shift+Tab for list indentation
    if (e.key === 'Tab') {
      const smartTab = handleSmartListTab(ta.value, s, end, e.shiftKey);
      if (smartTab) {
        e.preventDefault();
        commitFormatEdit(smartTab);
        return;
      }
    }

    // Smart pair-wrapping when text is selected
    if (!e.altKey && s !== end && e.key.length === 1) {
      const wrapped = handleSmartWrapKey(e.key, ta.value, s, end);
      if (wrapped) {
        e.preventDefault();
        commitFormatEdit(wrapped);
      }
    }
  };

  const diffSegments = useMemo(() => {
    if (!pendingDiff) return [];
    return computeWordDiff(pendingDiff.originalText, pendingDiff.proposedText);
  }, [pendingDiff]);

  const renderWordTokens = (
    text: string,
    startOffset: number,
    lineIssues: StyleIssue[],
    keyPrefix: string
  ) => {
    const parts = text.split(/(\s+|[.,!?;:()[\]"'—–]+)/);
    let cursor = startOffset;

    return parts.map((part, idx) => {
      const partStart = cursor;
      const partEnd = cursor + part.length;
      cursor = partEnd;
      if (!part) return null;

      const isOutsideSentence =
        prefs.focusMode === 'sentence' &&
        (partEnd <= activeSentence[0] || partStart >= activeSentence[1]);

      const hasStyleIssue =
        prefs.styleCheck &&
        lineIssues.some((iss) => partStart < iss.endOffset && partEnd > iss.startOffset);

      let synClass = '';
      if (prefs.syntaxHighlight && /^[A-Za-z']+$/.test(part)) {
        const cls = classifyWord(part);
        if (cls !== 'plain') synClass = `syn-${cls}`;
      }

      const classes = [
        isOutsideSentence ? 'focus-dim' : '',
        synClass,
        hasStyleIssue ? 'syn-issue' : '',
      ]
        .filter(Boolean)
        .join(' ');

      return classes ? (
        <span key={`${keyPrefix}-${idx}`} className={classes}>
          {part}
        </span>
      ) : (
        <span key={`${keyPrefix}-${idx}`}>{part}</span>
      );
    });
  };

  const renderStyledTokens = (text: string, lineStartOffset: number, lineIssues: StyleIssue[]) => {
    if (!text) return '\u200b';

    // Gently dim Markdown structural prefixes (#, ##, >, -, 1.) with identical character advance width
    let prefixNode: React.ReactNode = null;
    let bodyText = text;
    let bodyOffset = lineStartOffset;

    if (docKind === 'markdown' || docKind === 'av') {
      const prefixMatch = text.match(/^(\s*(?:#{1,4}\s+|>\s?|[-*+]\s+|\d+\.\s+))/);
      if (prefixMatch) {
        const prefix = prefixMatch[1];
        prefixNode = <span className="ed-md-marker">{prefix}</span>;
        bodyText = text.slice(prefix.length);
        bodyOffset = lineStartOffset + prefix.length;
      }
    }

    // Parse inline Markdown constructs (**bold**, *italic*, ~~strike~~, `code`, [text](url))
    // while keeping 100% identical character advance width so caret alignment stays exact.
    const nodes: React.ReactNode[] = [];
    let lastIdx = 0;
    let segIdx = 0;

    for (const match of bodyText.matchAll(INLINE_MD_RE)) {
      const mStart = match.index ?? 0;
      const token = match[0];

      if (mStart > lastIdx) {
        const plain = bodyText.slice(lastIdx, mStart);
        nodes.push(
          <span key={`p-${segIdx++}`}>
            {renderWordTokens(plain, bodyOffset + lastIdx, lineIssues, `pw-${segIdx}`)}
          </span>
        );
      }

      const tokenOffset = bodyOffset + mStart;
      if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
        const inner = token.slice(2, -2);
        nodes.push(
          <span key={`b-${segIdx++}`}>
            <span className="ed-md-marker">**</span>
            <span className="ed-inline-bold">
              {renderWordTokens(inner, tokenOffset + 2, lineIssues, `bw-${segIdx}`)}
            </span>
            <span className="ed-md-marker">**</span>
          </span>
        );
      } else if (token.startsWith('~~') && token.endsWith('~~') && token.length > 4) {
        const inner = token.slice(2, -2);
        nodes.push(
          <span key={`s-${segIdx++}`}>
            <span className="ed-md-marker">~~</span>
            <span className="ed-inline-strike">
              {renderWordTokens(inner, tokenOffset + 2, lineIssues, `sw-${segIdx}`)}
            </span>
            <span className="ed-md-marker">~~</span>
          </span>
        );
      } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
        const inner = token.slice(1, -1);
        nodes.push(
          <span key={`c-${segIdx++}`} className="ed-inline-code">
            <span className="ed-md-marker">`</span>
            {renderWordTokens(inner, tokenOffset + 1, lineIssues, `cw-${segIdx}`)}
            <span className="ed-md-marker">`</span>
          </span>
        );
      } else if (token.startsWith('[')) {
        const linkParts = token.match(/^(\[)([^\]\n]+)(\]\()([^)\n]+)(\))$/);
        if (linkParts) {
          const [, openBr, label, mid, url, closeParen] = linkParts;
          nodes.push(
            <span key={`l-${segIdx++}`}>
              <span className="ed-md-marker">{openBr}</span>
              <span className="ed-inline-link-text">
                {renderWordTokens(label, tokenOffset + 1, lineIssues, `lw-${segIdx}`)}
              </span>
              <span className="ed-md-marker">
                {mid}
                {url}
                {closeParen}
              </span>
            </span>
          );
        } else {
          nodes.push(
            <span key={`lp-${segIdx++}`}>
              {renderWordTokens(token, tokenOffset, lineIssues, `lpw-${segIdx}`)}
            </span>
          );
        }
      } else if (
        (token.startsWith('*') && token.endsWith('*')) ||
        (token.startsWith('_') && token.endsWith('_'))
      ) {
        const delim = token[0];
        const inner = token.slice(1, -1);
        nodes.push(
          <span key={`i-${segIdx++}`}>
            <span className="ed-md-marker">{delim}</span>
            <span className="ed-inline-italic">
              {renderWordTokens(inner, tokenOffset + 1, lineIssues, `iw-${segIdx}`)}
            </span>
            <span className="ed-md-marker">{delim}</span>
          </span>
        );
      }

      lastIdx = mStart + token.length;
    }

    if (lastIdx < bodyText.length) {
      const tail = bodyText.slice(lastIdx);
      nodes.push(
        <span key={`t-${segIdx++}`}>
          {renderWordTokens(tail, bodyOffset + lastIdx, lineIssues, `tw-${segIdx}`)}
        </span>
      );
    }

    return (
      <>
        {prefixNode}
        {nodes}
      </>
    );
  };

  const getSemanticLineClass = (line: string, idx: number): string => {
    const trimmed = line.trim();
    if (!trimmed) return '';
    if (docKind === 'markdown') {
      if (/^#{1,4}\s+/.test(trimmed)) return 'ed-md-heading';
      if (trimmed.startsWith('>')) return 'ed-md-quote';
      if (/^---+$/.test(trimmed)) return 'ed-md-divider';
      return '';
    }
    if (docKind === 'av') {
      if (/^#{1,4}\s+/.test(trimmed)) return 'ed-md-heading';
      if (AV_CUE_RE.test(trimmed)) return 'ed-av-cue';
      return '';
    }
    // Fountain
    if (/^(Title|Credit|Author|Authors|Draft date|Date|Contact):/i.test(trimmed)) return 'ed-ft-meta';
    if (SCENE_HEADING_RE.test(trimmed) || (trimmed.startsWith('.') && trimmed.length > 1)) {
      return 'ed-ft-scene';
    }
    if (TRANSITION_RE.test(trimmed) || (trimmed.startsWith('>') && !trimmed.endsWith('<'))) {
      return 'ed-ft-trans';
    }
    const prevBlank = idx === 0 || lines[idx - 1].trim() === '';
    const nextNonBlank = idx + 1 < lines.length && lines[idx + 1].trim() !== '';
    if (
      prevBlank &&
      nextNonBlank &&
      trimmed.length <= 40 &&
      /[A-Z]/.test(trimmed) &&
      trimmed === trimmed.toUpperCase()
    ) {
      return 'ed-ft-char';
    }
    return '';
  };

  const typographyClass = `editor-typography font-${prefs.font} kind-${docKind}`;
  const hasSelection = selection.text.trim().length > 0;
  const hasEditorialSelection = selection.text.trim().length > 6;

  // Prevent toolbar clicks from blurring textarea or dropping text selection
  const keepEditorFocus = (e: React.MouseEvent) => e.preventDefault();

  return (
    <main className="editor-pane" aria-label="Writing Canvas">
      <div
        ref={scrollRef}
        className="editor-scroll"
        style={{ ['--editor-font-size' as string]: `${prefs.fontSize}px` }}
      >
        <div className="editor-measure">
          <div className="editor-layer-wrap">
            {/* Mirror Backdrop: Focus Mode, Inline Markdown, Syntax Highlighting, Style Check, Authorship Gutter */}
            <div className={`editor-backdrop ${typographyClass}`} aria-hidden="true">
              {lines.map((line, idx) => {
                const lineNum = idx + 1;
                const isDimmedParagraph =
                  prefs.focusMode === 'paragraph' &&
                  (idx < activeParagraph[0] || idx > activeParagraph[1]);
                const isDimmedSentenceLine =
                  prefs.focusMode === 'sentence' &&
                  (lineStarts[idx] + line.length < activeSentence[0] ||
                    lineStarts[idx] > activeSentence[1]);
                const isAiLine = aiAuthoredLines.has(lineNum);
                const semanticCls = getSemanticLineClass(line, idx);
                const lineIssues = issuesByLine.get(lineNum) || [];

                return (
                  <div
                    key={idx}
                    className={[
                      'ed-line',
                      isDimmedParagraph || isDimmedSentenceLine ? 'is-dimmed' : '',
                      isAiLine ? 'has-ai-authorship' : '',
                      semanticCls,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    {renderStyledTokens(line, lineStarts[idx], lineIssues)}
                  </div>
                );
              })}
            </div>

            {/* Interactive Plain-Text Textarea */}
            <textarea
              id="cadence-editor"
              ref={textareaRef}
              className={`editor-textarea ${typographyClass}`}
              value={content}
              spellCheck={true}
              placeholder={
                docKind === 'fountain'
                  ? 'FADE IN:\n\nINT. ROOM - NIGHT\n\nStart writing your scene…'
                  : docKind === 'av'
                    ? '# Script Title\n\n## 01 — Hook\n\n[VISUAL: Describe the opening shot]\n\nWrite what you will say out loud…'
                    : 'Start writing…'
              }
              onKeyDown={handleEditorKeyDown}
              onChange={(e) => {
                onChange(e.target.value);
                onTypingActivity();
                syncSelection(e.target);
                syncTypewriterScroll(e.target.selectionStart ?? 0);
              }}
              onSelect={(e) => syncSelection(e.currentTarget)}
              onKeyUp={(e) => {
                syncSelection(e.currentTarget);
                if (prefs.typewriterScroll) {
                  syncTypewriterScroll(e.currentTarget.selectionStart ?? 0);
                }
              }}
              onClick={(e) => syncSelection(e.currentTarget)}
            />
          </div>
        </div>

        {/* Inline Diff Review Card (Never silently overwrites your prose) */}
        {pendingDiff && (
          <div className="diff-card" id="inline-diff-card" role="region" aria-label="AI Edit Proposal">
            <div className="diff-header">
              <div className="diff-header-meta">
                <span className="diff-badge">{pendingDiff.label}</span>
                <span>
                  {pendingDiff.provider} · {pendingDiff.model}
                </span>
              </div>
              <button className="mini-action" onClick={onRejectDiff} aria-label="Dismiss proposal">
                <X size={14} />
              </button>
            </div>

            <div className="diff-body">
              {diffSegments.map((seg, i) => {
                if (seg.type === 'del') {
                  return (
                    <span key={i} className="diff-seg-del">
                      {seg.text}
                    </span>
                  );
                }
                if (seg.type === 'add') {
                  return (
                    <span key={i} className="diff-seg-add">
                      {seg.text}
                    </span>
                  );
                }
                return <span key={i}>{seg.text}</span>;
              })}
            </div>

            {pendingDiff.rationale && (
              <div className="diff-rationale">Editor’s note: {pendingDiff.rationale}</div>
            )}

            <div className="diff-footer">
              <span className="diff-footer-note">
                Accepted lines are marked in your local authorship gutter (raw file stays pure).
              </span>
              <div className="diff-actions">
                <button id="btn-reject-diff" className="secondary-btn" onClick={onRejectDiff}>
                  <X size={13} />
                  <span>Discard</span>
                </button>
                <button id="btn-accept-diff" className="primary-btn" onClick={onAcceptDiff}>
                  <Check size={13} />
                  <span>Accept Edit</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Unified Floating Selection Bar (Formatting + AI Editorial Actions) */}
        {hasSelection && !pendingDiff && (
          <div className="selection-pill" id="selection-toolbar" role="toolbar" aria-label="Selection formatting and editorial actions">
            <div className="pill-format-group">
              <button
                className="pill-icon-btn"
                onMouseDown={keepEditorFocus}
                onClick={() => handleFormatAction('bold')}
                title="Bold (⌘B)"
                aria-label="Bold"
              >
                <Bold size={13} strokeWidth={2} />
              </button>
              <button
                className="pill-icon-btn"
                onMouseDown={keepEditorFocus}
                onClick={() => handleFormatAction('italic')}
                title="Italic (⌘I)"
                aria-label="Italic"
              >
                <Italic size={13} strokeWidth={1.8} />
              </button>
              <button
                className="pill-icon-btn"
                onMouseDown={keepEditorFocus}
                onClick={() => handleFormatAction('strike')}
                title="Strikethrough (⇧⌘X)"
                aria-label="Strikethrough"
              >
                <Strikethrough size={13} strokeWidth={1.7} />
              </button>
              {docKind !== 'fountain' && (
                <>
                  <button
                    className="pill-icon-btn"
                    onMouseDown={keepEditorFocus}
                    onClick={() => handleFormatAction('link')}
                    title="Link (⌘K)"
                    aria-label="Insert Link"
                  >
                    <Link2 size={13} strokeWidth={1.7} />
                  </button>
                  <button
                    className="pill-icon-btn"
                    onMouseDown={keepEditorFocus}
                    onClick={() => handleFormatAction('h2')}
                    title="Heading (⌘2)"
                    aria-label="Heading"
                  >
                    <Heading2 size={13} strokeWidth={1.7} />
                  </button>
                  <button
                    className="pill-icon-btn"
                    onMouseDown={keepEditorFocus}
                    onClick={() => handleFormatAction('quote')}
                    title="Quote (⇧⌘.)"
                    aria-label="Quote"
                  >
                    <Quote size={12.5} strokeWidth={1.7} />
                  </button>
                </>
              )}
              {docKind === 'fountain' && (
                <>
                  <button
                    className="pill-action"
                    onMouseDown={keepEditorFocus}
                    onClick={() => handleFormatAction('ft-scene')}
                    title="Scene Heading (⌘1)"
                  >
                    <span>INT.</span>
                  </button>
                  <button
                    className="pill-action"
                    onMouseDown={keepEditorFocus}
                    onClick={() => handleFormatAction('ft-character')}
                    title="Character Cue (⌘2)"
                  >
                    <span>CHAR</span>
                  </button>
                </>
              )}
            </div>

            {hasEditorialSelection && (
              <>
                <span className="pill-divider" />
                <button
                  className="pill-action is-primary"
                  disabled={aiBusy}
                  onClick={() => onTriggerEditorial('match-voice')}
                >
                  <Sparkles size={12} />
                  <span>Match Voice</span>
                </button>
                <button
                  className="pill-action"
                  disabled={aiBusy}
                  onClick={() => onTriggerEditorial('tighten')}
                >
                  <Scissors size={12} />
                  <span>Tighten</span>
                </button>
                <button
                  className="pill-action"
                  disabled={aiBusy}
                  onClick={() =>
                    onTriggerEditorial(docKind === 'av' ? 'spoken-flow' : 'punch-dialogue')
                  }
                >
                  <Volume2 size={12} />
                  <span>{docKind === 'av' ? 'Spoken' : 'Punch'}</span>
                </button>
                <button
                  className="pill-action"
                  disabled={aiBusy}
                  onClick={() => onTriggerEditorial('critique')}
                >
                  <MessageSquareText size={12} />
                  <span>Critique</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Optional Mode-Aware Bottom BIU Formatting Strip (Hidden by default on Mac, shown on Mobile) */}
      {showFormatBar && !pendingDiff && (
        <div className="format-strip chrome-fade" id="format-strip" role="toolbar" aria-label="Text formatting">
          <div className="format-strip-scroll">
            {docKind === 'markdown' && (
              <>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('h1')} title="Heading 1 (⌘1)">
                  <Heading1 size={13.5} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('h2')} title="Heading 2 (⌘2)">
                  <Heading2 size={13.5} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('h3')} title="Heading 3 (⌘3)">
                  <Heading3 size={13.5} strokeWidth={1.7} />
                </button>

                <span className="fmt-sep" />

                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('bold')} title="Bold (⌘B)">
                  <Bold size={13} strokeWidth={2} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('italic')} title="Italic (⌘I)">
                  <Italic size={13} strokeWidth={1.8} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('strike')} title="Strikethrough (⇧⌘X)">
                  <Strikethrough size={13} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('code')} title="Inline Code (⌘E)">
                  <Code size={13} strokeWidth={1.7} />
                </button>

                <span className="fmt-sep" />

                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('quote')} title="Blockquote (⇧⌘.)">
                  <Quote size={12.5} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('bullet-list')} title="Bullet List (⇧⌘8)">
                  <List size={13.5} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('numbered-list')} title="Numbered List (⇧⌘7)">
                  <ListOrdered size={13.5} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('link')} title="Link (⌘K on selection or ⇧⌘K)">
                  <Link2 size={13} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('divider')} title="Horizontal Rule">
                  <Minus size={13} strokeWidth={1.7} />
                </button>
              </>
            )}

            {docKind === 'fountain' && (
              <>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('ft-scene')} title="Scene Heading (⌘1)">
                  INT./EXT.
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('ft-character')} title="Character Cue (⌘2)">
                  Character
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('ft-parenthetical')} title="Parenthetical (⌘3)">
                  (Paren)
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('ft-transition')} title="Transition">
                  CUT TO:
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('ft-note')} title="Script Note [[...]]">
                  [[Note]]
                </button>

                <span className="fmt-sep" />

                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('bold')} title="Bold (⌘B)">
                  <Bold size={13} strokeWidth={2} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('italic')} title="Italic (⌘I)">
                  <Italic size={13} strokeWidth={1.8} />
                </button>
              </>
            )}

            {docKind === 'av' && (
              <>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('av-beat')} title="New Beat Section">
                  ## Beat
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('av-visual')} title="Insert Visual Cue">
                  [VISUAL]
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('av-broll')} title="Insert B-Roll Cue">
                  [B-ROLL]
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('av-sfx')} title="Insert Sound Effect Cue">
                  [SFX]
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('av-gfx')} title="Insert Graphic Cue">
                  [GFX]
                </button>

                <span className="fmt-sep" />

                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('bold')} title="Bold (⌘B)">
                  <Bold size={13} strokeWidth={2} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('italic')} title="Italic (⌘I)">
                  <Italic size={13} strokeWidth={1.8} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => handleFormatAction('bullet-list')} title="Bullet List (⇧⌘8)">
                  <List size={13.5} strokeWidth={1.7} />
                </button>
              </>
            )}
          </div>

          <button
            className="fmt-close-btn"
            onMouseDown={keepEditorFocus}
            onClick={onCloseFormatBar}
            title="Hide Formatting Bar (⇧⌘F)"
            aria-label="Hide Formatting Bar"
          >
            <X size={12.5} />
          </button>
        </div>
      )}
    </main>
  );
}

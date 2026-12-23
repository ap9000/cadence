import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, MessageSquareText, Scissors, Sparkles, Volume2, X } from 'lucide-react';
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

interface SelectionRange {
  start: number;
  end: number;
  text: string;
}

interface EditorCanvasProps {
  content: string;
  docKind: DocKind;
  prefs: AppPreferences;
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
}

const SCENE_HEADING_RE = /^(INT\.|EXT\.|EST\.|INT\.\/EXT\.|I\/E\.)/i;
const TRANSITION_RE = /^([A-Z0-9\s]+TO:|FADE IN:|FADE OUT\.|CUT TO BLACK\.)$/;
const AV_CUE_RE = /^\[(VISUAL|B-ROLL|SFX|GFX|MUSIC|CUT|SHOT|ON SCREEN|LOWER THIRD)\s*:?.*\]$/i;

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
  const syncTypewriterScroll = (pos: number) => {
    if (!prefs.typewriterScroll || !scrollRef.current) return;
    let lIdx = 0;
    for (let i = 0; i < lineStarts.length; i++) {
      if (lineStarts[i] <= pos) lIdx = i;
      else break;
    }
    const lineHeightPx = prefs.fontSize * 1.82;
    const desiredTop = Math.max(0, lIdx * lineHeightPx - scrollRef.current.clientHeight * 0.36);
    scrollRef.current.scrollTo({ top: desiredTop, behavior: 'smooth' });
  };

  const syncSelection = (ta: HTMLTextAreaElement) => {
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
  };

  const diffSegments = useMemo(() => {
    if (!pendingDiff) return [];
    return computeWordDiff(pendingDiff.originalText, pendingDiff.proposedText);
  }, [pendingDiff]);

  const renderStyledTokens = (text: string, lineStartOffset: number, lineIssues: StyleIssue[]) => {
    if (!text) return '\u200b';

    // Gently dim Markdown structural prefixes (#, ##, >, -) with identical character advance width
    let prefixNode: React.ReactNode = null;
    let bodyText = text;
    let bodyOffset = lineStartOffset;

    if (docKind === 'markdown' || docKind === 'av') {
      const prefixMatch = text.match(/^(#{1,4}\s+|>\s?|[-*+]\s+)/);
      if (prefixMatch) {
        const prefix = prefixMatch[1];
        prefixNode = <span className="ed-md-marker">{prefix}</span>;
        bodyText = text.slice(prefix.length);
        bodyOffset = lineStartOffset + prefix.length;
      }
    }

    // Split by words and punctuation/whitespace while preserving exact characters
    const parts = bodyText.split(/(\s+|[.,!?;:()[\]"'—–]+)/);
    let cursor = bodyOffset;

    const bodyNodes = parts.map((part, idx) => {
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
        <span key={idx} className={classes}>
          {part}
        </span>
      ) : (
        <span key={idx}>{part}</span>
      );
    });

    return (
      <>
        {prefixNode}
        {bodyNodes}
      </>
    );
  };

  const getSemanticLineClass = (line: string, idx: number): string => {
    const trimmed = line.trim();
    if (!trimmed) return '';
    if (docKind === 'markdown') {
      if (/^#{1,4}\s+/.test(trimmed)) return 'ed-md-heading';
      if (trimmed.startsWith('>')) return 'ed-md-quote';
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

  return (
    <main className="editor-pane" aria-label="Writing Canvas">
      <div
        ref={scrollRef}
        className="editor-scroll"
        style={{ ['--editor-font-size' as string]: `${prefs.fontSize}px` }}
      >
        <div className="editor-measure">
          <div className="editor-layer-wrap">
            {/* Mirror Backdrop: Focus Mode, Syntax Highlighting, Style Check, Authorship Gutter */}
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

        {/* Quiet Floating Selection Action Pill */}
        {selection.text.trim().length > 6 && !pendingDiff && (
          <div className="selection-pill" role="toolbar" aria-label="Selection editorial actions">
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
              <span>{docKind === 'av' ? 'Spoken Flow' : 'Punch Dialogue'}</span>
            </button>
            <button
              className="pill-action"
              disabled={aiBusy}
              onClick={() => onTriggerEditorial('critique')}
            >
              <MessageSquareText size={12} />
              <span>Critique</span>
            </button>
          </div>
        )}
      </div>
    </main>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorState, Prec, Transaction } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  keymap,
  placeholder as cmPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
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
  Underline,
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
import {
  detectActiveFormats,
  parseInlineMarkdown,
  type ActiveFormats,
  type InlineNode,
} from '../services/inlineMarkdown';
import {
  cadenceConfigField,
  clearTextAnim,
  livePreviewPlugin,
  setCadenceConfig,
  textAnimField,
  triggerTextAnim,
  type TextAnimKind,
} from '../services/livePreviewPlugin';

interface SelectionRange {
  start: number;
  end: number;
  text: string;
}

interface FloatingPillPos {
  top: number;
  left: number;
  below: boolean;
}

const DEFAULT_ACTIVE_FORMATS: ActiveFormats = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  code: false,
  headingLevel: 0,
  quote: false,
};

function actionToAnimSpec(action?: FormatActionId): { kind: TextAnimKind; lineMode?: boolean } | null {
  if (!action) return null;
  if (action === 'bold') return { kind: 'bold' };
  if (action === 'italic') return { kind: 'italic' };
  if (action === 'underline') return { kind: 'underline' };
  if (action === 'strike') return { kind: 'strike' };
  if (action === 'code') return { kind: 'code' };
  if (action === 'link') return { kind: 'link' };
  if (action === 'quote') return { kind: 'quote', lineMode: true };
  if (action === 'h1' || action === 'h2' || action === 'h3') {
    return { kind: 'heading', lineMode: true };
  }
  return null;
}

interface EditorCanvasProps {
  docPath: string;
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

function getPlaceholderText(docKind: DocKind): string {
  if (docKind === 'fountain') {
    return 'FADE IN:\n\nINT. ROOM - NIGHT\n\nStart writing your scene…';
  }
  if (docKind === 'av') {
    return '# Script Title\n\n## 01 — Hook\n\n[VISUAL: Describe the opening shot]\n\nWrite what you will say out loud…';
  }
  return 'Start writing…';
}

export function EditorCanvas({
  docPath,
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
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const animSeqRef = useRef(1);
  const toastTimerRef = useRef<number | null>(null);
  const caretSolidTimerRef = useRef<number | null>(null);
  const typewriterRafRef = useRef<number | null>(null);
  const typewriterTargetRef = useRef<number | null>(null);
  const lastEmittedContentRef = useRef<string | null>(null);
  const hadNonEmptySelRef = useRef(false);
  const pillVisibleRef = useRef(false);

  const [selection, setSelection] = useState<SelectionRange>({ start: 0, end: 0, text: '' });
  const [activeFormats, setActiveFormats] = useState<ActiveFormats>(DEFAULT_ACTIVE_FORMATS);
  const [pillPos, setPillPos] = useState<FloatingPillPos | null>(null);
  const [whisperToast, setWhisperToast] = useState<{ id: number; label: string } | null>(null);

  // Latest-callback & config refs so CodeMirror extensions stay fresh without recreating EditorView
  const docKindRef = useRef(docKind);
  const prefsRef = useRef(prefs);
  const showFormatBarRef = useRef(showFormatBar);
  const styleIssuesRef = useRef(styleIssues);
  const authorshipSpansRef = useRef(authorshipSpans);
  const onChangeRef = useRef(onChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onTypingActivityRef = useRef(onTypingActivity);

  useEffect(() => {
    docKindRef.current = docKind;
    prefsRef.current = prefs;
    showFormatBarRef.current = showFormatBar;
    styleIssuesRef.current = styleIssues;
    authorshipSpansRef.current = authorshipSpans;
    onChangeRef.current = onChange;
    onSelectionChangeRef.current = onSelectionChange;
    onTypingActivityRef.current = onTypingActivity;
  }, [
    docKind,
    prefs,
    showFormatBar,
    styleIssues,
    authorshipSpans,
    onChange,
    onSelectionChange,
    onTypingActivity,
  ]);

  const cancelTypewriterSpring = useCallback(() => {
    if (typewriterRafRef.current !== null) {
      window.cancelAnimationFrame(typewriterRafRef.current);
      typewriterRafRef.current = null;
    }
    typewriterTargetRef.current = null;
  }, []);

  const animateScrollTo = useCallback(
    (desiredTop: number) => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const clamped = Math.max(0, Math.min(maxTop, desiredTop));
      if (Math.abs(scroller.scrollTop - clamped) < 0.75) {
        return;
      }
      typewriterTargetRef.current = clamped;
      if (typewriterRafRef.current !== null) return;

      let lastTs = performance.now();
      const step = (now: number) => {
        const el = scrollRef.current;
        const target = typewriterTargetRef.current;
        if (!el || target === null) {
          typewriterRafRef.current = null;
          return;
        }
        const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
        lastTs = now;
        const delta = target - el.scrollTop;
        if (Math.abs(delta) < 0.6) {
          el.scrollTop = target;
          typewriterTargetRef.current = null;
          typewriterRafRef.current = null;
          return;
        }
        // Critically damped exponential smoothing — responsive & silky at 60Hz/120Hz with zero restart stutter
        el.scrollTop += delta * (1 - Math.exp(-dt * 16));
        typewriterRafRef.current = window.requestAnimationFrame(step);
      };
      typewriterRafRef.current = window.requestAnimationFrame(step);
    },
    []
  );

  // Keep caret rock-solid while actively typing/navigating; gently breathe only when idle (zero React re-renders)
  const pulseCaretSolid = useCallback((view: EditorView) => {
    view.dom.classList.add('cm-typing-active');
    if (caretSolidTimerRef.current) window.clearTimeout(caretSolidTimerRef.current);
    caretSolidTimerRef.current = window.setTimeout(() => {
      view.dom.classList.remove('cm-typing-active');
      caretSolidTimerRef.current = null;
    }, 520);
  }, []);

  const showWhisperToast = useCallback((label: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setWhisperToast({ id: Date.now(), label });
    toastTimerRef.current = window.setTimeout(() => setWhisperToast(null), 950);
  }, []);

  const flashTextAnim = useCallback(
    (view: EditorView, kind: TextAnimKind, from: number, to: number, lineMode = false) => {
      const id = animSeqRef.current++;
      view.dispatch({
        effects: triggerTextAnim.of({ id, kind, from, to, lineMode }),
      });
      const durationMs = kind === 'paste' || kind === 'quote' ? 400 : 340;
      window.setTimeout(() => {
        if (viewRef.current === view) {
          view.dispatch({ effects: clearTextAnim.of(id) });
        }
      }, durationMs);
    },
    []
  );

  const syncTypewriterScroll = useCallback(
    (view: EditorView) => {
      if (!prefsRef.current.typewriterScroll || !scrollRef.current) return;
      view.requestMeasure({
        read(v) {
          const scroller = scrollRef.current;
          if (!scroller) return null;
          const head = v.state.selection.main.head;
          const coords = v.coordsAtPos(head);
          if (!coords) return null;
          const scrollerRect = scroller.getBoundingClientRect();
          const relativeTop = coords.top - scrollerRect.top + scroller.scrollTop;
          return Math.max(0, relativeTop - scroller.clientHeight * 0.38);
        },
        write(desiredTop) {
          if (desiredTop == null) return;
          animateScrollTo(desiredTop);
        },
      });
    },
    [animateScrollTo]
  );

  const updateFloatingPillPos = useCallback((view: EditorView) => {
    const main = view.state.selection.main;
    if (main.empty || view.state.doc.sliceString(main.from, main.to).trim().length === 0) {
      if (pillVisibleRef.current) {
        pillVisibleRef.current = false;
        setPillPos(null);
      }
      return;
    }
    view.requestMeasure({
      read(v) {
        const scroller = scrollRef.current;
        if (!scroller) return null;
        const r = v.state.selection.main;
        if (r.empty) return null;
        const startCoords = v.coordsAtPos(r.from);
        const endCoords = v.coordsAtPos(r.to);
        if (!startCoords || !endCoords) return null;
        const scrollerRect = scroller.getBoundingClientRect();
        const topEdge = Math.min(startCoords.top, endCoords.top);
        const bottomEdge = Math.max(startCoords.bottom, endCoords.bottom);
        const sameLine = Math.abs(startCoords.top - endCoords.top) < 8;
        const centerX = sameLine
          ? (startCoords.left + endCoords.right) / 2
          : (scrollerRect.left + scrollerRect.right) / 2;
        const relX = centerX - scrollerRect.left;
        const clampedX = Math.max(180, Math.min(scrollerRect.width - 180, relX));
        const spaceAbove = topEdge - scrollerRect.top;
        const below = spaceAbove < 52;
        const relTop = below
          ? bottomEdge - scrollerRect.top + scroller.scrollTop + 8
          : topEdge - scrollerRect.top + scroller.scrollTop - 40;
        return { top: Math.max(8, relTop), left: clampedX, below };
      },
      write(measured) {
        pillVisibleRef.current = measured !== null;
        setPillPos(measured);
      },
    });
  }, []);

  const dispatchFormatEdit = useCallback(
    (view: EditorView, result: FormatEditResult, action?: FormatActionId) => {
      const current = view.state.doc.toString();
      const animSpec = actionToAnimSpec(action);
      const animId = animSpec ? animSeqRef.current++ : null;
      const animEffects =
        animSpec && animId !== null
          ? [
              triggerTextAnim.of({
                id: animId,
                kind: animSpec.kind,
                from: Math.min(result.selStart, result.selEnd),
                to: Math.max(result.selStart, result.selEnd),
                lineMode: animSpec.lineMode,
              }),
            ]
          : undefined;

      if (result.value === current) {
        view.dispatch({
          selection: { anchor: result.selStart, head: result.selEnd },
          effects: animEffects,
          scrollIntoView: true,
        });
        view.focus();
      } else {
        const diff = computeMinimalDiff(current, result.value);
        view.dispatch({
          changes: { from: diff.start, to: diff.end, insert: diff.insert },
          selection: { anchor: result.selStart, head: result.selEnd },
          effects: animEffects,
          scrollIntoView: true,
          userEvent: 'input.format',
        });
        view.focus();
        syncTypewriterScroll(view);
      }

      if (animSpec && animId !== null) {
        const durationMs = animSpec.kind === 'quote' ? 500 : 390;
        window.setTimeout(() => {
          if (viewRef.current === view) {
            view.dispatch({ effects: clearTextAnim.of(animId) });
          }
        }, durationMs);
      }
    },
    [syncTypewriterScroll]
  );

  const runFormat = useCallback(
    (action: FormatActionId) => {
      const view = viewRef.current;
      if (!view) return;
      const value = view.state.doc.toString();
      const main = view.state.selection.main;
      const res = applyFormatAction(action, value, main.from, main.to, docKindRef.current);
      dispatchFormatEdit(view, res, action);
    },
    [dispatchFormatEdit]
  );

  // Mount CodeMirror 6 per document path (gives each document its own clean Cmd+Z undo history)
  const initialContentRef = useRef(content);
  useEffect(() => {
    initialContentRef.current = content;
  }, [content]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const formatKeymap = Prec.highest(
      keymap.of([
        {
          key: 'Mod-b',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('bold', view.state.doc.toString(), from, to, docKindRef.current),
              'bold'
            );
            return true;
          },
        },
        {
          key: 'Mod-i',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('italic', view.state.doc.toString(), from, to, docKindRef.current),
              'italic'
            );
            return true;
          },
        },
        {
          key: 'Mod-u',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('underline', view.state.doc.toString(), from, to, docKindRef.current),
              'underline'
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-k',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('link', view.state.doc.toString(), from, to, docKindRef.current),
              'link'
            );
            return true;
          },
        },
        {
          key: 'Mod-k',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            if (from === to) return false; // Let App.tsx open Quick Switcher when nothing is selected
            dispatchFormatEdit(
              view,
              applyFormatAction('link', view.state.doc.toString(), from, to, docKindRef.current),
              'link'
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-x',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('strike', view.state.doc.toString(), from, to, docKindRef.current),
              'strike'
            );
            return true;
          },
        },
        {
          key: 'Mod-Alt-u',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('strike', view.state.doc.toString(), from, to, docKindRef.current),
              'strike'
            );
            return true;
          },
        },
        {
          key: 'Mod-e',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('code', view.state.doc.toString(), from, to, docKindRef.current),
              'code'
            );
            return true;
          },
        },
        {
          key: 'Mod-1',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const act: FormatActionId = docKindRef.current === 'fountain' ? 'ft-scene' : 'h1';
            dispatchFormatEdit(
              view,
              applyFormatAction(act, view.state.doc.toString(), from, to, docKindRef.current),
              act
            );
            return true;
          },
        },
        {
          key: 'Mod-2',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const act: FormatActionId = docKindRef.current === 'fountain' ? 'ft-character' : 'h2';
            dispatchFormatEdit(
              view,
              applyFormatAction(act, view.state.doc.toString(), from, to, docKindRef.current),
              act
            );
            return true;
          },
        },
        {
          key: 'Mod-3',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const act: FormatActionId = docKindRef.current === 'fountain' ? 'ft-parenthetical' : 'h3';
            dispatchFormatEdit(
              view,
              applyFormatAction(act, view.state.doc.toString(), from, to, docKindRef.current),
              act
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-8',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('bullet-list', view.state.doc.toString(), from, to, docKindRef.current),
              'bullet-list'
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-7',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('numbered-list', view.state.doc.toString(), from, to, docKindRef.current),
              'numbered-list'
            );
            return true;
          },
        },
        {
          key: 'Mod-Shift-.',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            dispatchFormatEdit(
              view,
              applyFormatAction('quote', view.state.doc.toString(), from, to, docKindRef.current),
              'quote'
            );
            return true;
          },
        },
        {
          key: 'Enter',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const smart = handleSmartEnter(view.state.doc.toString(), from, to);
            if (!smart) return false;
            dispatchFormatEdit(view, smart);
            return true;
          },
        },
        {
          key: 'Shift-Enter',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const smart = handleSmartEnter(view.state.doc.toString(), from, to);
            if (smart) {
              dispatchFormatEdit(view, smart);
              return true;
            }
            view.dispatch({
              changes: { from, to, insert: '\n' },
              selection: { anchor: from + 1 },
              scrollIntoView: true,
              userEvent: 'input',
            });
            return true;
          },
        },
        {
          key: 'Tab',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const smart = handleSmartListTab(view.state.doc.toString(), from, to, false);
            if (!smart) return false;
            dispatchFormatEdit(view, smart);
            return true;
          },
        },
        {
          key: 'Shift-Tab',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const smart = handleSmartListTab(view.state.doc.toString(), from, to, true);
            if (!smart) return false;
            dispatchFormatEdit(view, smart);
            return true;
          },
        },
      ])
    );

    const smartWrapHandler = EditorView.inputHandler.of((view, from, to, text) => {
      if (from === to || text.length !== 1) return false;
      const wrapped = handleSmartWrapKey(text, view.state.doc.toString(), from, to);
      if (!wrapped) return false;
      dispatchFormatEdit(view, wrapped);
      return true;
    });

    const clipboardHandlers = EditorView.domEventHandlers({
      copy(_event, view) {
        const main = view.state.selection.main;
        if (!main.empty) {
          flashTextAnim(view, 'copy', main.from, main.to);
          showWhisperToast('Copied');
        }
        return false;
      },
      cut(_event, view) {
        if (!view.state.selection.main.empty) {
          showWhisperToast('Cut');
        }
        return false;
      },
    });

    const sameActiveFormats = (a: ActiveFormats, b: ActiveFormats) =>
      a.bold === b.bold &&
      a.italic === b.italic &&
      a.underline === b.underline &&
      a.strike === b.strike &&
      a.code === b.code &&
      a.headingLevel === b.headingLevel &&
      a.quote === b.quote;

    const updateListener = EditorView.updateListener.of((update) => {
      let cachedDocStr: string | null = null;
      const getDocStr = () => {
        if (cachedDocStr === null) cachedDocStr = update.state.doc.toString();
        return cachedDocStr;
      };

      if (update.docChanged) {
        const isRemote = update.transactions.some((tr) => tr.annotation(Transaction.remote));
        if (!isRemote) {
          pulseCaretSolid(update.view);
          const nextText = getDocStr();
          lastEmittedContentRef.current = nextText;
          onChangeRef.current(nextText);
          onTypingActivityRef.current();
          syncTypewriterScroll(update.view);

          // Subtle paper-ink reveal animation on paste
          const pasteTr = update.transactions.find((tr) => tr.isUserEvent('input.paste'));
          if (pasteTr) {
            let minFrom = Number.MAX_SAFE_INTEGER;
            let maxTo = -1;
            pasteTr.changes.iterChanges((_fromA, _toA, fromB, toB) => {
              if (toB > fromB) {
                minFrom = Math.min(minFrom, fromB);
                maxTo = Math.max(maxTo, toB);
              }
            });
            if (maxTo > minFrom) {
              window.requestAnimationFrame(() => {
                if (viewRef.current === update.view) {
                  flashTextAnim(update.view, 'paste', minFrom, maxTo);
                }
              });
            }
          } else {
            // Subtle whisper ink-settle when typing a closing *, **, ~~, `, or </u> completes an inline span
            const typeTr = update.transactions.find((tr) => tr.isUserEvent('input.type'));
            if (typeTr && docKindRef.current !== 'fountain') {
              let insertedChar = '';
              let insertEnd = -1;
              typeTr.changes.iterChanges((_fromA, _toA, fromB, toB, inserted) => {
                if (toB - fromB === 1) {
                  insertedChar = inserted.toString();
                  insertEnd = toB;
                }
              });
              if (
                insertEnd > 0 &&
                (insertedChar === '*' ||
                  insertedChar === '~' ||
                  insertedChar === '`' ||
                  insertedChar === '>')
              ) {
                const line = update.state.doc.lineAt(insertEnd);
                const relEnd = insertEnd - line.from;
                const findClosedNode = (nodes: InlineNode[]): InlineNode | null => {
                  for (const n of nodes) {
                    if (n.to === relEnd && n.to - n.closeLen > n.from + n.openLen) {
                      return n;
                    }
                    if (n.children) {
                      const nested = findClosedNode(n.children);
                      if (nested) return nested;
                    }
                  }
                  return null;
                };
                const closed = findClosedNode(parseInlineMarkdown(line.text));
                if (closed) {
                  const animKind: TextAnimKind =
                    closed.kind === 'bold-italic' ? 'bold' : closed.kind;
                  const animFrom = line.from + closed.from + closed.openLen;
                  const animTo = line.from + closed.to - closed.closeLen;
                  window.requestAnimationFrame(() => {
                    if (viewRef.current === update.view) {
                      flashTextAnim(update.view, animKind, animFrom, animTo);
                    }
                  });
                }
              }
            }
          }
        }
      } else if (update.selectionSet) {
        pulseCaretSolid(update.view);
        const isPointer = update.transactions.some((tr) => tr.isUserEvent('select.pointer'));
        if (!isPointer) {
          syncTypewriterScroll(update.view);
        }
      }

      if (update.selectionSet || update.docChanged || update.geometryChanged) {
        const main = update.state.selection.main;
        const isNonEmpty = main.to > main.from;

        // Avoid per-keystroke React state churn when typing with a collapsed caret
        if (isNonEmpty || hadNonEmptySelRef.current) {
          hadNonEmptySelRef.current = isNonEmpty;
          const text = isNonEmpty ? update.state.doc.sliceString(main.from, main.to) : '';
          const nextSel: SelectionRange = { start: main.from, end: main.to, text };
          setSelection(nextSel);
          onSelectionChangeRef.current(nextSel);
        }

        if (isNonEmpty || showFormatBarRef.current) {
          const nextFormats = detectActiveFormats(getDocStr(), main.from, main.to);
          setActiveFormats((prev) => (sameActiveFormats(prev, nextFormats) ? prev : nextFormats));
        }

        if (isNonEmpty || pillVisibleRef.current) {
          updateFloatingPillPos(update.view);
        }
      }
    });

    const state = EditorState.create({
      doc: initialContentRef.current,
      extensions: [
        history(),
        drawSelection({ cursorBlinkRate: 0 }),
        formatKeymap,
        keymap.of([...historyKeymap, ...defaultKeymap]),
        smartWrapHandler,
        clipboardHandlers,
        EditorView.lineWrapping,
        EditorView.scrollMargins.of(() => ({ top: 72, bottom: 96 })),
        EditorView.contentAttributes.of({
          id: 'cadence-editor',
          spellcheck: 'true',
          autocorrect: 'on',
          autocapitalize: 'sentences',
          'aria-label': 'Writing Canvas Editor',
        }),
        cmPlaceholder(getPlaceholderText(docKindRef.current)),
        cadenceConfigField,
        textAnimField,
        livePreviewPlugin,
        updateListener,
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    lastEmittedContentRef.current = initialContentRef.current;
    hadNonEmptySelRef.current = false;
    pillVisibleRef.current = false;
    setPillPos(null);

    // Seed live config immediately after mount
    view.dispatch({
      effects: setCadenceConfig.of({
        docKind: docKindRef.current,
        prefs: prefsRef.current,
        styleIssues: styleIssuesRef.current,
        authorshipSpans: authorshipSpansRef.current,
      }),
    });

    if (scrollRef.current) {
      cancelTypewriterSpring();
      scrollRef.current.scrollTop = 0;
    }

    return () => {
      cancelTypewriterSpring();
      if (caretSolidTimerRef.current) {
        window.clearTimeout(caretSolidTimerRef.current);
        caretSolidTimerRef.current = null;
      }
      view.destroy();
      viewRef.current = null;
    };
  }, [
    docPath,
    cancelTypewriterSpring,
    dispatchFormatEdit,
    flashTextAnim,
    pulseCaretSolid,
    showWhisperToast,
    syncTypewriterScroll,
    updateFloatingPillPos,
  ]);

  // Keep BIU strip active states fresh the moment the format bar opens
  useEffect(() => {
    if (!showFormatBar || !viewRef.current) return;
    const view = viewRef.current;
    const main = view.state.selection.main;
    const nextFormats = detectActiveFormats(view.state.doc.toString(), main.from, main.to);
    setActiveFormats((prev) =>
      prev.bold === nextFormats.bold &&
      prev.italic === nextFormats.italic &&
      prev.underline === nextFormats.underline &&
      prev.strike === nextFormats.strike &&
      prev.code === nextFormats.code &&
      prev.headingLevel === nextFormats.headingLevel &&
      prev.quote === nextFormats.quote
        ? prev
        : nextFormats
    );
  }, [showFormatBar]);

  // Sync external content changes (AI diff acceptance, snapshot restore, remote/disk sync)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    // Fast-path: skip doc serialization completely for our own local keystrokes
    if (content === lastEmittedContentRef.current) return;
    const current = view.state.doc.toString();
    if (current === content) {
      lastEmittedContentRef.current = content;
      return;
    }
    const diff = computeMinimalDiff(current, content);
    lastEmittedContentRef.current = content;
    view.dispatch({
      changes: { from: diff.start, to: diff.end, insert: diff.insert },
      annotations: Transaction.remote.of(true),
    });
  }, [content]);

  // Sync dynamic Live Preview & Craft config into CodeMirror state cleanly
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: setCadenceConfig.of({
        docKind,
        prefs,
        styleIssues,
        authorshipSpans,
      }),
    });
  }, [docKind, prefs, styleIssues, authorshipSpans]);

  // Handle jump-to-line from Outline or Style Check clicks
  useEffect(() => {
    if (!jumpToLineRequest || !viewRef.current) return;
    const view = viewRef.current;
    const clampedLine = Math.max(1, Math.min(view.state.doc.lines, jumpToLineRequest.line));
    const line = view.state.doc.line(clampedLine);
    view.dispatch({
      selection: { anchor: line.from },
    });
    view.requestMeasure({
      read(v) {
        const scroller = scrollRef.current;
        if (!scroller) return null;
        const coords = v.coordsAtPos(line.from);
        if (!coords) return null;
        const rect = scroller.getBoundingClientRect();
        const relativeTop = coords.top - rect.top + scroller.scrollTop;
        return Math.max(0, relativeTop - scroller.clientHeight * 0.25);
      },
      write(targetTop) {
        if (targetTop != null) animateScrollTo(targetTop);
      },
    });
    view.focus();
  }, [jumpToLineRequest, animateScrollTo]);

  const diffSegments = useMemo(() => {
    if (!pendingDiff) return [];
    return computeWordDiff(pendingDiff.originalText, pendingDiff.proposedText);
  }, [pendingDiff]);

  const typographyClass = `editor-typography font-${prefs.font} kind-${docKind}`;
  const hasSelection = selection.text.trim().length > 0;
  const hasEditorialSelection = selection.text.trim().length > 6;

  // Prevent toolbar clicks from blurring CodeMirror or clearing selection
  const keepEditorFocus = (e: React.MouseEvent) => e.preventDefault();

  return (
    <main className="editor-pane" aria-label="Writing Canvas">
      {whisperToast && (
        <div
          key={whisperToast.id}
          className="editor-whisper-toast"
          role="status"
          aria-live="polite"
        >
          {whisperToast.label}
        </div>
      )}
      <div
        ref={scrollRef}
        className="editor-scroll"
        style={{ ['--editor-font-size' as string]: `${prefs.fontSize}px` }}
        onWheel={cancelTypewriterSpring}
        onMouseDown={(e) => {
          cancelTypewriterSpring();
          // Clicking empty paper margins or space below/above text keeps editor focused at start/end
          const target = e.target as HTMLElement | null;
          if (
            viewRef.current &&
            target &&
            !target.closest('.cm-content') &&
            !target.closest('.selection-pill') &&
            !target.closest('.diff-card')
          ) {
            e.preventDefault();
            const v = viewRef.current;
            const contentRect = v.contentDOM.getBoundingClientRect();
            const pos = e.clientY < contentRect.top ? 0 : v.state.doc.length;
            v.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
            v.focus();
          }
        }}
      >
        <div className="editor-measure">
          <div ref={hostRef} className={`cm-cadence-host ${typographyClass}`} />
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

        {/* Unified Floating Selection Bar (Anchored near selection on desktop, docked on mobile) */}
        {hasSelection && !pendingDiff && (
          <div
            className={`selection-pill ${pillPos ? 'is-anchored' : ''} ${pillPos?.below ? 'is-below' : ''}`}
            id="selection-toolbar"
            role="toolbar"
            aria-label="Selection formatting and editorial actions"
            style={
              pillPos
                ? { top: `${pillPos.top}px`, left: `${pillPos.left}px` }
                : undefined
            }
          >
            <div className="pill-format-group">
              <button
                className={`pill-icon-btn ${activeFormats.bold ? 'is-active' : ''}`}
                onMouseDown={keepEditorFocus}
                onClick={() => runFormat('bold')}
                title="Bold (⌘B)"
                aria-label="Bold"
                aria-pressed={activeFormats.bold}
              >
                <Bold size={13} strokeWidth={2} />
              </button>
              <button
                className={`pill-icon-btn ${activeFormats.italic ? 'is-active' : ''}`}
                onMouseDown={keepEditorFocus}
                onClick={() => runFormat('italic')}
                title="Italic (⌘I)"
                aria-label="Italic"
                aria-pressed={activeFormats.italic}
              >
                <Italic size={13} strokeWidth={1.8} />
              </button>
              <button
                className={`pill-icon-btn ${activeFormats.underline ? 'is-active' : ''}`}
                onMouseDown={keepEditorFocus}
                onClick={() => runFormat('underline')}
                title="Underline (⌘U)"
                aria-label="Underline"
                aria-pressed={activeFormats.underline}
              >
                <Underline size={13} strokeWidth={1.8} />
              </button>
              <button
                className={`pill-icon-btn ${activeFormats.strike ? 'is-active' : ''}`}
                onMouseDown={keepEditorFocus}
                onClick={() => runFormat('strike')}
                title="Strikethrough (⇧⌘X)"
                aria-label="Strikethrough"
                aria-pressed={activeFormats.strike}
              >
                <Strikethrough size={13} strokeWidth={1.7} />
              </button>
              {docKind !== 'fountain' && (
                <>
                  <button
                    className="pill-icon-btn"
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('link')}
                    title="Link (⌘K)"
                    aria-label="Insert Link"
                  >
                    <Link2 size={13} strokeWidth={1.7} />
                  </button>
                  <button
                    className={`pill-icon-btn ${activeFormats.headingLevel === 2 ? 'is-active' : ''}`}
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('h2')}
                    title="Heading (⌘2)"
                    aria-label="Heading"
                    aria-pressed={activeFormats.headingLevel === 2}
                  >
                    <Heading2 size={13} strokeWidth={1.7} />
                  </button>
                  <button
                    className={`pill-icon-btn ${activeFormats.quote ? 'is-active' : ''}`}
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('quote')}
                    title="Quote (⇧⌘.)"
                    aria-label="Quote"
                    aria-pressed={activeFormats.quote}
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
                    onClick={() => runFormat('ft-scene')}
                    title="Scene Heading (⌘1)"
                  >
                    <span>INT.</span>
                  </button>
                  <button
                    className="pill-action"
                    onMouseDown={keepEditorFocus}
                    onClick={() => runFormat('ft-character')}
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
                <button className={`fmt-btn ${activeFormats.headingLevel === 1 ? 'is-active' : ''}`} onMouseDown={keepEditorFocus} onClick={() => runFormat('h1')} title="Heading 1 (⌘1)">
                  <Heading1 size={13.5} strokeWidth={1.7} />
                </button>
                <button className={`fmt-btn ${activeFormats.headingLevel === 2 ? 'is-active' : ''}`} onMouseDown={keepEditorFocus} onClick={() => runFormat('h2')} title="Heading 2 (⌘2)">
                  <Heading2 size={13.5} strokeWidth={1.7} />
                </button>
                <button className={`fmt-btn ${activeFormats.headingLevel === 3 ? 'is-active' : ''}`} onMouseDown={keepEditorFocus} onClick={() => runFormat('h3')} title="Heading 3 (⌘3)">
                  <Heading3 size={13.5} strokeWidth={1.7} />
                </button>

                <span className="fmt-sep" />

                <button className={`fmt-btn ${activeFormats.bold ? 'is-active' : ''}`} onMouseDown={keepEditorFocus} onClick={() => runFormat('bold')} title="Bold (⌘B)">
                  <Bold size={13} strokeWidth={2} />
                </button>
                <button className={`fmt-btn ${activeFormats.italic ? 'is-active' : ''}`} onMouseDown={keepEditorFocus} onClick={() => runFormat('italic')} title="Italic (⌘I)">
                  <Italic size={13} strokeWidth={1.8} />
                </button>
                <button className={`fmt-btn ${activeFormats.underline ? 'is-active' : ''}`} onMouseDown={keepEditorFocus} onClick={() => runFormat('underline')} title="Underline (⌘U)">
                  <Underline size={13} strokeWidth={1.8} />
                </button>
                <button className={`fmt-btn ${activeFormats.strike ? 'is-active' : ''}`} onMouseDown={keepEditorFocus} onClick={() => runFormat('strike')} title="Strikethrough (⇧⌘X)">
                  <Strikethrough size={13} strokeWidth={1.7} />
                </button>
                <button className={`fmt-btn ${activeFormats.code ? 'is-active' : ''}`} onMouseDown={keepEditorFocus} onClick={() => runFormat('code')} title="Inline Code (⌘E)">
                  <Code size={13} strokeWidth={1.7} />
                </button>

                <span className="fmt-sep" />

                <button className={`fmt-btn ${activeFormats.quote ? 'is-active' : ''}`} onMouseDown={keepEditorFocus} onClick={() => runFormat('quote')} title="Blockquote (⇧⌘.)">
                  <Quote size={12.5} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('bullet-list')} title="Bullet List (⇧⌘8)">
                  <List size={13.5} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('numbered-list')} title="Numbered List (⇧⌘7)">
                  <ListOrdered size={13.5} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('link')} title="Link (⌘K on selection or ⇧⌘K)">
                  <Link2 size={13} strokeWidth={1.7} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('divider')} title="Horizontal Rule">
                  <Minus size={13} strokeWidth={1.7} />
                </button>
              </>
            )}

            {docKind === 'fountain' && (
              <>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('ft-scene')} title="Scene Heading (⌘1)">
                  INT./EXT.
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('ft-character')} title="Character Cue (⌘2)">
                  Character
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('ft-parenthetical')} title="Parenthetical (⌘3)">
                  (Paren)
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('ft-transition')} title="Transition">
                  CUT TO:
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('ft-note')} title="Script Note [[...]]">
                  [[Note]]
                </button>

                <span className="fmt-sep" />

                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('bold')} title="Bold (⌘B)">
                  <Bold size={13} strokeWidth={2} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('italic')} title="Italic (⌘I)">
                  <Italic size={13} strokeWidth={1.8} />
                </button>
              </>
            )}

            {docKind === 'av' && (
              <>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('av-beat')} title="New Beat Section">
                  ## Beat
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('av-visual')} title="Insert Visual Cue">
                  [VISUAL]
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('av-broll')} title="Insert B-Roll Cue">
                  [B-ROLL]
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('av-sfx')} title="Insert Sound Effect Cue">
                  [SFX]
                </button>
                <button className="fmt-btn fmt-text-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('av-gfx')} title="Insert Graphic Cue">
                  [GFX]
                </button>

                <span className="fmt-sep" />

                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('bold')} title="Bold (⌘B)">
                  <Bold size={13} strokeWidth={2} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('italic')} title="Italic (⌘I)">
                  <Italic size={13} strokeWidth={1.8} />
                </button>
                <button className="fmt-btn" onMouseDown={keepEditorFocus} onClick={() => runFormat('bullet-list')} title="Bullet List (⇧⌘8)">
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

import {
  Compartment,
  EditorState,
  Prec,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  keymap,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import type { DocKind } from '../types';
import { isTauriRuntime } from './storage';

export interface NativeSpellIssue {
  from: number;
  to: number;
  word: string;
  correction?: string | null;
  guesses?: string[];
}

export interface NativeSpellResponse {
  supported: boolean;
  issues: NativeSpellIssue[];
}

export interface DocSpellIssue {
  from: number;
  to: number;
  word: string;
  /** High-confidence OS autocorrect candidate (eligible for Space-to-accept) */
  correction: string | null;
  /** Ranked suggestions (correction first if present) */
  guesses: string[];
}

export type SpellPopoverMode = 'autocorrect' | 'inspect';

export interface ActiveSpellPopover {
  mode: SpellPopoverMode;
  issue: DocSpellIssue;
  primarySuggestion: string | null;
  canSpaceAccept: boolean;
  x: number;
  y: number;
  above: boolean;
}

interface SpellStateData {
  enabled: boolean;
  nativeSupported: boolean;
  issues: DocSpellIssue[];
  /** Words permanently learned or ignored during this session (lowercased) */
  suppressedWords: Set<string>;
  /** Specific range+word keys dismissed via Esc / × so pill doesn't re-pop while typing */
  dismissedKeys: Set<string>;
  /** True right after user typed a character so we show autocorrect pill (not inspect popover) */
  typingActive: boolean;
  /** Explicitly requested inspect mode via pointer click on an underlined word */
  inspectPos: number | null;
}

// ---------------------------------------------------------------------------
// Native Tauri IPC bridge (macOS NSSpellChecker; gracefully returns supported=false elsewhere)
// ---------------------------------------------------------------------------

let cachedNativeSupport: boolean | null = null;

async function invokeSpellcheckText(text: string): Promise<NativeSpellResponse> {
  if (!isTauriRuntime() || cachedNativeSupport === false) {
    return { supported: false, issues: [] };
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const res = await invoke<NativeSpellResponse>('spellcheck_text', { text });
    cachedNativeSupport = Boolean(res?.supported);
    return {
      supported: Boolean(res?.supported),
      issues: Array.isArray(res?.issues) ? res.issues : [],
    };
  } catch {
    cachedNativeSupport = false;
    return { supported: false, issues: [] };
  }
}

export async function learnSpellWord(word: string): Promise<void> {
  if (!isTauriRuntime() || !word.trim()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('spellcheck_learn_word', { word: word.trim() });
  } catch {
    // Ignore on non-macOS
  }
}

export async function ignoreSpellWord(word: string): Promise<void> {
  if (!isTauriRuntime() || !word.trim()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('spellcheck_ignore_word', { word: word.trim() });
  } catch {
    // Ignore on non-macOS
  }
}

// ---------------------------------------------------------------------------
// Markdown / Fountain / AV-Script offset-preserving non-prose masker
// ---------------------------------------------------------------------------

function maskRange(chars: string[], start: number, end: number): void {
  const s = Math.max(0, start);
  const e = Math.min(chars.length, end);
  for (let i = s; i < e; i++) {
    if (chars[i] !== '\n' && chars[i] !== '\r') {
      chars[i] = ' ';
    }
  }
}

function maskRegex(chars: string[], text: string, regex: RegExp, groupIndex = 0): void {
  regex.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    if (groupIndex === 0) {
      maskRange(chars, m.index, m.index + m[0].length);
    } else if (m[groupIndex] !== undefined) {
      const full = m[0];
      const sub = m[groupIndex];
      const rel = full.indexOf(sub);
      if (rel >= 0) {
        maskRange(chars, m.index + rel, m.index + rel + sub.length);
      }
    }
    if (m[0].length === 0) {
      regex.lastIndex++;
    }
  }
}

/**
 * Replaces Markdown/code/URL/tag/Fountain syntax with spaces while preserving
 * exact UTF-16 character offsets and newlines so NSSpellChecker NSRanges map
 * 1:1 back to CodeMirror document positions.
 */
export function maskNonProseForSpellcheck(
  text: string,
  docKind: DocKind,
  startsAtDocBeginning: boolean,
  startsInsideFence = false
): string {
  const chars = Array.from(text);

  // 1. YAML Frontmatter (only at start of document)
  if (startsAtDocBeginning) {
    const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/);
    if (fm) {
      maskRange(chars, 0, fm[0].length);
    }
  }

  // 2. Fenced code blocks (``` or ~~~), honoring fences opened before this slice
  let inFence = startsInsideFence;
  let lineStart = 0;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineEnd = lineStart + line.length;
    const trimmed = line.trimStart();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      maskRange(chars, lineStart, lineEnd);
      inFence = !inFence;
    } else if (inFence) {
      maskRange(chars, lineStart, lineEnd);
    } else if (docKind === 'fountain') {
      // Mask Fountain scene headings, transitions, and standalone ALL-CAPS character cues
      const stripped = line.trim();
      if (
        /^(?:INT|EXT|EST|INT\.\/EXT|I\/E)[.\s]/i.test(stripped) ||
        /^[A-Z0-9\s]+TO:$/.test(stripped) ||
        (/^[A-Z][A-Z0-9\s.'()/-]{1,42}$/.test(stripped) && /[A-Z]{2,}/.test(stripped))
      ) {
        maskRange(chars, lineStart, lineEnd);
      }
    }
    lineStart = lineEnd + 1;
  }

  // Build intermediate text after block-level masking for inline regex passes
  const stage1 = chars.join('');

  // 3. Inline code spans (`...`)
  maskRegex(chars, stage1, /`[^`\n]+`/g);

  // 4. HTML comments & tags (including <p align="center">, </p>, <mark>, etc.)
  maskRegex(chars, stage1, /<!--[\s\S]*?-->/g);
  maskRegex(chars, stage1, /<\/?[a-zA-Z][^>\n]*>/g);

  // 5. Markdown link/image destinations: keep [visible text], mask (url)
  maskRegex(chars, stage1, /\]\(([^)\n]+)\)/g, 1);

  // 6. Reference link definitions: [id]: https://...
  maskRegex(chars, stage1, /^\[[^\]]+\]:\s+\S+.*$/gm);

  // 7. Wikilinks [[...]]
  maskRegex(chars, stage1, /\[\[[^\]\n]+\]\]/g);

  // 8. Callout headers (> [!NOTE], > [!TIP], etc.)
  maskRegex(chars, stage1, /^>\s*\[![A-Za-z0-9_-]+\]/gm);

  // 9. AV-script cue tags ([VISUAL], [AUDIO], [B-ROLL], [SFX], [VO], etc.)
  maskRegex(chars, stage1, /\[(?:VISUAL|AUDIO|B-ROLL|SFX|VO|MUSIC|GFX|TITLE|ON SCREEN|CUT|SHOT)\b[^\]]*\]/gi);

  // 10. Bare URLs & email addresses
  maskRegex(chars, stage1, /https?:\/\/[^\s)>"']+/gi);
  maskRegex(chars, stage1, /\bwww\.[^\s)>"']+/gi);
  maskRegex(chars, stage1, /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g);

  // 11. Hashtags (#tag, #nested/tag)
  maskRegex(chars, stage1, /(^|[\s(])(#[a-zA-Z][a-zA-Z0-9_/-]*)/g, 2);

  // 12. File paths & slash tokens (e.g. src/App.tsx, /Applications/Cadence.app)
  maskRegex(chars, stage1, /(?:^|[\s("'])((?:~|\.\.?|\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)/g, 1);

  // 13. Technical tokens: words with digits, snake_case, camelCase/PascalCase, ALL-CAPS acronyms
  const stage2 = chars.join('');
  const wordRe = /\b[A-Za-z0-9_']+\b/g;
  let wm: RegExpExecArray | null;
  while ((wm = wordRe.exec(stage2)) !== null) {
    const w = wm[0];
    const hasDigit = /\d/.test(w);
    const hasUnderscore = w.includes('_');
    const isAllCapsAcronym = w.length >= 2 && /^[A-Z]+$/.test(w);
    const hasInternalUpper = w.length >= 2 && /[a-z][A-Z]/.test(w);
    if (hasDigit || hasUnderscore || isAllCapsAcronym || hasInternalUpper) {
      maskRange(chars, wm.index, wm.index + w.length);
    }
  }

  return chars.join('');
}

function isInsideOpenFenceBefore(docTextBefore: string): boolean {
  let inFence = false;
  const re = /^[ \t]*(?:```|~~~)/gm;
  while (re.exec(docTextBefore) !== null) {
    inFence = !inFence;
  }
  return inFence;
}

function isSentenceStart(doc: EditorState['doc'], pos: number): boolean {
  const line = doc.lineAt(pos);
  const beforeOnLine = doc.sliceString(line.from, pos);
  const trimmed = beforeOnLine.trimStart();
  if (trimmed.length === 0) return true;
  // After heading/quote/list prefix at start of line
  if (/^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)$/.test(trimmed)) {
    return true;
  }
  // After sentence-ending punctuation + whitespace
  if (/[.!?]["'”’)\]]*\s+$/.test(beforeOnLine)) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// State Effects & State Field
// ---------------------------------------------------------------------------

export const setSpellEnabledEffect = StateEffect.define<boolean>();
const setNativeSupportedEffect = StateEffect.define<boolean>();
const mergeSpellIssuesEffect = StateEffect.define<{
  sliceFrom: number;
  sliceTo: number;
  issues: DocSpellIssue[];
}>();
export const suppressSpellWordEffect = StateEffect.define<string>();
export const dismissSpellKeyEffect = StateEffect.define<string>();
const setSpellInteractionEffect = StateEffect.define<{
  typingActive?: boolean;
  inspectPos?: number | null;
}>();

function makeDismissKey(issue: Pick<DocSpellIssue, 'from' | 'word'>): string {
  return `${issue.from}:${issue.word.toLowerCase()}`;
}

const spellErrorMark = Decoration.mark({ class: 'cm-spell-error' });

export const spellStateField = StateField.define<SpellStateData>({
  create(): SpellStateData {
    return {
      enabled: true,
      nativeSupported: cachedNativeSupport === true,
      issues: [],
      suppressedWords: new Set<string>(),
      dismissedKeys: new Set<string>(),
      typingActive: false,
      inspectPos: null,
    };
  },
  update(value, tr): SpellStateData {
    let {
      enabled,
      nativeSupported,
      issues,
      suppressedWords,
      dismissedKeys,
      typingActive,
      inspectPos,
    } = value;
    let changed = false;

    if (tr.docChanged) {
      changed = true;
      const mapped: DocSpellIssue[] = [];
      for (const issue of issues) {
        let touched = false;
        tr.changes.iterChangedRanges((fromA, toA) => {
          if (fromA <= issue.to && toA >= issue.from) {
            touched = true;
          }
        });
        if (touched) continue;
        const newFrom = tr.changes.mapPos(issue.from, 1);
        const newTo = tr.changes.mapPos(issue.to, -1);
        if (newTo > newFrom && newTo <= tr.state.doc.length) {
          const currentWord = tr.state.doc.sliceString(newFrom, newTo);
          if (currentWord === issue.word) {
            mapped.push({ ...issue, from: newFrom, to: newTo });
          }
        }
      }
      issues = mapped;

      if (tr.isUserEvent('input.type')) {
        typingActive = true;
        inspectPos = null;
      } else {
        typingActive = false;
        inspectPos = null;
      }
    } else if (tr.selection) {
      if (tr.isUserEvent('select.pointer')) {
        const head = tr.state.selection.main.head;
        const empty = tr.state.selection.main.empty;
        typingActive = false;
        inspectPos = empty ? head : null;
        changed = true;
      } else if (!tr.state.selection.main.empty) {
        if (typingActive || inspectPos !== null) {
          typingActive = false;
          inspectPos = null;
          changed = true;
        }
      } else if (inspectPos !== null || typingActive) {
        // Cursor moved via arrow keys: hide inspect popover unless still inside same word
        typingActive = false;
        inspectPos = null;
        changed = true;
      }
    }

    for (const eff of tr.effects) {
      if (eff.is(setSpellEnabledEffect)) {
        enabled = eff.value;
        if (!enabled) {
          issues = [];
          typingActive = false;
          inspectPos = null;
        }
        changed = true;
      } else if (eff.is(setNativeSupportedEffect)) {
        if (nativeSupported !== eff.value) {
          nativeSupported = eff.value;
          changed = true;
        }
      } else if (eff.is(mergeSpellIssuesEffect)) {
        const { sliceFrom, sliceTo, issues: incoming } = eff.value;
        const keptOutside = issues.filter(
          (item) => item.to <= sliceFrom || item.from >= sliceTo
        );
        const validIncoming = incoming.filter((item) => {
          if (item.from < 0 || item.to > tr.state.doc.length || item.to <= item.from) {
            return false;
          }
          if (suppressedWords.has(item.word.toLowerCase())) return false;
          return tr.state.doc.sliceString(item.from, item.to) === item.word;
        });
        issues = [...keptOutside, ...validIncoming].sort((a, b) => a.from - b.from);
        changed = true;
      } else if (eff.is(suppressSpellWordEffect)) {
        const lower = eff.value.trim().toLowerCase();
        if (lower) {
          suppressedWords = new Set(suppressedWords);
          suppressedWords.add(lower);
          issues = issues.filter((item) => item.word.toLowerCase() !== lower);
          inspectPos = null;
          typingActive = false;
          changed = true;
        }
      } else if (eff.is(dismissSpellKeyEffect)) {
        dismissedKeys = new Set(dismissedKeys);
        dismissedKeys.add(eff.value);
        typingActive = false;
        inspectPos = null;
        changed = true;
      } else if (eff.is(setSpellInteractionEffect)) {
        if (eff.value.typingActive !== undefined) typingActive = eff.value.typingActive;
        if (eff.value.inspectPos !== undefined) inspectPos = eff.value.inspectPos;
        changed = true;
      }
    }

    if (!changed) return value;
    return {
      enabled,
      nativeSupported,
      issues,
      suppressedWords,
      dismissedKeys,
      typingActive,
      inspectPos,
    };
  },
  provide: (field) =>
    EditorView.decorations.from(field, (data): DecorationSet => {
      if (!data.enabled || !data.nativeSupported || data.issues.length === 0) {
        return Decoration.none;
      }
      const builder = new RangeSetBuilder<Decoration>();
      for (const issue of data.issues) {
        if (data.suppressedWords.has(issue.word.toLowerCase())) continue;
        builder.add(issue.from, issue.to, spellErrorMark);
      }
      return builder.finish();
    }),
});

// ---------------------------------------------------------------------------
// Active popover resolution & actions
// ---------------------------------------------------------------------------

export function resolveActiveSpellTarget(
  state: EditorState
): {
  mode: SpellPopoverMode;
  issue: DocSpellIssue;
  primarySuggestion: string | null;
  canSpaceAccept: boolean;
} | null {
  const data = state.field(spellStateField, false);
  if (!data || !data.enabled || !data.nativeSupported || data.issues.length === 0) {
    return null;
  }

  const sel = state.selection.main;
  if (!sel.empty) return null;
  const head = sel.head;

  // 1. Live autocorrect pill while typing at the end of a misspelled word
  if (data.typingActive) {
    const issue = data.issues.find((it) => it.to === head && it.from < head);
    if (!issue) return null;
    if (data.dismissedKeys.has(makeDismissKey(issue))) return null;

    let primary = issue.correction || issue.guesses[0] || null;
    const hasNativeCorrection = Boolean(issue.correction);

    // Sentence-start capitalization hint when no dictionary guess exists (e.g. "fdfsdf" -> "Fdfsdf")
    if (
      !primary &&
      /^[a-z]/.test(issue.word) &&
      issue.word.length >= 2 &&
      isSentenceStart(state.doc, issue.from)
    ) {
      primary = issue.word[0].toUpperCase() + issue.word.slice(1);
    }

    if (!primary) return null;
    return {
      mode: 'autocorrect',
      issue,
      primarySuggestion: primary,
      canSpaceAccept: hasNativeCorrection,
    };
  }

  // 2. Click-to-inspect popover when user clicked inside an underlined word
  if (data.inspectPos !== null) {
    const issue = data.issues.find(
      (it) => data.inspectPos! >= it.from && data.inspectPos! <= it.to
    );
    if (!issue) return null;
    const primary = issue.correction || issue.guesses[0] || null;
    return {
      mode: 'inspect',
      issue,
      primarySuggestion: primary,
      canSpaceAccept: false,
    };
  }

  return null;
}

export function applySpellReplacement(
  view: EditorView,
  issue: DocSpellIssue,
  replacement: string,
  appendSpace = false
): boolean {
  if (issue.from < 0 || issue.to > view.state.doc.length) return false;
  if (view.state.doc.sliceString(issue.from, issue.to) !== issue.word) return false;
  const insert = appendSpace ? `${replacement} ` : replacement;
  view.dispatch({
    changes: { from: issue.from, to: issue.to, insert },
    selection: { anchor: issue.from + insert.length },
    effects: setSpellInteractionEffect.of({ typingActive: false, inspectPos: null }),
    scrollIntoView: true,
    userEvent: 'input.autocorrect',
  });
  return true;
}

export function dismissActiveSpellPill(view: EditorView, issue: DocSpellIssue): void {
  view.dispatch({
    effects: dismissSpellKeyEffect.of(makeDismissKey(issue)),
  });
}

export function learnAndClearSpellWord(view: EditorView, word: string): void {
  view.dispatch({
    effects: suppressSpellWordEffect.of(word),
  });
  void learnSpellWord(word);
}

export function ignoreAndClearSpellWord(view: EditorView, word: string): void {
  view.dispatch({
    effects: suppressSpellWordEffect.of(word),
  });
  void ignoreSpellWord(word);
}

// ---------------------------------------------------------------------------
// Combined CodeMirror 6 Extension Factory
// ---------------------------------------------------------------------------

export interface SpellcheckExtensionOptions {
  getEnabled: () => boolean;
  getDocKind: () => DocKind;
  contentAttrsCompartment: Compartment;
  buildContentAttrs: (useNativeOverlay: boolean, enabled: boolean) => Record<string, string>;
  onPopoverChange: (popover: ActiveSpellPopover | null) => void;
}

export function createSpellcheckExtension(opts: SpellcheckExtensionOptions): Extension {
  const spellKeymap = Prec.high(
    keymap.of([
      {
        key: 'Space',
        run: (view) => {
          const target = resolveActiveSpellTarget(view.state);
          if (
            target &&
            target.mode === 'autocorrect' &&
            target.canSpaceAccept &&
            target.primarySuggestion
          ) {
            return applySpellReplacement(view, target.issue, target.primarySuggestion, true);
          }
          return false;
        },
      },
      {
        key: 'Tab',
        run: (view) => {
          const target = resolveActiveSpellTarget(view.state);
          if (target && target.primarySuggestion) {
            return applySpellReplacement(view, target.issue, target.primarySuggestion, false);
          }
          return false;
        },
      },
      {
        key: 'Escape',
        run: (view) => {
          const target = resolveActiveSpellTarget(view.state);
          if (target) {
            dismissActiveSpellPill(view, target.issue);
            return true;
          }
          return false;
        },
      },
    ])
  );

  const spellRunnerPlugin = ViewPlugin.fromClass(
    class {
      private view: EditorView;
      private localTimer: number | null = null;
      private viewportTimer: number | null = null;
      private localSeq = 0;
      private viewportSeq = 0;
      private lastPopoverKey = '';
      private syncedNativeOverlay: boolean | null = null;

      constructor(view: EditorView) {
        this.view = view;
        if (opts.getEnabled() && isTauriRuntime()) {
          this.scheduleViewportCheck(220);
        }
      }

      update(update: ViewUpdate): void {
        const enabled = opts.getEnabled();
        const stateData = update.state.field(spellStateField, false);
        if (stateData && stateData.enabled !== enabled) {
          window.queueMicrotask(() => {
            if (this.view.dom.isConnected) {
              this.view.dispatch({ effects: setSpellEnabledEffect.of(enabled) });
              if (enabled && isTauriRuntime()) {
                this.scheduleViewportCheck(120);
              }
            }
          });
        }

        const useNativeOverlay = Boolean(enabled && stateData?.nativeSupported);
        if (this.syncedNativeOverlay !== useNativeOverlay) {
          this.syncedNativeOverlay = useNativeOverlay;
          window.queueMicrotask(() => {
            if (this.view.dom.isConnected) {
              this.view.dispatch({
                effects: opts.contentAttrsCompartment.reconfigure(
                  EditorView.contentAttributes.of(
                    opts.buildContentAttrs(useNativeOverlay, enabled)
                  )
                ),
              });
            }
          });
        }

        if (!enabled || !isTauriRuntime() || cachedNativeSupport === false) {
          this.emitPopover(null);
          return;
        }

        if (update.docChanged) {
          this.scheduleLocalCheck(140);
          this.scheduleViewportCheck(520);
        } else if (update.viewportChanged) {
          this.scheduleViewportCheck(360);
        }

        if (
          update.docChanged ||
          update.selectionSet ||
          update.geometryChanged ||
          update.viewportChanged ||
          update.focusChanged ||
          update.transactions.some((tr) =>
            tr.effects.some(
              (e) =>
                e.is(mergeSpellIssuesEffect) ||
                e.is(dismissSpellKeyEffect) ||
                e.is(suppressSpellWordEffect) ||
                e.is(setSpellEnabledEffect) ||
                e.is(setSpellInteractionEffect)
            )
          )
        ) {
          this.syncPopover();
        }
      }

      private scheduleLocalCheck(delayMs: number): void {
        if (this.localTimer !== null) window.clearTimeout(this.localTimer);
        this.localTimer = window.setTimeout(() => {
          this.localTimer = null;
          void this.runLocalCheck();
        }, delayMs);
      }

      private scheduleViewportCheck(delayMs: number): void {
        if (this.viewportTimer !== null) window.clearTimeout(this.viewportTimer);
        this.viewportTimer = window.setTimeout(() => {
          this.viewportTimer = null;
          void this.runViewportCheck();
        }, delayMs);
      }

      private async runLocalCheck(): Promise<void> {
        if (!opts.getEnabled() || !this.view.dom.isConnected) return;
        const seq = ++this.localSeq;
        const doc = this.view.state.doc;
        const head = this.view.state.selection.main.head;
        const line = doc.lineAt(head);
        // Check active line + 1 line of context around it for fast sub-ms feedback
        const startLineNo = Math.max(1, line.number - 1);
        const endLineNo = Math.min(doc.lines, line.number + 1);
        const sliceFrom = doc.line(startLineNo).from;
        const sliceTo = Math.min(doc.line(endLineNo).to, sliceFrom + 2000);
        await this.executeSliceCheck(sliceFrom, sliceTo, () => seq === this.localSeq);
      }

      private async runViewportCheck(): Promise<void> {
        if (!opts.getEnabled() || !this.view.dom.isConnected) return;
        const seq = ++this.viewportSeq;
        const doc = this.view.state.doc;
        const vp = this.view.viewport;
        const sliceFrom = Math.max(0, vp.from);
        const sliceTo = Math.min(doc.length, Math.min(vp.to, sliceFrom + 12000));
        await this.executeSliceCheck(sliceFrom, sliceTo, () => seq === this.viewportSeq);
      }

      private async executeSliceCheck(
        sliceFrom: number,
        sliceTo: number,
        isCurrent: () => boolean
      ): Promise<void> {
        if (sliceTo <= sliceFrom) return;
        const doc = this.view.state.doc;
        const rawSlice = doc.sliceString(sliceFrom, sliceTo);
        if (!rawSlice.trim()) return;

        const startsInsideFence =
          sliceFrom > 0
            ? isInsideOpenFenceBefore(doc.sliceString(0, sliceFrom))
            : false;

        const masked = maskNonProseForSpellcheck(
          rawSlice,
          opts.getDocKind(),
          sliceFrom === 0,
          startsInsideFence
        );
        if (!masked.trim()) {
          if (isCurrent() && this.view.dom.isConnected) {
            this.view.dispatch({
              effects: mergeSpellIssuesEffect.of({ sliceFrom, sliceTo, issues: [] }),
            });
          }
          return;
        }

        const res = await invokeSpellcheckText(masked);
        if (!isCurrent() || !this.view.dom.isConnected || !opts.getEnabled()) return;

        const effects: StateEffect<unknown>[] = [
          setNativeSupportedEffect.of(res.supported),
        ];

        if (res.supported) {
          const docIssues: DocSpellIssue[] = res.issues
            .filter((item) => item.to > item.from && item.word.length >= 2)
            .map((item) => ({
              from: sliceFrom + item.from,
              to: sliceFrom + item.to,
              word: item.word,
              correction: item.correction?.trim() ? item.correction.trim() : null,
              guesses: Array.isArray(item.guesses) ? item.guesses.filter(Boolean) : [],
            }));
          effects.push(
            mergeSpellIssuesEffect.of({
              sliceFrom,
              sliceTo,
              issues: docIssues,
            })
          );
        }

        this.view.dispatch({ effects });
      }

      private syncPopover(): void {
        if (!this.view.hasFocus) {
          this.emitPopover(null);
          return;
        }
        const target = resolveActiveSpellTarget(this.view.state);
        if (!target) {
          this.emitPopover(null);
          return;
        }
        const startCoords = this.view.coordsAtPos(target.issue.from);
        const endCoords = this.view.coordsAtPos(target.issue.to);
        if (!startCoords || !endCoords) {
          this.emitPopover(null);
          return;
        }
        const x = Math.max(16, Math.min((startCoords.left + endCoords.right) / 2, window.innerWidth - 16));
        const spaceBelow = window.innerHeight - endCoords.bottom;
        const above = spaceBelow < 64;
        const y = above ? startCoords.top - 8 : endCoords.bottom + 6;
        this.emitPopover({
          mode: target.mode,
          issue: target.issue,
          primarySuggestion: target.primarySuggestion,
          canSpaceAccept: target.canSpaceAccept,
          x,
          y,
          above,
        });
      }

      private emitPopover(popover: ActiveSpellPopover | null): void {
        const key = popover
          ? `${popover.mode}:${popover.issue.from}:${popover.issue.to}:${popover.issue.word}:${popover.primarySuggestion ?? ''}:${Math.round(popover.x)}:${Math.round(popover.y)}`
          : '';
        if (key === this.lastPopoverKey) return;
        this.lastPopoverKey = key;
        opts.onPopoverChange(popover);
      }

      destroy(): void {
        if (this.localTimer !== null) window.clearTimeout(this.localTimer);
        if (this.viewportTimer !== null) window.clearTimeout(this.viewportTimer);
        opts.onPopoverChange(null);
      }
    }
  );

  return [spellStateField, spellKeymap, spellRunnerPlugin];
}

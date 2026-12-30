import {
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
} from '@codemirror/state';
import {
  EditorView,
  ViewPlugin,
  keymap,
  type ViewUpdate,
} from '@codemirror/view';
import {
  codeFolding,
  foldGutter,
  foldKeymap,
  foldService,
} from '@codemirror/language';
import {
  openSearchPanel,
  search,
  searchKeymap,
} from '@codemirror/search';
import { AV_CUE_TYPES } from './avScript';
import { extractFountainSmartType, type FountainSmartType } from './fountain';
import { cadenceConfigField, documentStructureField } from './livePreviewPlugin';

// ================= 1. SEARCH & REPLACE (Cmd+F / Cmd+H) =================

function openReplacePanel(view: EditorView): boolean {
  openSearchPanel(view);
  window.requestAnimationFrame(() => {
    const replaceInput = view.dom.querySelector<HTMLInputElement>(
      '.cm-search input[name="replace"]'
    );
    if (replaceInput) {
      replaceInput.focus();
      replaceInput.select();
    }
  });
  return true;
}

export const cadenceSearchExtension: Extension = [
  search({ top: true }),
  keymap.of([
    ...searchKeymap,
    { key: 'Mod-h', run: openReplacePanel },
    { key: 'Mod-Alt-f', run: openReplacePanel },
  ]),
];

// ================= 2. HEADING & SCENE/SECTION FOLDING =================

const FT_SCENE_RE =
  /^(?:INT\.\/EXT\.?|INT\/EXT\.?|EXT\.\/INT\.?|I\/E\.?|INT\.|EXT\.|EST\.)(?:\s|$)/i;

function trimTrailingBlankLines(state: EditorState, startLine: number, endLine: number): number {
  let last = endLine;
  while (last > startLine && state.doc.line(last).text.trim() === '') {
    last--;
  }
  return last;
}

const cadenceFoldService = foldService.of((state, lineStart) => {
  const config = state.field(cadenceConfigField, false);
  const structure = state.field(documentStructureField, false);
  const docKind = config?.docKind ?? 'markdown';
  const doc = state.doc;
  const line = doc.lineAt(lineStart);
  const ln = line.number;
  const text = line.text;
  const trimmed = text.trim();

  if (docKind === 'markdown' || docKind === 'av') {
    // Never fold lines inside YAML frontmatter or fenced code blocks
    if (structure && ln <= structure.lineCount && structure.fenceState[ln] !== 0) {
      return null;
    }

    const headingMatch = text.match(/^(#{1,6})\s+/);
    if (!headingMatch) return null;

    const level = headingMatch[1].length;
    let endLine = doc.lines;

    for (let next = ln + 1; next <= doc.lines; next++) {
      if (structure && next <= structure.lineCount && structure.fenceState[next] !== 0) {
        continue;
      }
      const nextMatch = doc.line(next).text.match(/^(#{1,6})\s+/);
      if (nextMatch && nextMatch[1].length <= level) {
        endLine = next - 1;
        break;
      }
    }

    endLine = trimTrailingBlankLines(state, ln, endLine);
    if (endLine <= ln) return null;
    return { from: line.to, to: doc.line(endLine).to };
  }

  // Fountain: fold `#` sections or scene headings (`INT.` / `EXT.` / forced `.SCENE`)
  if (docKind === 'fountain') {
    const secMatch = trimmed.match(/^(#{1,6})\s*/);
    if (secMatch && !/^#\d/.test(trimmed)) {
      const level = secMatch[1].length;
      let endLine = doc.lines;
      for (let next = ln + 1; next <= doc.lines; next++) {
        const nextTrim = doc.line(next).text.trim();
        const nextSec = nextTrim.match(/^(#{1,6})\s*/);
        if (nextSec && !/^#\d/.test(nextTrim) && nextSec[1].length <= level) {
          endLine = next - 1;
          break;
        }
      }
      endLine = trimTrailingBlankLines(state, ln, endLine);
      if (endLine <= ln) return null;
      return { from: line.to, to: doc.line(endLine).to };
    }

    const isScene =
      FT_SCENE_RE.test(trimmed) ||
      (trimmed.startsWith('.') && trimmed.length > 1 && !trimmed.startsWith('..'));
    if (isScene) {
      let endLine = doc.lines;
      for (let next = ln + 1; next <= doc.lines; next++) {
        const nextTrim = doc.line(next).text.trim();
        const nextIsSec = /^#{1,6}\s*/.test(nextTrim) && !/^#\d/.test(nextTrim);
        const nextIsScene =
          FT_SCENE_RE.test(nextTrim) ||
          (nextTrim.startsWith('.') && nextTrim.length > 1 && !nextTrim.startsWith('..'));
        if (nextIsSec || nextIsScene) {
          endLine = next - 1;
          break;
        }
      }
      endLine = trimTrailingBlankLines(state, ln, endLine);
      if (endLine <= ln) return null;
      return { from: line.to, to: doc.line(endLine).to };
    }
  }

  return null;
});

export const cadenceFoldingExtension: Extension = [
  cadenceFoldService,
  codeFolding({
    placeholderDOM(view, onclick, range) {
      const pill = document.createElement('span');
      pill.className = 'cm-fold-pill';
      let label = '···';
      if (range && range.to > range.from) {
        const hidden = view.state.doc.sliceString(range.from, range.to).trim();
        const lines = hidden ? hidden.split('\n').filter((l) => l.trim().length > 0).length : 0;
        const words = hidden ? hidden.split(/\s+/).filter(Boolean).length : 0;
        if (words > 0) {
          label = `··· ${lines} ${lines === 1 ? 'line' : 'lines'} · ${words}w`;
        } else if (lines > 0) {
          label = `··· ${lines} ${lines === 1 ? 'line' : 'lines'}`;
        }
      }
      pill.textContent = label;
      pill.title = 'Click to expand folded section';
      pill.setAttribute('aria-label', 'Expand folded section');
      pill.addEventListener('click', onclick);
      return pill;
    },
  }),
  foldGutter({
    markerDOM(open) {
      const el = document.createElement('span');
      el.className = `cm-fold-marker ${open ? 'is-open' : 'is-folded'}`;
      el.innerHTML =
        '<svg viewBox="0 0 10 10" width="9" height="9" fill="none" aria-hidden="true"><path d="M2.2 3.5L5 6.5L7.8 3.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      el.title = open ? 'Fold section (⌘⌥[)' : 'Unfold section (⌘⌥])';
      el.setAttribute('aria-label', open ? 'Fold section' : 'Unfold section');
      return el;
    },
  }),
  keymap.of(foldKeymap),
];

// ================= 3. SMARTTYPE (FOUNTAIN) & AV CUE AUTOCOMPLETE =================

export interface SmartTypeCandidate {
  id: string;
  label: string;
  badge?: string;
  detail?: string;
  tone?: string;
  insert: string;
  /** Caret offset relative to start of `insert` (defaults to end of `insert`) */
  cursorOffset?: number;
  /** Optional selection end offset relative to start of `insert` */
  selectionEndOffset?: number;
}

interface SmartTypeMatch {
  from: number;
  to: number;
  /** Optional single trailing char (e.g. `]` or `)`) to consume if already present after cursor */
  consumeTrailingChar?: string;
  candidates: SmartTypeCandidate[];
}

interface SmartTypePopupState {
  open: boolean;
  from: number;
  to: number;
  consumeTrailingChar?: string;
  candidates: SmartTypeCandidate[];
  selectedIndex: number;
  dismissedAtPos: number | null;
}

const CLOSED_SMARTTYPE: SmartTypePopupState = {
  open: false,
  from: 0,
  to: 0,
  candidates: [],
  selectedIndex: 0,
  dismissedAtPos: null,
};

const smartTypeMoveSelection = StateEffect.define<number>();
const smartTypeDismiss = StateEffect.define<number>();

// Weakly cache Fountain SmartType dictionary per immutable CM6 Text instance
const fountainDictCache = new WeakMap<EditorState['doc'], FountainSmartType>();

function getCachedFountainSmartType(doc: EditorState['doc']): FountainSmartType {
  const existing = fountainDictCache.get(doc);
  if (existing) return existing;
  const computed = extractFountainSmartType(doc.toString());
  fountainDictCache.set(doc, computed);
  return computed;
}

const DEFAULT_FT_EXTENSIONS = ['O.S.', 'V.O.', "CONT'D", 'O.C.', 'FILTERED', 'PRE-LAP'];
const DEFAULT_FT_TRANSITIONS = [
  'CUT TO:',
  'SMASH CUT TO:',
  'MATCH CUT TO:',
  'DISSOLVE TO:',
  'FADE OUT.',
  'FADE IN:',
  'FADE TO BLACK.',
  'INTERCUT WITH:',
];
const DEFAULT_FT_TIMES = [
  'DAY',
  'NIGHT',
  'CONTINUOUS',
  'LATER',
  'MOMENTS LATER',
  'DAWN',
  'DUSK',
  'SAME',
];

function computeSmartTypeMatch(state: EditorState): SmartTypeMatch | null {
  const config = state.field(cadenceConfigField, false);
  const docKind = config?.docKind ?? 'markdown';
  if (docKind !== 'fountain' && docKind !== 'av') return null;

  const main = state.selection.main;
  if (!main.empty) return null;

  const pos = main.head;
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);

  // ---------- AV SCRIPT (.av.md) CUE AUTOCOMPLETE ----------
  if (docKind === 'av') {
    // Trigger 1: `[` at start of line (with optional partial tag letters)
    const bracketMatch = before.match(/^(\s*)\[([A-Za-z\s-]*)$/);
    // Trigger 2: `/` at start of line or after whitespace (slash cue command)
    const slashMatch = !bracketMatch ? before.match(/(^|\s)\/([A-Za-z\s-]*)$/) : null;

    if (!bracketMatch && !slashMatch) return null;

    const query = (bracketMatch ? bracketMatch[2] : slashMatch![2]).trim().toUpperCase();
    const triggerStart = bracketMatch
      ? line.from + bracketMatch[1].length
      : pos - (slashMatch![2].length + 1);

    const matched = AV_CUE_TYPES.filter(
      (cue) =>
        !query ||
        cue.id.includes(query) ||
        cue.label.includes(query) ||
        cue.description.toUpperCase().includes(query)
    );
    if (matched.length === 0) return null;

    const candidates: SmartTypeCandidate[] = matched.map((cue) => {
      if (cue.id === 'PAUSE') {
        const snippet = '[PAUSE: 2s]';
        return {
          id: `av-${cue.id}`,
          label: cue.label,
          badge: cue.id,
          detail: cue.description,
          tone: cue.tone,
          insert: snippet,
          cursorOffset: 8, // selects "2s" inside [PAUSE: 2s]
          selectionEndOffset: 10,
        };
      }
      const snippet = `[${cue.id}: ]`;
      return {
        id: `av-${cue.id}`,
        label: cue.label,
        badge: cue.id,
        detail: cue.description,
        tone: cue.tone,
        insert: snippet,
        cursorOffset: snippet.length - 1, // places caret right inside `[VISUAL: |]`
      };
    });

    return {
      from: triggerStart,
      to: pos,
      consumeTrailingChar: bracketMatch ? ']' : undefined,
      candidates,
    };
  }

  // ---------- FOUNTAIN (.fountain) SMARTTYPE ----------
  if (docKind === 'fountain') {
    const trimmedBefore = before.trimStart();
    if (!trimmedBefore) return null;

    // 1. Transitions after `>` (not centered `> ... <`)
    if (trimmedBefore.startsWith('>') && !line.text.trim().endsWith('<')) {
      const smartType = getCachedFountainSmartType(state.doc);
      const afterArrow = trimmedBefore.slice(1).trimStart().toUpperCase();
      const pool = Array.from(new Set([...smartType.transitions, ...DEFAULT_FT_TRANSITIONS]));
      const filtered = pool.filter((t) => !afterArrow || t.includes(afterArrow)).slice(0, 8);
      if (filtered.length === 0) return null;

      const replaceFrom = line.from + (before.length - trimmedBefore.length);
      return {
        from: replaceFrom,
        to: pos,
        candidates: filtered.map((t) => ({
          id: `ft-trans-${t}`,
          label: t,
          badge: 'TRANS',
          insert: `> ${t}`,
        })),
      };
    }

    // 2. Character extension inside `(` — e.g. `MAYA (V` or `(` on line after character
    const parenExtMatch = before.match(/^([A-Z][A-Z0-9\s'.-]+\s*)\(([A-Za-z.' -]*)$/);
    if (parenExtMatch) {
      const smartType = getCachedFountainSmartType(state.doc);
      const query = parenExtMatch[2].trim().toUpperCase();
      const pool = Array.from(new Set([...DEFAULT_FT_EXTENSIONS, ...smartType.extensions]));
      const filtered = pool.filter((ext) => !query || ext.startsWith(query)).slice(0, 8);
      if (filtered.length === 0) return null;

      const openParenPos = pos - parenExtMatch[2].length - 1;
      return {
        from: openParenPos,
        to: pos,
        consumeTrailingChar: ')',
        candidates: filtered.map((ext) => ({
          id: `ft-ext-${ext}`,
          label: `(${ext})`,
          badge: 'EXT',
          insert: `(${ext})`,
        })),
      };
    }

    // 3. Scene heading after INT./EXT./EST./INT./EXT./I/E.
    const sceneIntroMatch = before.match(
      /^(\s*)(INT\.\/EXT\.?|INT\/EXT\.?|EXT\.\/INT\.?|I\/E\.?|INT\.|EXT\.|EST\.)\s+(.*)$/i
    );
    if (sceneIntroMatch) {
      const smartType = getCachedFountainSmartType(state.doc);
      const rest = sceneIntroMatch[3];

      // 3a. After ` - ` suggest Time of Day
      const dashMatch = rest.match(/^(.*?\s-\s*)([A-Za-z\s]*)$/);
      if (dashMatch) {
        const todQuery = dashMatch[2].trim().toUpperCase();
        const pool = Array.from(new Set([...smartType.timesOfDay, ...DEFAULT_FT_TIMES]));
        const filtered = pool
          .filter((t) => (!todQuery || t.startsWith(todQuery)) && t !== todQuery)
          .slice(0, 8);
        if (filtered.length === 0) return null;

        const replaceFrom = pos - dashMatch[2].length;
        return {
          from: replaceFrom,
          to: pos,
          candidates: filtered.map((t) => ({
            id: `ft-tod-${t}`,
            label: t,
            badge: 'TIME',
            insert: t,
          })),
        };
      }

      // 3b. Suggest script locations + quick `- DAY` / `- NIGHT` / `- CONTINUOUS`
      const locQuery = rest.trim().toUpperCase();
      const replaceFrom = pos - rest.length;
      const candidates: SmartTypeCandidate[] = [];

      const matchingLocs = smartType.locations
        .filter((loc) => (!locQuery || loc.includes(locQuery)) && loc !== locQuery)
        .slice(0, 6);

      for (const loc of matchingLocs) {
        candidates.push({
          id: `ft-loc-${loc}`,
          label: loc,
          badge: 'LOC',
          detail: 'Scene location',
          insert: `${loc} - `,
        });
      }

      // If user has typed a location name (e.g. `INT. KITCHEN`), offer quick time-of-day completions
      if (locQuery.length >= 2) {
        for (const tod of ['DAY', 'NIGHT', 'CONTINUOUS']) {
          candidates.push({
            id: `ft-loc-tod-${tod}`,
            label: `${locQuery} - ${tod}`,
            badge: 'SCENE',
            insert: `${locQuery} - ${tod}`,
          });
        }
      }

      if (candidates.length === 0) return null;
      return {
        from: replaceFrom,
        to: pos,
        candidates: candidates.slice(0, 8),
      };
    }

    // 4. Character cue after blank line (or line 1) when typing UPPERCASE letters
    const prevBlank = line.number === 1 || state.doc.line(line.number - 1).text.trim() === '';
    if (
      prevBlank &&
      /^[A-Z][A-Z0-9\s'.-]*$/.test(trimmedBefore) &&
      trimmedBefore.length >= 1 &&
      trimmedBefore.length <= 32
    ) {
      const smartType = getCachedFountainSmartType(state.doc);
      const query = trimmedBefore.toUpperCase();
      const replaceFrom = line.from + (before.length - trimmedBefore.length);
      const candidates: SmartTypeCandidate[] = [];

      // Matching script characters
      const matchingChars = smartType.characters
        .filter((ch) => ch.startsWith(query) && ch !== query)
        .slice(0, 6);
      for (const ch of matchingChars) {
        candidates.push({
          id: `ft-char-${ch}`,
          label: ch,
          badge: 'CHAR',
          insert: ch,
        });
      }

      // Also suggest scene intros when typing `I`, `IN`, `INT`, `E`, `EX`, `EXT`
      const matchingIntros = ['INT. ', 'EXT. ', 'INT./EXT. ', 'EST. ', 'I/E. '].filter(
        (intro) => intro.startsWith(query) && intro.trim() !== query
      );
      for (const intro of matchingIntros) {
        candidates.push({
          id: `ft-intro-${intro.trim()}`,
          label: intro.trim(),
          badge: 'SCENE',
          insert: intro,
        });
      }

      if (candidates.length === 0) return null;
      return {
        from: replaceFrom,
        to: pos,
        candidates: candidates.slice(0, 8),
      };
    }
  }

  return null;
}

const smartTypeField = StateField.define<SmartTypePopupState>({
  create() {
    return CLOSED_SMARTTYPE;
  },
  update(value, tr) {
    // Explicit keyboard navigation / dismissal effects
    for (const effect of tr.effects) {
      if (effect.is(smartTypeDismiss)) {
        return {
          ...CLOSED_SMARTTYPE,
          dismissedAtPos: effect.value,
        };
      }
      if (effect.is(smartTypeMoveSelection) && value.open && value.candidates.length > 0) {
        const len = value.candidates.length;
        const nextIdx = (value.selectedIndex + effect.value + len) % len;
        return {
          ...value,
          selectedIndex: nextIdx,
        };
      }
    }

    if (!tr.docChanged && !tr.selection) {
      return value;
    }

    const head = tr.state.selection.main.head;
    if (!tr.docChanged && value.dismissedAtPos === head) {
      return value;
    }

    // Only auto-open on user typing (not programmatic loads, pastes, or mere arrow-key browsing)
    const isUserTyping =
      tr.isUserEvent('input.type') ||
      tr.isUserEvent('delete.backward') ||
      (value.open && tr.docChanged);

    if (!isUserTyping) {
      return value.open ? CLOSED_SMARTTYPE : value;
    }

    const match = computeSmartTypeMatch(tr.state);
    if (!match || match.candidates.length === 0) {
      return CLOSED_SMARTTYPE;
    }

    const clampedIdx = Math.min(value.selectedIndex, match.candidates.length - 1);
    return {
      open: true,
      from: match.from,
      to: match.to,
      consumeTrailingChar: match.consumeTrailingChar,
      candidates: match.candidates,
      selectedIndex: Math.max(0, clampedIdx),
      dismissedAtPos: null,
    };
  },
});

function applySmartTypeCandidate(
  view: EditorView,
  popup: SmartTypePopupState,
  candidateIndex: number
): boolean {
  const candidate = popup.candidates[candidateIndex];
  if (!candidate) return false;

  let replaceTo = popup.to;
  if (
    popup.consumeTrailingChar &&
    replaceTo < view.state.doc.length &&
    view.state.doc.sliceString(replaceTo, replaceTo + 1) === popup.consumeTrailingChar
  ) {
    replaceTo += 1;
  }

  const anchor =
    popup.from +
    (candidate.cursorOffset !== undefined ? candidate.cursorOffset : candidate.insert.length);
  const head =
    candidate.selectionEndOffset !== undefined
      ? popup.from + candidate.selectionEndOffset
      : anchor;

  view.dispatch({
    changes: { from: popup.from, to: replaceTo, insert: candidate.insert },
    selection: { anchor, head },
    effects: smartTypeDismiss.of(head),
    scrollIntoView: true,
    userEvent: 'input.complete',
  });
  view.focus();
  return true;
}

const smartTypeKeymap = Prec.highest(
  keymap.of([
    {
      key: 'ArrowDown',
      run: (view) => {
        const popup = view.state.field(smartTypeField);
        if (!popup.open) return false;
        view.dispatch({ effects: smartTypeMoveSelection.of(1) });
        return true;
      },
    },
    {
      key: 'ArrowUp',
      run: (view) => {
        const popup = view.state.field(smartTypeField);
        if (!popup.open) return false;
        view.dispatch({ effects: smartTypeMoveSelection.of(-1) });
        return true;
      },
    },
    {
      key: 'Enter',
      run: (view) => {
        const popup = view.state.field(smartTypeField);
        if (!popup.open) return false;
        return applySmartTypeCandidate(view, popup, popup.selectedIndex);
      },
    },
    {
      key: 'Tab',
      run: (view) => {
        const popup = view.state.field(smartTypeField);
        if (!popup.open) return false;
        return applySmartTypeCandidate(view, popup, popup.selectedIndex);
      },
    },
    {
      key: 'Escape',
      run: (view) => {
        const popup = view.state.field(smartTypeField);
        if (!popup.open) return false;
        view.dispatch({ effects: smartTypeDismiss.of(view.state.selection.main.head) });
        return true;
      },
    },
  ])
);

const smartTypeMenuPlugin = ViewPlugin.fromClass(
  class {
    view: EditorView;
    dom: HTMLDivElement;

    constructor(view: EditorView) {
      this.view = view;
      this.dom = document.createElement('div');
      this.dom.className = 'cm-smarttype-menu';
      this.dom.setAttribute('role', 'listbox');
      this.dom.setAttribute('aria-label', 'Suggestions');
      this.dom.style.display = 'none';
      this.view.dom.appendChild(this.dom);
    }

    update(update: ViewUpdate) {
      const popup = update.state.field(smartTypeField);
      if (!popup.open || !update.view.hasFocus || popup.candidates.length === 0) {
        this.dom.style.display = 'none';
        return;
      }

      this.render(popup);
      this.position(popup.from);
    }

    render(popup: SmartTypePopupState) {
      this.dom.innerHTML = '';

      popup.candidates.forEach((cand, idx) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `cm-smarttype-item${idx === popup.selectedIndex ? ' is-selected' : ''}`;
        if (cand.tone) {
          item.setAttribute('data-tone', cand.tone);
        }
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', idx === popup.selectedIndex ? 'true' : 'false');

        if (cand.badge) {
          const badge = document.createElement('span');
          badge.className = 'cm-smarttype-badge';
          badge.textContent = cand.badge;
          item.appendChild(badge);
        }

        const label = document.createElement('span');
        label.className = 'cm-smarttype-label';
        label.textContent = cand.label;
        item.appendChild(label);

        if (cand.detail) {
          const detail = document.createElement('span');
          detail.className = 'cm-smarttype-detail';
          detail.textContent = cand.detail;
          item.appendChild(detail);
        }

        item.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          applySmartTypeCandidate(this.view, popup, idx);
        });

        this.dom.appendChild(item);
      });

      const hint = document.createElement('div');
      hint.className = 'cm-smarttype-hint';
      hint.textContent = '↑↓ navigate · ↵ or Tab insert · Esc dismiss';
      this.dom.appendChild(hint);

      this.dom.style.display = 'block';
    }

    position(anchorPos: number) {
      this.view.requestMeasure({
        read: (v) => {
          const clamped = Math.max(0, Math.min(v.state.doc.length, anchorPos));
          return v.coordsAtPos(clamped);
        },
        write: (coords) => {
          if (!coords) {
            this.dom.style.display = 'none';
            return;
          }
          const menuWidth = this.dom.offsetWidth || 260;
          const menuHeight = this.dom.offsetHeight || 220;
          const vw = window.innerWidth;
          const vh = window.innerHeight;

          const left = Math.max(12, Math.min(vw - menuWidth - 12, coords.left));
          const placeAbove = coords.bottom + menuHeight + 16 > vh && coords.top - menuHeight - 12 > 12;
          const top = placeAbove ? coords.top - menuHeight - 6 : coords.bottom + 6;

          this.dom.style.position = 'fixed';
          this.dom.style.left = `${Math.round(left)}px`;
          this.dom.style.top = `${Math.round(top)}px`;
          this.dom.classList.toggle('is-above', placeAbove);
        },
      });
    }

    destroy() {
      this.dom.remove();
    }
  }
);

export const smartTypeExtension: Extension = [
  smartTypeField,
  smartTypeKeymap,
  smartTypeMenuPlugin,
];

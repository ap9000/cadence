import type { AppPreferences } from '../types';

export type ShortcutActionId =
  | 'toggle-sidebar'
  | 'toggle-inspector'
  | 'toggle-preview'
  | 'toggle-split'
  | 'toggle-format-bar'
  | 'toggle-appearance'
  | 'toggle-raw-source'
  | 'cycle-focus-mode'
  | 'new-document'
  | 'quick-switcher'
  | 'search-library'
  | 'quick-capture'
  | 'daily-note'
  | 'vault-tasks'
  | 'toggle-scratchpad'
  | 'toggle-star-doc'
  | 'open-history'
  | 'open-publish'
  | 'open-teleprompter'
  | 'match-voice'
  | 'open-settings';

export type ShortcutCategory = 'Panes & Layout' | 'Documents & Notes' | 'Writing & Tools';

export interface ShortcutDefinition {
  id: ShortcutActionId;
  label: string;
  category: ShortcutCategory;
  defaultBinding: string;
  description?: string;
}

/**
 * Single source of truth for all app-level pane & action shortcuts.
 * Actions whose letter overlaps common formatting (`Mod+B` Bold, `Mod+U` Underline,
 * `Mod+A` Select All, `Mod+F` Find, `Mod+L` Checkbox, `Mod+S` Save, `Mod+P` Print,
 * `Mod+D` Multi-cursor) use `Shift` by default so prose formatting never collides.
 */
export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  // Panes & Layout
  {
    id: 'toggle-sidebar',
    label: 'Toggle Left Sidebar (Library)',
    category: 'Panes & Layout',
    defaultBinding: 'Mod+Shift+B',
    description: 'Uses Shift so Cmd/Ctrl+B stays Bold',
  },
  {
    id: 'toggle-inspector',
    label: 'Toggle Right Panel (Inspector & AI)',
    category: 'Panes & Layout',
    defaultBinding: 'Mod+J',
  },
  {
    id: 'toggle-preview',
    label: 'Toggle Preview Pane',
    category: 'Panes & Layout',
    defaultBinding: 'Mod+E',
  },
  {
    id: 'toggle-split',
    label: 'Toggle Split Document Pane',
    category: 'Panes & Layout',
    defaultBinding: 'Mod+Shift+\\',
  },
  {
    id: 'toggle-format-bar',
    label: 'Toggle Formatting Bar (BIU)',
    category: 'Panes & Layout',
    defaultBinding: 'Mod+Shift+U',
    description: 'Uses Shift so Cmd/Ctrl+U stays Underline',
  },
  {
    id: 'toggle-appearance',
    label: 'Open Appearance & Themes (Aa)',
    category: 'Panes & Layout',
    defaultBinding: 'Mod+Shift+A',
    description: 'Uses Shift so Cmd/Ctrl+A stays Select All',
  },
  {
    id: 'toggle-raw-source',
    label: 'Toggle Raw Source / Live Preview',
    category: 'Panes & Layout',
    defaultBinding: 'Mod+/',
  },
  {
    id: 'cycle-focus-mode',
    label: 'Cycle Focus Mode',
    category: 'Panes & Layout',
    defaultBinding: 'Mod+Shift+D',
  },

  // Documents & Notes
  {
    id: 'new-document',
    label: 'New Prose Document',
    category: 'Documents & Notes',
    defaultBinding: 'Mod+N',
  },
  {
    id: 'quick-switcher',
    label: 'Quick Switcher & Command Palette',
    category: 'Documents & Notes',
    defaultBinding: 'Mod+K',
  },
  {
    id: 'search-library',
    label: 'Search Library',
    category: 'Documents & Notes',
    defaultBinding: 'Mod+Shift+F',
  },
  {
    id: 'quick-capture',
    label: 'Quick Capture Note',
    category: 'Documents & Notes',
    defaultBinding: 'Mod+Shift+N',
  },
  {
    id: 'daily-note',
    label: "Open Today's Daily Note",
    category: 'Documents & Notes',
    defaultBinding: 'Mod+Shift+Y',
  },
  {
    id: 'vault-tasks',
    label: 'Tasks Across Notes',
    category: 'Documents & Notes',
    defaultBinding: 'Mod+Shift+L',
  },
  {
    id: 'toggle-scratchpad',
    label: 'Toggle Persistent Scratchpad',
    category: 'Documents & Notes',
    defaultBinding: 'Mod+Shift+S',
  },
  {
    id: 'toggle-star-doc',
    label: 'Star / Unstar Active Document',
    category: 'Documents & Notes',
    defaultBinding: 'Mod+Alt+S',
  },

  // Writing & Tools
  {
    id: 'open-history',
    label: 'History & Backups',
    category: 'Writing & Tools',
    defaultBinding: 'Mod+Shift+H',
  },
  {
    id: 'open-publish',
    label: 'Publish & Export',
    category: 'Writing & Tools',
    defaultBinding: 'Mod+Shift+P',
  },
  {
    id: 'open-teleprompter',
    label: 'Live Teleprompter',
    category: 'Writing & Tools',
    defaultBinding: 'Mod+Shift+T',
  },
  {
    id: 'match-voice',
    label: 'AI: Match My Voice',
    category: 'Writing & Tools',
    defaultBinding: 'Mod+Shift+J',
  },
  {
    id: 'open-settings',
    label: 'Open Settings',
    category: 'Writing & Tools',
    defaultBinding: 'Mod+,',
  },
];

export const SHORTCUT_BY_ID: Record<ShortcutActionId, ShortcutDefinition> = Object.fromEntries(
  SHORTCUT_DEFINITIONS.map((d) => [d.id, d])
) as Record<ShortcutActionId, ShortcutDefinition>;

export const SHORTCUT_CATEGORIES: ShortcutCategory[] = [
  'Panes & Layout',
  'Documents & Notes',
  'Writing & Tools',
];

export interface ParsedShortcut {
  mod: boolean;
  shift: boolean;
  alt: boolean;
  key: string; // normalized lowercase key, e.g. 'b', '\\', '/', ',', '1'
}

const CODE_TO_KEY: Record<string, string> = {
  Backslash: '\\',
  Slash: '/',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Space: 'space',
};

const KEY_TO_CODE: Record<string, string> = Object.fromEntries(
  Object.entries(CODE_TO_KEY).map(([code, key]) => [key, code])
);

const MODIFIER_KEYS = new Set(['meta', 'control', 'shift', 'alt', 'os', 'altgraph']);

export function parseShortcut(binding: string): ParsedShortcut | null {
  const trimmed = binding.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  let mod = false;
  let shift = false;
  let alt = false;
  let key = '';

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'mod' || lower === 'cmd' || lower === 'meta' || lower === 'ctrl') {
      mod = true;
    } else if (lower === 'shift') {
      shift = true;
    } else if (lower === 'alt' || lower === 'opt' || lower === 'option') {
      alt = true;
    } else {
      key = lower;
    }
  }

  if (!key) return null;
  return { mod, shift, alt, key };
}

export function serializeShortcut(parsed: ParsedShortcut): string {
  const parts: string[] = [];
  if (parsed.mod) parts.push('Mod');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  const displayKey = parsed.key.length === 1 ? parsed.key.toUpperCase() : parsed.key;
  parts.push(displayKey);
  return parts.join('+');
}

/**
 * Resolves the active binding for `actionId` from user overrides or default.
 * An explicit empty string (`""`) means the user intentionally unbound the action.
 */
export function getShortcutBinding(
  actionId: ShortcutActionId,
  prefs?: Pick<AppPreferences, 'keybindings'>
): string {
  const custom = prefs?.keybindings?.[actionId];
  if (typeof custom === 'string') return custom;
  return SHORTCUT_BY_ID[actionId].defaultBinding;
}

/**
 * Formats a canonical shortcut binding for UI display (tooltips, menus, Command Palette).
 */
export function formatShortcut(binding: string, isMac: boolean): string {
  const parsed = parseShortcut(binding);
  if (!parsed) return '';

  const keyLabel =
    parsed.key === 'space'
      ? 'Space'
      : parsed.key.length === 1
        ? parsed.key.toUpperCase()
        : parsed.key[0].toUpperCase() + parsed.key.slice(1);

  if (isMac) {
    // Standard Apple HIG symbol ordering: ⌥ ⇧ ⌘ Key
    let out = '';
    if (parsed.alt) out += '⌥';
    if (parsed.shift) out += '⇧';
    if (parsed.mod) out += '⌘';
    return `${out}${keyLabel}`;
  }

  const parts: string[] = [];
  if (parsed.mod) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  parts.push(keyLabel);
  return parts.join('+');
}

export function formatActionShortcut(
  actionId: ShortcutActionId,
  prefs: Pick<AppPreferences, 'keybindings'> | undefined,
  isMac: boolean
): string {
  return formatShortcut(getShortcutBinding(actionId, prefs), isMac);
}

/**
 * Appends the live active shortcut in parentheses for button hover tooltips,
 * e.g. `"Show Library (⇧⌘B)"` — never hardcoded, updates instantly when customized.
 */
export function formatTooltipWithShortcut(
  label: string,
  actionId: ShortcutActionId,
  prefs: Pick<AppPreferences, 'keybindings'> | undefined,
  isMac: boolean
): string {
  const formatted = formatActionShortcut(actionId, prefs, isMac);
  return formatted ? `${label} (${formatted})` : label;
}

function normalizeEventKey(e: KeyboardEvent): string | null {
  // Prefer physical `e.code` for letters, digits, and punctuation so macOS Option/Alt
  // character remapping (e.g. Option+S -> 'ß', Shift+\ -> '|') matches reliably.
  if (e.code) {
    if (e.code.startsWith('Key') && e.code.length === 4) {
      return e.code[3].toLowerCase();
    }
    if (e.code.startsWith('Digit') && e.code.length === 6) {
      return e.code[5];
    }
    if (CODE_TO_KEY[e.code]) {
      return CODE_TO_KEY[e.code];
    }
  }
  const k = e.key?.toLowerCase();
  if (!k || MODIFIER_KEYS.has(k)) return null;
  if (k === '|') return '\\';
  if (k === '?') return '/';
  if (k === '<') return ',';
  if (k === '>') return '.';
  return k;
}

export function matchesShortcutEvent(e: KeyboardEvent, binding: string): boolean {
  const parsed = parseShortcut(binding);
  if (!parsed) return false;

  const hasMod = e.metaKey || e.ctrlKey;
  if (hasMod !== parsed.mod) return false;
  if (e.shiftKey !== parsed.shift) return false;
  if (e.altKey !== parsed.alt) return false;

  const eventKey = normalizeEventKey(e);
  if (eventKey === parsed.key) return true;

  // Fallback check on raw e.key / expected code for non-US keyboard layouts
  if (e.key && e.key.toLowerCase() === parsed.key) return true;
  const expectedCode = KEY_TO_CODE[parsed.key];
  if (expectedCode && e.code === expectedCode) return true;

  return false;
}

/**
 * Captures a clean canonical shortcut string from a live `KeyboardEvent` inside the
 * Settings shortcut recorder. Requires `Cmd`/`Ctrl` so plain typing keys aren't hijacked.
 */
export function recordShortcutFromEvent(e: KeyboardEvent): string | null {
  const mod = e.metaKey || e.ctrlKey;
  if (!mod) return null;
  const key = normalizeEventKey(e);
  if (!key || MODIFIER_KEYS.has(key) || key === 'escape' || key === 'tab' || key === 'enter') {
    return null;
  }
  return serializeShortcut({
    mod: true,
    alt: e.altKey,
    shift: e.shiftKey,
    key,
  });
}

/**
 * Returns another action already bound to the same shortcut, if any.
 */
export function findConflictingAction(
  candidateBinding: string,
  excludingId: ShortcutActionId,
  prefs?: Pick<AppPreferences, 'keybindings'>
): ShortcutDefinition | null {
  const parsedCandidate = parseShortcut(candidateBinding);
  if (!parsedCandidate) return null;
  const canonical = serializeShortcut(parsedCandidate);

  for (const def of SHORTCUT_DEFINITIONS) {
    if (def.id === excludingId) continue;
    const current = getShortcutBinding(def.id, prefs);
    const parsedCurrent = parseShortcut(current);
    if (parsedCurrent && serializeShortcut(parsedCurrent) === canonical) {
      return def;
    }
  }
  return null;
}

export function hasCustomShortcuts(prefs?: Pick<AppPreferences, 'keybindings'>): boolean {
  if (!prefs?.keybindings) return false;
  return SHORTCUT_DEFINITIONS.some((def) => {
    const custom = prefs.keybindings?.[def.id];
    return typeof custom === 'string' && custom !== def.defaultBinding;
  });
}

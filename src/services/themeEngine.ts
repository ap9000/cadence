import type {
  AppPreferences,
  CustomThemeOverrides,
  LineSpacingMode,
  PageWidthMode,
  ThemeMode,
} from '../types';

export interface ThemeMeta {
  id: ThemeMode;
  label: string;
  scheme: 'light' | 'dark';
  bg: string;
  ink: string;
  accent: string;
  description: string;
}

/**
 * 10 curated writing themes: 5 light (top row) + 5 dark (bottom row).
 */
export const THEME_CATALOG: ThemeMeta[] = [
  // Light row
  {
    id: 'paper',
    label: 'Paper',
    scheme: 'light',
    bg: '#faf9f6',
    ink: '#1a1a18',
    accent: '#c8553d',
    description: 'Warm alabaster stationery with terracotta accent',
  },
  {
    id: 'light',
    label: 'Light',
    scheme: 'light',
    bg: '#ffffff',
    ink: '#141414',
    accent: '#2563eb',
    description: 'Pure Swiss white with crisp cobalt accent',
  },
  {
    id: 'sepia',
    label: 'Sepia',
    scheme: 'light',
    bg: '#f5efe2',
    ink: '#2b2118',
    accent: '#b85d2b',
    description: 'Warm book-page parchment with burnt sienna accent',
  },
  {
    id: 'sage',
    label: 'Matcha',
    scheme: 'light',
    bg: '#f2f5f1',
    ink: '#1c2720',
    accent: '#2e7a56',
    description: 'Soft botanical linen with deep pine accent',
  },
  {
    id: 'rose-dawn',
    label: 'Dawn',
    scheme: 'light',
    bg: '#faf4ed',
    ink: '#2e2940',
    accent: '#b4637a',
    description: 'Rosé Pine Dawn ivory with warm rose accent',
  },
  // Dark row
  {
    id: 'graphite',
    label: 'Graphite',
    scheme: 'dark',
    bg: '#1a1a1a',
    ink: '#eaeae6',
    accent: '#e07a5f',
    description: 'Soft matte charcoal with coral-amber accent',
  },
  {
    id: 'midnight',
    label: 'Midnight',
    scheme: 'dark',
    bg: '#0d0d0d',
    ink: '#e4e4e0',
    accent: '#9d8df1',
    description: 'Pure quiet OLED black with soft iris accent',
  },
  {
    id: 'nord',
    label: 'Nord',
    scheme: 'dark',
    bg: '#232833',
    ink: '#e5e9f0',
    accent: '#88c0d0',
    description: 'Polar slate blue with crisp frost cyan accent',
  },
  {
    id: 'forest',
    label: 'Pine',
    scheme: 'dark',
    bg: '#131b18',
    ink: '#e2eae4',
    accent: '#6ec297',
    description: 'Deep nocturnal spruce with soft emerald accent',
  },
  {
    id: 'espresso',
    label: 'Espresso',
    scheme: 'dark',
    bg: '#1c1714',
    ink: '#ede3d5',
    accent: '#d99b52',
    description: 'Warm roasted cocoa with burnished gold accent',
  },
];

export const THEME_BY_ID: Record<ThemeMode, ThemeMeta> = Object.fromEntries(
  THEME_CATALOG.map((t) => [t.id, t])
) as Record<ThemeMode, ThemeMeta>;

export interface AccentPreset {
  label: string;
  hex: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { label: 'Terracotta', hex: '#c8553d' },
  { label: 'Cobalt', hex: '#3b82f6' },
  { label: 'Iris', hex: '#9d8df1' },
  { label: 'Pine', hex: '#3f9c6e' },
  { label: 'Amber', hex: '#d99b52' },
  { label: 'Rose', hex: '#c96885' },
];

export const PAGE_WIDTH_PX: Record<PageWidthMode, number> = {
  narrow: 600,
  standard: 680,
  wide: 800,
};

export const LINE_SPACING_VALUE: Record<LineSpacingMode, number> = {
  tight: 1.58,
  calm: 1.82,
  airy: 2.04,
};

const CUSTOM_THEME_CSS_VARS = [
  '--bg-canvas',
  '--bg-surface',
  '--bg-sidebar',
  '--bg-elevated',
  '--bg-hover',
  '--bg-active',
  '--bg-selection',
  '--ink-primary',
  '--ink-secondary',
  '--ink-muted',
  '--ink-faint',
  '--ink-syntax',
  '--border-hairline',
  '--border-strong',
  '--accent',
  '--accent-soft',
  '--accent-ink',
  '--accent-highlight',
  '--accent-highlight-soft',
  '--caret-color',
  '--focus-ring',
  '--revision-star',
  '--shadow-popover',
] as const;

export function normalizeHex(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`.toLowerCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(s)) {
    return `#${s}`.toLowerCase();
  }
  return null;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

export function mixHex(hexA: string, hexB: string, weightB: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const w = Math.max(0, Math.min(1, weightB));
  return rgbToHex(r1 + (r2 - r1) * w, g1 + (g2 - g1) * w, b1 + (b2 - b1) * w);
}

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function isDarkHex(hex: string): boolean {
  return relativeLuminance(hex) < 0.32;
}

export function hasCustomAppearance(prefs: Pick<AppPreferences, 'customTheme' | 'pageWidth' | 'lineSpacing'>): boolean {
  const c = prefs.customTheme;
  const hasColors = Boolean(
    normalizeHex(c?.canvas) || normalizeHex(c?.ink) || normalizeHex(c?.accent)
  );
  const hasGeometry =
    (prefs.pageWidth && prefs.pageWidth !== 'standard') ||
    (prefs.lineSpacing && prefs.lineSpacing !== 'calm');
  return Boolean(hasColors || hasGeometry);
}

/**
 * Pure computation of derived CSS variables from a base theme + optional simple custom overrides.
 */
export function computeThemeOverrides(
  baseThemeId: ThemeMode,
  custom?: CustomThemeOverrides
): { colorScheme: 'light' | 'dark'; vars: Record<string, string> } {
  const base = THEME_BY_ID[baseThemeId] ?? THEME_BY_ID.paper;
  const customCanvas = normalizeHex(custom?.canvas);
  const customInk = normalizeHex(custom?.ink);
  const customAccent = normalizeHex(custom?.accent);

  const effectiveCanvas = customCanvas ?? base.bg;
  const dark = customCanvas ? isDarkHex(customCanvas) : base.scheme === 'dark';
  const colorScheme: 'light' | 'dark' = dark ? 'dark' : 'light';

  // Auto-contrast safeguard: if user picks a dark canvas on a light base theme (or vice versa)
  // without specifying a custom ink, automatically pick a clean high-contrast ink.
  const effectiveInk =
    customInk ??
    (customCanvas && dark !== (base.scheme === 'dark')
      ? dark
        ? '#eaeae6'
        : '#1a1a18'
      : base.ink);

  const vars: Record<string, string> = {};

  if (customCanvas) {
    const surface = dark
      ? mixHex(effectiveCanvas, '#000000', 0.24)
      : mixHex(effectiveCanvas, '#000000', 0.036);
    const elevated = dark
      ? mixHex(effectiveCanvas, '#ffffff', 0.06)
      : mixHex(effectiveCanvas, '#ffffff', 0.55);

    vars['--bg-canvas'] = effectiveCanvas;
    vars['--bg-surface'] = surface;
    vars['--bg-sidebar'] = surface;
    vars['--bg-elevated'] = elevated;
    vars['--bg-hover'] = dark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(24, 24, 22, 0.045)';
    vars['--bg-active'] = dark ? 'rgba(255, 255, 255, 0.095)' : 'rgba(24, 24, 22, 0.08)';
    vars['--border-hairline'] = dark ? 'rgba(255, 255, 255, 0.075)' : 'rgba(24, 24, 22, 0.075)';
    vars['--border-strong'] = dark ? 'rgba(255, 255, 255, 0.15)' : 'rgba(24, 24, 22, 0.15)';
    vars['--shadow-popover'] = dark
      ? '0 18px 44px rgba(0, 0, 0, 0.55), 0 1px 2px rgba(0, 0, 0, 0.35)'
      : '0 12px 32px rgba(20, 19, 16, 0.085), 0 1px 2px rgba(20, 19, 16, 0.05)';
  }

  if (customInk || (customCanvas && dark !== (base.scheme === 'dark'))) {
    vars['--ink-primary'] = effectiveInk;
    vars['--ink-secondary'] = mixHex(effectiveInk, effectiveCanvas, 0.28);
    vars['--ink-muted'] = mixHex(effectiveInk, effectiveCanvas, 0.44);
    vars['--ink-syntax'] = mixHex(effectiveInk, effectiveCanvas, 0.58);
    vars['--ink-faint'] = mixHex(effectiveInk, effectiveCanvas, 0.76);
    vars['--accent'] = effectiveInk;
    vars['--accent-soft'] = hexToRgba(effectiveInk, dark ? 0.09 : 0.065);
    vars['--accent-ink'] = dark ? mixHex(effectiveCanvas, '#000000', 0.3) : effectiveCanvas;
  }

  if (customAccent) {
    vars['--accent-highlight'] = customAccent;
    vars['--accent-highlight-soft'] = hexToRgba(customAccent, dark ? 0.17 : 0.11);
    vars['--bg-selection'] = hexToRgba(customAccent, dark ? 0.24 : 0.15);
    vars['--caret-color'] = customAccent;
    vars['--focus-ring'] = hexToRgba(customAccent, dark ? 0.62 : 0.52);
    vars['--revision-star'] = customAccent;
  }

  return { colorScheme, vars };
}

/**
 * Applies active theme, color scheme, custom color overrides, page width, and line spacing to `:root`.
 */
export function applyThemeToDocument(
  prefs: Pick<AppPreferences, 'theme' | 'customTheme' | 'pageWidth' | 'lineSpacing'>
): void {
  const root = document.documentElement;
  const themeId: ThemeMode = THEME_BY_ID[prefs.theme] ? prefs.theme : 'paper';
  root.setAttribute('data-theme', themeId);

  const { colorScheme, vars } = computeThemeOverrides(themeId, prefs.customTheme);
  root.setAttribute('data-color-scheme', colorScheme);
  root.style.colorScheme = colorScheme;

  for (const key of CUSTOM_THEME_CSS_VARS) {
    if (vars[key]) {
      root.style.setProperty(key, vars[key]);
    } else {
      root.style.removeProperty(key);
    }
  }

  const widthPx = PAGE_WIDTH_PX[prefs.pageWidth ?? 'standard'] ?? PAGE_WIDTH_PX.standard;
  root.style.setProperty('--measure-width', `${widthPx}px`);

  const lineHeight = LINE_SPACING_VALUE[prefs.lineSpacing ?? 'calm'] ?? LINE_SPACING_VALUE.calm;
  root.style.setProperty('--editor-line-height', String(lineHeight));
}

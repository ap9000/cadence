import type {
  AIProviderSettings,
  AppPreferences,
  CustomCheck,
  DocKind,
  SidecarMetadata,
  VoiceProfile,
  WorkspaceDocument,
} from '../types';

export function detectDocKind(path: string): DocKind {
  const lower = path.toLowerCase();
  if (lower.endsWith('.fountain')) return 'fountain';
  if (lower.endsWith('.av.md')) return 'av';
  return 'markdown';
}

export function getFolderFromPath(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? '' : path.slice(0, idx);
}

export function getNameFromPath(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? path : path.slice(idx + 1);
}

export const DEFAULT_VOICES: VoiceProfile[] = [
  {
    id: 'voice-quiet-essayist',
    name: 'Quiet Essayist',
    tagline: 'Clear, grounded, dry warmth — zero corporate gloss',
    tone: 'Observant, calm, slightly wry, concrete rather than abstract.',
    rhythm: 'Mix short declarative punch lines (4–8 words) with medium rhythmic sentences (14–22 words).',
    povAndDiction: 'Direct second-person or first-person. Prefer plain Anglo-Saxon nouns and active verbs.',
    bannedPatterns: [
      'delve into',
      'in today\'s fast-paced world',
      'tapestry',
      'game-changer',
      'unlock the power',
      'it is important to note',
    ],
    sampleExcerpt:
      'The hardest part of writing is hearing yourself think. Good tools disappear when your hands hit the keys.',
  },
  {
    id: 'voice-night-shift',
    name: 'Night Shift — Dialogue',
    tagline: 'Sparse, pressurized, subtext-driven thriller dialogue',
    tone: 'Understated tension. Characters withhold more than they explain.',
    rhythm: 'Clipped exchanges. Rarely more than two lines per speech. Let action lines carry emotion.',
    povAndDiction: 'Procedural, grounded, everyday speech. No melodrama or "As you know, Bob" exposition.',
    bannedPatterns: [
      'wait a second',
      'what are you saying',
      'we have to stop this',
      'somehow',
    ],
    sampleExcerpt:
      'MARA: And if Pasadena tells us to wipe the drive?\nDEVON: Then we definitely go home.',
    isCharacterVoice: true,
  },
  {
    id: 'voice-spoken-host',
    name: 'Spoken Video Host',
    tagline: 'Conversational cadence built for the ear (~145 WPM)',
    tone: 'Curious, direct, authoritative without sounding scripted or hype-driven.',
    rhythm: 'Short spoken clauses with natural breath pauses. Avoid stacked subordinate clauses.',
    povAndDiction: 'Use contractions naturally. Write for spoken clarity, not academic footnotes.',
    bannedPatterns: [
      'without further ado',
      'smash that',
      'let\'s dive right in',
      'in this video we will explore',
    ],
    sampleExcerpt:
      'Every five years, a shiny new notes app promises to become your second brain. Five years later, half your drafts are trapped behind a broken export button.',
  },
];

export const SEED_DOCUMENTS: WorkspaceDocument[] = [
  {
    path: 'Essays/On Quiet Software.md',
    name: 'On Quiet Software.md',
    folder: 'Essays',
    kind: 'markdown',
    updatedAt: '2026-12-23T18:10:00.000Z',
    content: `# On Quiet Software

Most writing tools are built like cockpits. They surround a blank page with formatting ribbons, floating comments, AI chat drawers, and notification badges—as if the hardest part of writing were finding the bold button.

It never was. The hardest part of writing is hearing yourself think.

## Why Plain Text Still Wins

A plain-text file written in 1996 opens effortlessly today. It does not require a subscription, an internet connection, or an export wizard. When your essays, scripts, and half-formed notes live as real files in a folder on your own drive, the software becomes a lens rather than a landlord.

> Good tools disappear when your hands hit the keys. They only return when you pause to revise.

## Keeping Your Voice in the Age of AI

The problem with most AI writing assistants is not that they write badly—it is that they write *smoothly*. They sand down every jagged rhythm, replace specific nouns with polite abstractions, and turn every paragraph into the same earnest newsletter cadence.

If you want AI to actually sharpen your work, you have to flip the relationship:

- **Define your voice explicitly.** Sentence rhythm, favorite turns of phrase, and words you refuse to use.
- **Ask for editorial passes, not ghostwriting.** Margin notes, dialogue subtext checks, and line-level tightening you can inspect as a diff.
- **Track authorship honestly.** Knowing which lines are yours and which lines were nudged by a model keeps you in the driver's seat.

Draft quickly. Edit ruthlessly. Keep the room quiet.`,
  },
  {
    path: 'Scripts/Night Shift.fountain',
    name: 'Night Shift.fountain',
    folder: 'Scripts',
    kind: 'fountain',
    updatedAt: '2026-12-23T18:20:00.000Z',
    content: `Title: NIGHT SHIFT
Credit: Written by
Author: A. Rivera
Draft date: December 2026
Contact: studio@cadence.local

FADE IN:

INT. OBSERVATORY CONTROL ROOM - NIGHT

Rain taps steadily against a dome of dark glass. Three monitors cast pale amber light across MARA CHEN (38), sharp-eyed, sleeves rolled, nursing cold tea.

An analog printer chugs to life on the far desk. Paper feeds out in jagged bursts.

Mara doesn't look up from her notebook.

MARA
If that's calibration noise again, I'm unplugging it.

DEVON (O.S.)
(muffled, from the hallway)
It's not calibration.

The heavy door swings open. DEVON BROOKS (31) steps in carrying two soggy cardboard boxes and a battered thermos. He drops the boxes beside the rack and tears the printout from the roller.

DEVON
Look at the timestamp. Four minutes ahead of the relay.

Mara finally glances over. Her pen stops mid-word.

MARA
(quietly)
Show me.

She crosses the room, taking the slip of thermal paper. A crisp sine wave sits in the middle of static—clean, deliberate, impossible.

EXT. MOUNTAIN ACCESS ROAD - CONTINUOUS

Headlights sweep through wet pines. A silver sedan climbs the switchbacks toward the observatory, tires hissing over soaked gravel.

INT. OBSERVATORY CONTROL ROOM - NIGHT

Devon leans against the console, watching Mara's face.

DEVON
We log it, we call Pasadena, we go home. That's the protocol.

MARA
And if Pasadena tells us to wipe the drive?

DEVON
Then we definitely go home.

Mara folds the printout once, sharply, and slips it into her jacket pocket.

MARA
Turn off the exterior floodlights.

CUT TO BLACK.`,
  },
  {
    path: 'Scripts/Why Plain Text Wins.av.md',
    name: 'Why Plain Text Wins.av.md',
    folder: 'Scripts',
    kind: 'av',
    updatedAt: '2026-12-23T18:25:00.000Z',
    content: `# Why Plain Text Outlives Every App

## 01 — Cold Open / Hook

[VISUAL: Tight overhead shot of a clean desk. A single mechanical keyboard and a laptop showing a quiet monospace page.]

Every five years, a shiny new notes app promises to become your second brain. Five years later, half your drafts are trapped behind a broken export button.

[B-ROLL: Quick montage of bloated toolbars, loading spinners, and "Upgrade to export PDF" popups.]

There is a quieter way to work—one that screenwriters, novelists, and engineers have trusted for decades.

## 02 — The Core Idea

[VISUAL: Split screen — raw plain text on the left, beautifully typeset essay and Courier screenplay on the right.]

Plain text separates *what you wrote* from *how it looks*. Write an essay in Markdown. Write a screenplay in Fountain. Write a video script like this one with bracketed visual cues.

[SFX: Soft typewriter carriage click.]

Everything stays readable in any editor, searchable by your operating system, and backed up with a single folder copy.

## 03 — Voice Over Autopilot

[VISUAL: Highlighting a cluttered paragraph, triggering the inline diff card, accepting a tighter rewrite.]

When you bring AI into a writing studio, it shouldn't write *for* you. It should work like a sharp line editor—flagging flat pacing, testing how dialogue lands out loud, and respecting your voice profile instead of flattening it.

## 04 — Outro

[VISUAL: Slow pull-back as the sidebar fades away, leaving only the blinking cursor.]

Own your files. Protect your cadence. Let the software get out of the way.`,
  },
  {
    path: 'Notes/Character Bible - Night Shift.md',
    name: 'Character Bible - Night Shift.md',
    folder: 'Notes',
    kind: 'markdown',
    updatedAt: '2026-12-23T18:15:00.000Z',
    content: `# Character Bible — Night Shift

Pin this document as **AI Context** while editing \`Night Shift.fountain\` so dialogue checks stay consistent with each character's voice.

## MARA CHEN (38)
- **Role:** Lead night-shift astronomer.
- **Voice & Cadence:** Economical, dry, allergic to melodrama. Speaks in short declarative sentences. Uses understatement when stressed.
- **Never says:** Flowery speeches, tech-jargon exposition dumps, "Wait a second, what if..."

## DEVON BROOKS (31)
- **Role:** Operations technician.
- **Voice & Cadence:** Pragmatic, slightly wry, grounds tense scenes with procedural realism. Deflects fear with deadpan humor.
- **Dynamic with Mara:** Loyal but cautious—follows protocol until Mara's quiet certainty overrides him.`,
  },
];

export const DEFAULT_CUSTOM_CHECKS: CustomCheck[] = [
  {
    id: 'check-cliches-filler',
    name: 'Clichés & Filler',
    instruction:
      'Flag tired idioms, throat-clearing openers, hedge words, weak intensifiers, and generic AI-sounding phrasing. Suggest concrete, vivid replacements that preserve the writer’s voice.',
    builtIn: true,
  },
  {
    id: 'check-brevity-rhythm',
    name: 'Brevity & Rhythm',
    instruction:
      'Identify bloated sentences, redundant clauses, and monotonous cadence stretches where cutting 15–30% or varying sentence length will sharpen momentum.',
    builtIn: true,
  },
  {
    id: 'check-logical-gaps',
    name: 'Logical Gaps',
    instruction:
      'Spot unsupported leaps, missing transitions, muddled cause-and-effect, or unresolved setup/payoff beats without rewriting the draft.',
    builtIn: true,
  },
  {
    id: 'check-spoken-flow',
    name: 'Spoken Flow',
    instruction:
      'Check how lines land out loud at ~145 WPM. Flag tongue-twisters, overlong single-breath sentences (>22 spoken words), awkward contractions, and visual-to-spoken mismatches.',
    builtIn: true,
  },
];

export const DEFAULT_SIDECAR_META: SidecarMetadata = {
  version: 1,
  docs: {
    'Essays/On Quiet Software.md': {
      favorite: true,
      tags: ['essay', 'craft'],
      voiceProfileId: 'voice-quiet-essayist',
    },
    'Scripts/Night Shift.fountain': {
      favorite: true,
      tags: ['screenplay', 'sci-fi'],
      voiceProfileId: 'voice-night-shift',
    },
    'Scripts/Why Plain Text Wins.av.md': {
      tags: ['video', 'youtube'],
      voiceProfileId: 'voice-spoken-host',
    },
    'Notes/Character Bible - Night Shift.md': {
      pinnedContext: true,
      tags: ['reference', 'night-shift'],
    },
  },
  voices: DEFAULT_VOICES,
  customChecks: DEFAULT_CUSTOM_CHECKS,
  smartFilters: [],
  recentWorkspaces: [],
};

export const DEFAULT_AI_SETTINGS: AIProviderSettings = {
  activeProvider: 'gemini',
  keys: {
    gemini: '',
    anthropic: '',
    openai: '',
    openrouter: '',
    'openai-compat': '',
  },
  models: {
    'agy-cli': 'default',
    'claude-cli': 'default',
    'codex-cli': 'default',
    'gemini-cli': 'default',
    ollama: 'llama3.2',
    lmstudio: 'default',
    openrouter: 'anthropic/claude-sonnet-5.6',
    gemini: 'gemini-3-flash',
    anthropic: 'claude-sonnet-4-6',
    openai: 'gpt-5.2',
    'openai-compat': 'deepseek-chat',
  },
  temperature: 0.45,
  cliPaths: {},
  localEndpoints: {
    ollama: 'http://127.0.0.1:11434',
    lmstudio: 'http://127.0.0.1:1234',
  },
  openrouterConnected: false,
  openrouterLabel: undefined,
  customBaseUrl: '',
  customModel: '',
  keychainStatus: {},
};

export const DEFAULT_PREFERENCES: AppPreferences = {
  theme: 'paper',
  font: 'mono',
  fontSize: 16,
  focusMode: 'off',
  typewriterScroll: false,
  syntaxHighlight: false,
  styleCheck: false,
  showAuthorship: false,
  showMarkdownSyntax: false,
  speakingWpm: 145,
  autoFadeChrome: true,
  liveFountainLayout: true,
  includeNonPrintingFountain: false,
  smartTypography: false,
  autocorrectSuggestions: true,
  showFrontmatterBar: true,
  wikilinkHoverPreview: true,
  dailyTaskCarryover: true,
  showMenubarTray: false,
  globalQuickCaptureHotkey: false,
  posToggles: {
    noun: true,
    verb: true,
    adj: true,
    adv: true,
    conj: true,
    prep: true,
  },
};

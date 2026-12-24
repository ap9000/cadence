import type {
  AIProviderId,
  AIProviderSettings,
  DocKind,
  EditorialActionId,
  LocalToolsReport,
  MarginNote,
  VoiceProfile,
  WorkspaceDocument,
} from '../types';
import { isTauriRuntime } from './storage';
import { isRemoteCompanionCached, remoteAiComplete } from './remoteClient';
import { computeCadenceStats } from './styleEngine';

interface AiCompletePayload {
  provider: AIProviderId;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  cliPath?: string;
  baseUrl?: string;
}

interface AiCompleteResult {
  text: string;
  model: string;
  provider: AIProviderId;
}

export interface ProviderMeta {
  label: string;
  shortLabel: string;
  kind: 'cli' | 'local-server' | 'oauth' | 'api-key';
  requiresKey: boolean;
  placeholder: string;
  models: string[];
  docsUrl: string;
  description: string;
}

export const PROVIDER_CATALOG: Record<AIProviderId, ProviderMeta> = {
  'agy-cli': {
    label: 'Antigravity CLI (agy)',
    shortLabel: 'agy CLI',
    kind: 'cli',
    requiresKey: false,
    placeholder: '',
    models: ['default'],
    docsUrl: 'https://antigravity.google/docs/cli',
    description: 'Uses your local `agy` CLI login in read-only headless mode.',
  },
  'claude-cli': {
    label: 'Claude Code CLI',
    shortLabel: 'Claude CLI',
    kind: 'cli',
    requiresKey: false,
    placeholder: '',
    models: ['default', 'sonnet', 'opus', 'haiku'],
    docsUrl: 'https://code.claude.com/docs/en/headless',
    description: 'Uses your local `claude` CLI login with file tools disabled.',
  },
  'codex-cli': {
    label: 'Codex CLI',
    shortLabel: 'Codex CLI',
    kind: 'cli',
    requiresKey: false,
    placeholder: '',
    models: ['default', 'gpt-5', 'o3'],
    docsUrl: 'https://developers.openai.com/codex/cli',
    description: 'Uses your local `codex` CLI login in read-only exec mode.',
  },
  'gemini-cli': {
    label: 'Gemini CLI',
    shortLabel: 'Gemini CLI',
    kind: 'cli',
    requiresKey: false,
    placeholder: '',
    models: ['default', 'gemini-2.5-pro', 'gemini-2.5-flash'],
    docsUrl: 'https://geminicli.com',
    description: 'Uses your local `gemini` CLI login in headless mode.',
  },
  ollama: {
    label: 'Ollama (Local)',
    shortLabel: 'Ollama',
    kind: 'local-server',
    requiresKey: false,
    placeholder: '',
    models: ['llama3.2', 'qwen2.5', 'mistral', 'gemma3'],
    docsUrl: 'https://ollama.com',
    description: 'Runs open-weight models locally on your machine — 100% offline.',
  },
  lmstudio: {
    label: 'LM Studio (Local)',
    shortLabel: 'LM Studio',
    kind: 'local-server',
    requiresKey: false,
    placeholder: '',
    models: ['default'],
    docsUrl: 'https://lmstudio.ai',
    description: 'Connects to LM Studio’s local OpenAI-compatible server on port 1234.',
  },
  openrouter: {
    label: 'OpenRouter (1-Click OAuth)',
    shortLabel: 'OpenRouter',
    kind: 'oauth',
    requiresKey: false,
    placeholder: 'sk-or-v1-... (optional manual key)',
    models: [
      'anthropic/claude-sonnet-4',
      'google/gemini-2.5-pro',
      'google/gemini-2.5-flash',
      'openai/gpt-4.1',
    ],
    docsUrl: 'https://openrouter.ai',
    description: 'One-click browser login (PKCE) for Claude, Gemini, and GPT with zero manual key copy.',
  },
  gemini: {
    label: 'Google Gemini API',
    shortLabel: 'Gemini',
    kind: 'api-key',
    requiresKey: true,
    placeholder: 'AIza...',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    docsUrl: 'https://aistudio.google.com/apikey',
    description: 'Direct BYOK Gemini API key.',
  },
  anthropic: {
    label: 'Anthropic API',
    shortLabel: 'Claude',
    kind: 'api-key',
    requiresKey: true,
    placeholder: 'sk-ant-...',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    docsUrl: 'https://console.anthropic.com/settings/keys',
    description: 'Direct BYOK Anthropic API key.',
  },
  openai: {
    label: 'OpenAI API',
    shortLabel: 'OpenAI',
    kind: 'api-key',
    requiresKey: true,
    placeholder: 'sk-...',
    models: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o'],
    docsUrl: 'https://platform.openai.com/api-keys',
    description: 'Direct BYOK OpenAI API key.',
  },
};

export function isAIProviderReady(settings: AIProviderSettings): boolean {
  const provider = settings.activeProvider;
  const meta = PROVIDER_CATALOG[provider];
  if (!meta) return false;
  if (meta.kind === 'cli' || meta.kind === 'local-server') {
    return true;
  }
  if (provider === 'openrouter') {
    return Boolean(settings.openrouterConnected || (settings.keys[provider] || '').trim());
  }
  return Boolean((settings.keys[provider] || '').trim());
}

export async function detectLocalTools(): Promise<LocalToolsReport> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<LocalToolsReport>('detect_local_tools');
  }
  // Browser preview fallback: show clean non-installed state with helpful desktop note
  return {
    tools: [
      {
        id: 'agy-cli',
        kind: 'ai-cli',
        label: 'Antigravity CLI (agy)',
        installed: false,
        ready: false,
        models: ['default'],
        hint: 'Auto-detected automatically in the Cadence desktop app.',
      },
      {
        id: 'claude-cli',
        kind: 'ai-cli',
        label: 'Claude Code CLI',
        installed: false,
        ready: false,
        models: ['default', 'sonnet', 'opus', 'haiku'],
        hint: 'Auto-detected automatically in the Cadence desktop app.',
      },
      {
        id: 'codex-cli',
        kind: 'ai-cli',
        label: 'Codex CLI',
        installed: false,
        ready: false,
        models: ['default', 'gpt-5', 'o3'],
        hint: 'Auto-detected automatically in the Cadence desktop app.',
      },
      {
        id: 'gemini-cli',
        kind: 'ai-cli',
        label: 'Gemini CLI',
        installed: false,
        ready: false,
        models: ['default', 'gemini-2.5-pro', 'gemini-2.5-flash'],
        hint: 'Auto-detected automatically in the Cadence desktop app.',
      },
      {
        id: 'ollama',
        kind: 'ai-server',
        label: 'Ollama (Local)',
        installed: false,
        ready: false,
        models: [],
        hint: 'Auto-detected automatically in the Cadence desktop app.',
      },
      {
        id: 'lmstudio',
        kind: 'ai-server',
        label: 'LM Studio (Local)',
        installed: false,
        ready: false,
        models: [],
        hint: 'Auto-detected automatically in the Cadence desktop app.',
      },
      {
        id: 'gh',
        kind: 'integration-cli',
        label: 'GitHub CLI (gh)',
        installed: false,
        ready: false,
        models: [],
        hint: 'Auto-detected automatically in the Cadence desktop app.',
      },
    ],
    openrouterConnected: false,
    openrouterLabel: null,
    scannedAt: new Date().toISOString(),
  };
}

export async function connectOpenRouterOAuth(): Promise<{ provider: string; accountLabel: string }> {
  if (!isTauriRuntime()) {
    throw new Error(
      'One-click OpenRouter OAuth uses a localhost PKCE callback in the Cadence desktop app. Launch the desktop app or paste an OpenRouter key below.'
    );
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<{ provider: string; accountLabel: string }>('oauth_start_openrouter');
}

export async function disconnectOpenRouterOAuth(): Promise<void> {
  if (!isTauriRuntime()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke<void>('oauth_disconnect', { provider: 'openrouter' });
}

export async function runAICompletion(
  settings: AIProviderSettings,
  systemPrompt: string,
  userPrompt: string,
  maxTokens = 2048
): Promise<AiCompleteResult> {
  if (isRemoteCompanionCached()) {
    return remoteAiComplete({
      systemPrompt,
      userPrompt,
      temperature: settings.temperature,
      maxTokens,
    });
  }

  const provider = settings.activeProvider;
  const meta = PROVIDER_CATALOG[provider];
  const apiKey = (settings.keys[provider] || '').trim();
  const model = settings.models[provider] || meta.models[0] || 'default';

  if (meta.requiresKey && !apiKey) {
    throw new Error(
      `No API key configured for ${meta.label}. Open Settings (⌘,) to add a key or pick a detected local CLI.`
    );
  }

  if (provider === 'openrouter' && !settings.openrouterConnected && !apiKey) {
    throw new Error(
      'OpenRouter is not connected yet. Open Settings (⌘,) and click "Sign in with OpenRouter".'
    );
  }

  const baseUrl =
    provider === 'ollama'
      ? settings.localEndpoints?.ollama
      : provider === 'lmstudio'
        ? settings.localEndpoints?.lmstudio
        : undefined;

  const payload: AiCompletePayload = {
    provider,
    apiKey,
    model,
    systemPrompt,
    userPrompt,
    temperature: settings.temperature,
    maxTokens,
    cliPath: settings.cliPaths?.[provider],
    baseUrl,
  };

  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<AiCompleteResult>('ai_complete', { req: payload });
  }

  if (meta.kind === 'cli' || meta.kind === 'local-server') {
    throw new Error(
      `${meta.label} runs locally via the Cadence desktop app. Launch the Tauri desktop app to invoke local CLIs or Ollama.`
    );
  }

  // Browser preview fallback (direct BYOK request)
  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: { temperature: settings.temperature, maxOutputTokens: maxTokens },
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `Gemini HTTP ${res.status}`);
    const text = (data?.candidates?.[0]?.content?.parts || [])
      .map((p: { text?: string }) => p.text || '')
      .join('');
    return { text, model, provider };
  }

  if (provider === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        temperature: settings.temperature,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `Anthropic HTTP ${res.status}`);
    const text = (data?.content || []).map((b: { text?: string }) => b.text || '').join('');
    return { text, model, provider };
  }

  if (provider === 'openrouter') {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://cadence.studio',
        'X-Title': 'Cadence Studio',
      },
      body: JSON.stringify({
        model,
        temperature: settings.temperature,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `OpenRouter HTTP ${res.status}`);
    const text = data?.choices?.[0]?.message?.content || '';
    return { text, model, provider };
  }

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: settings.temperature,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || `OpenAI HTTP ${res.status}`);
  const text = data?.choices?.[0]?.message?.content || '';
  return { text, model, provider };
}

function buildVoiceBlock(voice?: VoiceProfile): string {
  if (!voice) {
    return 'No explicit Voice Profile selected. Preserve the writer’s natural cadence, vocabulary, and quirks. Never flatten prose into generic corporate or AI-sounding language.';
  }
  return [
    `ACTIVE VOICE PROFILE: "${voice.name}"`,
    `- Tagline: ${voice.tagline}`,
    `- Tone: ${voice.tone}`,
    `- Sentence rhythm: ${voice.rhythm}`,
    `- POV & diction: ${voice.povAndDiction}`,
    voice.bannedPatterns.length
      ? `- STRICTLY AVOID these phrases/patterns: ${voice.bannedPatterns.join(', ')}`
      : '',
    voice.sampleExcerpt ? `- Reference cadence sample:\n"""\n${voice.sampleExcerpt}\n"""` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function buildContextBlock(contextDocs: WorkspaceDocument[]): string {
  if (!contextDocs.length) return '';
  const blocks = contextDocs.map(
    (doc) => `--- PINNED CONTEXT: ${doc.path} ---\n${doc.content.slice(0, 3500)}`
  );
  return `\nREFERENCE PROJECT CONTEXT (respect character voices, facts, and notes below):\n${blocks.join('\n\n')}\n`;
}

function formatGuidance(kind: DocKind): string {
  if (kind === 'fountain') {
    return 'FORMAT: Fountain screenplay plain text. Preserve valid Fountain syntax (INT./EXT. scene headings, ALL CAPS character names, indented/blank-line dialogue, parentheticals, action lines). Never wrap in Markdown code fences.';
  }
  if (kind === 'av') {
    return 'FORMAT: Spoken AV Video Script. Preserve [VISUAL: ...], [B-ROLL: ...], [SFX: ...], and ## Beat headings. Optimize spoken lines for natural breath, ear-readability, and cadence.';
  }
  return 'FORMAT: Plain Markdown prose. Preserve headings, emphasis, and paragraph structure. Never wrap output in Markdown code fences.';
}

export async function runEditorialPass(params: {
  settings: AIProviderSettings;
  action: EditorialActionId;
  docKind: DocKind;
  passage: string;
  surroundingExcerpt: string;
  voice?: VoiceProfile;
  contextDocs: WorkspaceDocument[];
  customInstruction?: string;
}): Promise<{ proposedText: string; rationale: string; provider: AIProviderId; model: string }> {
  const { settings, action, docKind, passage, surroundingExcerpt, voice, contextDocs, customInstruction } = params;

  const actionDirectives: Record<EditorialActionId, string> = {
    'match-voice':
      'Revise the passage so it unmistakably matches the Active Voice Profile—sharpening rhythm, diction, and tone without altering the underlying meaning or inventing facts.',
    tighten:
      'Tighten the passage by 15–30%. Cut filler, throat-clearing, weak qualifiers, and redundancy while preserving the writer’s exact voice and sharp imagery.',
    'punch-dialogue':
      'Sharpen the dialogue and subtext. Trim on-the-nose exposition, make each speaker sound distinct, and keep beats taut and playable out loud.',
    'spoken-flow':
      'Optimize this passage to be spoken out loud on camera or microphone. Break overly dense sentences into natural breath units, keep transitions crisp, and preserve any [VISUAL]/[B-ROLL]/[SFX] cues.',
    critique: 'Provide margin critique.',
    custom: customInstruction?.trim() || 'Refine this passage with a light editorial hand.',
  };

  const systemPrompt = [
    'You are Cadence, a restrained, high-taste line editor working inside a distraction-free writing studio.',
    'You NEVER sound like generic AI copy. Avoid clichés ("delve", "tapestry", "testament", "game-changer", "it is worth noting").',
    formatGuidance(docKind),
    buildVoiceBlock(voice),
    buildContextBlock(contextDocs),
    'Return ONLY a JSON object with keys "revised" (string: the revised passage only) and "rationale" (string: 1 concise sentence explaining the editorial edit). No markdown code fences.',
  ].join('\n\n');

  const userPrompt = [
    `EDITORIAL TASK: ${actionDirectives[action]}`,
    surroundingExcerpt && surroundingExcerpt !== passage
      ? `SURROUNDING CONTEXT (do not repeat in output):\n"""\n${surroundingExcerpt.slice(0, 1400)}\n"""`
      : '',
    `PASSAGE TO REVISE:\n"""\n${passage}\n"""`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const res = await runAICompletion(settings, systemPrompt, userPrompt, 2048);
  const cleaned = res.text.trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();

  try {
    const parsed = JSON.parse(cleaned) as { revised?: string; rationale?: string };
    if (typeof parsed.revised === 'string' && parsed.revised.trim()) {
      return {
        proposedText: parsed.revised.trim(),
        rationale: parsed.rationale?.trim() || 'Edited to sharpen cadence and voice.',
        provider: res.provider,
        model: res.model,
      };
    }
  } catch {
    // Graceful fallback if model returned plain revised text
  }

  return {
    proposedText: cleaned,
    rationale: 'Suggested editorial revision.',
    provider: res.provider,
    model: res.model,
  };
}

export async function runMarginCritique(params: {
  settings: AIProviderSettings;
  docKind: DocKind;
  passage: string;
  voice?: VoiceProfile;
  contextDocs: WorkspaceDocument[];
}): Promise<MarginNote[]> {
  const { settings, docKind, passage, voice, contextDocs } = params;

  const systemPrompt = [
    'You are a sharp, respectful developmental & line editor leaving brief margin notes—you do NOT rewrite the document.',
    formatGuidance(docKind),
    buildVoiceBlock(voice),
    buildContextBlock(contextDocs),
    'Identify 3 to 5 specific, high-leverage editorial observations (voice drift, flat pacing, exposition dumps, dialogue subtext, or unclear beats).',
    'Return ONLY a JSON array of objects: [{"quote": "short exact excerpt (4-12 words)", "note": "specific actionable margin note (1-2 sentences)", "severity": "voice"|"pacing"|"clarity"|"subtext"}]. No markdown code fences.',
  ].join('\n\n');

  const res = await runAICompletion(
    settings,
    systemPrompt,
    `DRAFT TO CRITIQUE:\n"""\n${passage.slice(0, 8000)}\n"""`,
    1600
  );

  const cleaned = res.text.trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  const parsed = JSON.parse(cleaned) as Array<Omit<MarginNote, 'id'>>;
  return parsed.slice(0, 6).map((item, idx) => ({
    id: `mn-${Date.now()}-${idx}`,
    quote: String(item.quote || '').slice(0, 120),
    note: String(item.note || ''),
    severity: (['voice', 'pacing', 'clarity', 'subtext'].includes(item.severity)
      ? item.severity
      : 'voice') as MarginNote['severity'],
  }));
}

export async function extractVoiceFromSample(
  settings: AIProviderSettings,
  sampleTitle: string,
  sampleContent: string,
  docKind: DocKind
): Promise<Omit<VoiceProfile, 'id'>> {
  const ready = isAIProviderReady(settings);

  // Local heuristic fallback when no AI provider is configured yet
  if (!ready) {
    const stats = computeCadenceStats(sampleContent, docKind);
    const firstCleanPara =
      sampleContent
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .find((p) => p.length > 40 && !p.startsWith('#') && !p.startsWith('Title:')) ||
      sampleContent.slice(0, 180);

    return {
      name: `${sampleTitle.replace(/\.[^.]+$/, '')} Voice`,
      tagline: `Extracted locally · ${stats.sentenceLengthVariance} rhythm (~${stats.avgSentenceLength} words/sentence)`,
      tone:
        docKind === 'fountain'
          ? 'Dramatic, visual, action-forward screenplay cadence.'
          : docKind === 'av'
            ? 'Direct spoken-word host cadence built for clear delivery.'
            : 'Grounded, personal editorial prose.',
      rhythm: `Average ${stats.avgSentenceLength} words per sentence with ${stats.sentenceLengthVariance} pacing across ${stats.paragraphs} paragraphs.`,
      povAndDiction: 'Preserve the exact diction and sentence cadence found in the reference excerpt.',
      bannedPatterns: ['delve into', 'game-changer', 'tapestry', 'in today\'s fast-paced world'],
      sampleExcerpt: firstCleanPara.slice(0, 260),
      isCharacterVoice: docKind === 'fountain',
    };
  }

  const systemPrompt =
    'You are a literary stylistics analyst. Analyze the writer’s sample and distill a reusable Voice Profile that helps an editor match their exact voice without generic AI smoothing. Return ONLY a JSON object with keys: "name", "tagline", "tone", "rhythm", "povAndDiction", "bannedPatterns" (string[] of 4-6 phrases that would clash with this voice), "sampleExcerpt" (best 1-2 representative sentences verbatim from the sample). No markdown fences.';

  const res = await runAICompletion(
    settings,
    systemPrompt,
    `SAMPLE TITLE: ${sampleTitle}\nFORMAT: ${docKind}\n\nSAMPLE TEXT:\n"""\n${sampleContent.slice(0, 6000)}\n"""`,
    1200
  );

  const cleaned = res.text.trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  const parsed = JSON.parse(cleaned) as Partial<Omit<VoiceProfile, 'id'>>;
  return {
    name: parsed.name || `${sampleTitle.replace(/\.[^.]+$/, '')} Voice`,
    tagline: parsed.tagline || 'Distilled from your writing sample',
    tone: parsed.tone || 'Clear and distinctive.',
    rhythm: parsed.rhythm || 'Varied sentence lengths.',
    povAndDiction: parsed.povAndDiction || 'Direct, specific phrasing.',
    bannedPatterns: Array.isArray(parsed.bannedPatterns) ? parsed.bannedPatterns : [],
    sampleExcerpt: parsed.sampleExcerpt || sampleContent.slice(0, 220),
    isCharacterVoice: docKind === 'fountain',
  };
}

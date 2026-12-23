import type {
  AIProviderId,
  AIProviderSettings,
  DocKind,
  EditorialActionId,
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
}

interface AiCompleteResult {
  text: string;
  model: string;
  provider: AIProviderId;
}

export const PROVIDER_CATALOG: Record<
  AIProviderId,
  { label: string; placeholder: string; models: string[]; docsUrl: string }
> = {
  gemini: {
    label: 'Google Gemini',
    placeholder: 'AIza...',
    models: ['gemini-helium', 'gemini-2.5-flash', 'gemini-2.5-pro'],
    docsUrl: 'https://aistudio.google.com/apikey',
  },
  anthropic: {
    label: 'Anthropic Claude',
    placeholder: 'sk-ant-...',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    docsUrl: 'https://console.anthropic.com/settings/keys',
  },
  openai: {
    label: 'OpenAI',
    placeholder: 'sk-...',
    models: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o'],
    docsUrl: 'https://platform.openai.com/api-keys',
  },
};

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
  const apiKey = (settings.keys[provider] || '').trim();
  const model = settings.models[provider];

  if (!apiKey) {
    throw new Error(
      `No API key configured for ${PROVIDER_CATALOG[provider].label}. Open Settings (⌘,) to add your key.`
    );
  }

  const payload: AiCompletePayload = {
    provider,
    apiKey,
    model,
    systemPrompt,
    userPrompt,
    temperature: settings.temperature,
    maxTokens,
  };

  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<AiCompleteResult>('ai_complete', { req: payload });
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
  const provider = settings.activeProvider;
  const hasKey = Boolean((settings.keys[provider] || '').trim());

  // Local heuristic fallback when no API key is configured yet
  if (!hasKey) {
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

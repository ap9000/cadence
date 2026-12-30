import type {
  AIProviderId,
  AIProviderSettings,
  AiUsage,
  CustomCheck,
  DiffHunk,
  DiffProposal,
  DocKind,
  EditorialActionId,
  LocalToolsReport,
  MarginComment,
  MarginCommentReply,
  MarginNote,
  VoiceProfile,
  WorkspaceDocument,
} from '../types';
import { computeDiffHunks, fnv1aHash } from './diffEngine';
import { isRemoteCompanionCached, remoteAiComplete } from './remoteClient';
import { isTauriRuntime } from './storage';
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

export interface AiCompleteResult {
  text: string;
  model: string;
  provider: AIProviderId;
  usage?: AiUsage;
  finishReason?: string;
}

export interface AiStreamChunkEvent {
  requestId: string;
  delta: string;
  done: boolean;
  usage?: AiUsage;
  finishReason?: string;
  error?: string;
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
  supportsCustomModel?: boolean;
  supportsCustomBaseUrl?: boolean;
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
    models: ['default', 'gpt-5.2', 'gpt-5-mini', 'o4-mini'],
    docsUrl: 'https://developers.openai.com/codex/cli',
    description: 'Uses your local `codex` CLI login in read-only exec mode.',
  },
  'gemini-cli': {
    label: 'Gemini CLI',
    shortLabel: 'Gemini CLI',
    kind: 'cli',
    requiresKey: false,
    placeholder: '',
    models: ['default', 'gemini-3-flash', 'gemini-3-pro', 'gemini-2.5-pro', 'gemini-2.5-flash'],
    docsUrl: 'https://geminicli.com',
    description: 'Uses your local `gemini` CLI login in headless mode.',
  },
  ollama: {
    label: 'Ollama (Local)',
    shortLabel: 'Ollama',
    kind: 'local-server',
    requiresKey: false,
    placeholder: '',
    models: ['llama3.2', 'qwen3', 'mistral', 'gemma3'],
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
      'anthropic/claude-sonnet-5.6',
      'anthropic/claude-sonnet-4.6',
      'anthropic/claude-opus-5.6',
      'google/gemini-3.8-flash',
      'google/gemini-2.5-flash',
      'openai/gpt-5-mini',
      'deepseek/deepseek-r1',
    ],
    supportsCustomModel: true,
    docsUrl: 'https://openrouter.ai',
    description:
      'One-click browser login (PKCE) for Claude, Gemini, GPT, and DeepSeek — supports custom model routes.',
  },
  gemini: {
    label: 'Google Gemini API',
    shortLabel: 'Gemini',
    kind: 'api-key',
    requiresKey: true,
    placeholder: 'AIza...',
    models: ['gemini-3-flash', 'gemini-3-pro', 'gemini-2.5-flash', 'gemini-2.5-pro'],
    docsUrl: 'https://aistudio.google.com/apikey',
    description: 'Direct BYOK Gemini API key (stored in OS Keychain on desktop).',
  },
  anthropic: {
    label: 'Anthropic API',
    shortLabel: 'Claude',
    kind: 'api-key',
    requiresKey: true,
    placeholder: 'sk-ant-...',
    models: [
      'claude-sonnet-4-6',
      'claude-opus-4-6',
      'claude-haiku-4-5',
      'claude-sonnet-4-20250514',
    ],
    docsUrl: 'https://console.anthropic.com/settings/keys',
    description: 'Direct BYOK Anthropic API key (stored in OS Keychain on desktop).',
  },
  openai: {
    label: 'OpenAI API',
    shortLabel: 'OpenAI',
    kind: 'api-key',
    requiresKey: true,
    placeholder: 'sk-...',
    models: ['gpt-5.2', 'gpt-5-mini', 'o4-mini', 'gpt-4.1'],
    docsUrl: 'https://platform.openai.com/api-keys',
    description: 'Direct BYOK OpenAI API key (stored in OS Keychain on desktop).',
  },
  'openai-compat': {
    label: 'OpenAI-Compatible API',
    shortLabel: 'Custom API',
    kind: 'api-key',
    requiresKey: false,
    placeholder: 'sk-... (optional for local servers)',
    models: [
      'deepseek-chat',
      'deepseek-reasoner',
      'llama-3.3-70b-versatile',
      'mistral-large-latest',
    ],
    supportsCustomBaseUrl: true,
    supportsCustomModel: true,
    docsUrl: 'https://platform.openai.com/docs/api-reference',
    description:
      'Any OpenAI-compatible endpoint (DeepSeek, Groq, Together, Mistral, vLLM, LiteLLM) with custom Base URL and Model ID.',
  },
};

const ACTION_LABELS: Record<EditorialActionId, string> = {
  'match-voice': 'Match Voice Profile',
  tighten: 'Tighten Prose',
  'punch-dialogue': 'Sharpen Dialogue',
  'spoken-flow': 'Optimize Spoken Flow',
  critique: 'Margin Critique',
  custom: 'Custom Editorial Pass',
};

const MAX_PINNED_CONTEXT_TOTAL_CHARS = 10_000;
const MAX_PINNED_CONTEXT_PER_DOC_CHARS = 3_500;
const CONTEXT_WINDOW_HALF_CHARS = 900;

export function resolveModelForProvider(
  settings: AIProviderSettings,
  provider: AIProviderId = settings.activeProvider
): string {
  const meta = PROVIDER_CATALOG[provider];
  const configured = (settings.models[provider] || '').trim();
  const customModel = (settings.customModel || '').trim();

  if (provider === 'openai-compat') {
    return customModel || configured || meta.models[0] || 'default';
  }
  if (provider === 'openrouter') {
    const raw =
      !configured || configured === 'custom' || configured === '__custom__'
        ? customModel || meta.models[0] || 'anthropic/claude-sonnet-5.6'
        : configured;
    if (raw === 'anthropic/claude-sonnet-4-6') return 'anthropic/claude-sonnet-4.6';
    if (raw === 'anthropic/claude-opus-4-6') return 'anthropic/claude-opus-4.6';
    return raw;
  }
  return configured || meta.models[0] || 'default';
}

export function isAIProviderReady(
  settings: AIProviderSettings,
  localTools?: LocalToolsReport | null
): boolean {
  // Remote companion delegates AI to the paired desktop Cadence app's AI bridge
  if (isRemoteCompanionCached()) {
    return true;
  }

  const provider = settings.activeProvider;
  const meta = PROVIDER_CATALOG[provider];
  if (!meta) return false;

  if (meta.kind === 'cli' || meta.kind === 'local-server') {
    if (!isTauriRuntime()) return false;
    if (localTools) {
      const tool = localTools.tools.find((t) => t.id === provider);
      if (tool) return Boolean(tool.ready);
    }
    return true;
  }

  if (provider === 'openrouter') {
    return Boolean(
      settings.openrouterConnected ||
        settings.keychainStatus?.openrouter ||
        (settings.keys.openrouter || '').trim()
    );
  }

  if (provider === 'openai-compat') {
    return Boolean((settings.customBaseUrl || '').trim());
  }

  return Boolean(settings.keychainStatus?.[provider] || (settings.keys[provider] || '').trim());
}

export async function detectLocalTools(
  ollamaUrl?: string,
  lmstudioUrl?: string
): Promise<LocalToolsReport> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<LocalToolsReport>('detect_local_tools', {
      ollamaUrl: ollamaUrl?.trim() || null,
      lmstudioUrl: lmstudioUrl?.trim() || null,
    });
  }
  // Browser preview fallback: clean non-installed state including export & git CLIs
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
        models: ['default', 'gpt-5.2', 'gpt-5-mini', 'o4-mini'],
        hint: 'Auto-detected automatically in the Cadence desktop app.',
      },
      {
        id: 'gemini-cli',
        kind: 'ai-cli',
        label: 'Gemini CLI',
        installed: false,
        ready: false,
        models: ['default', 'gemini-3-flash', 'gemini-3-pro', 'gemini-2.5-pro'],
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
      {
        id: 'git',
        kind: 'integration-cli',
        label: 'Git',
        installed: false,
        ready: false,
        models: [],
        hint: 'Auto-detected automatically in the Cadence desktop app.',
      },
      {
        id: 'pandoc',
        kind: 'integration-cli',
        label: 'Pandoc',
        installed: false,
        ready: false,
        models: [],
        hint: 'Optional local PDF/document engine in the Cadence desktop app.',
      },
      {
        id: 'typst',
        kind: 'integration-cli',
        label: 'Typst',
        installed: false,
        ready: false,
        models: [],
        hint: 'Optional fast native PDF typesetter in the Cadence desktop app.',
      },
    ],
    openrouterConnected: false,
    openrouterLabel: null,
    scannedAt: new Date().toISOString(),
  };
}

export interface ProviderModelOption {
  id: string;
  name: string;
  contextLength?: number;
}

const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const providerModelsCache = new Map<
  string,
  { models: ProviderModelOption[]; fetchedAt: number }
>();

const NON_CHAT_MODEL_RE =
  /embedding|embed-|whisper|tts|dall-e|moderation|transcribe|realtime|image|flux|stable-diffusion|seedance|veo|sora|imagen|audio|:batch$/i;

function openRouterFamilyRank(id: string): number {
  const l = id.toLowerCase();
  if (l.startsWith('anthropic/')) return 0;
  if (l.startsWith('google/')) return 1;
  if (l.startsWith('openai/')) return 2;
  if (l.startsWith('deepseek/')) return 3;
  if (l.startsWith('x-ai/')) return 4;
  if (l.startsWith('meta-llama/')) return 5;
  if (l.startsWith('qwen/')) return 6;
  if (l.startsWith('mistralai/')) return 7;
  return 8;
}

export async function fetchProviderModels(
  settings: AIProviderSettings,
  provider: AIProviderId = settings.activeProvider,
  options?: { forceRefresh?: boolean }
): Promise<ProviderModelOption[]> {
  if (
    provider !== 'openrouter' &&
    provider !== 'anthropic' &&
    provider !== 'gemini' &&
    provider !== 'openai' &&
    provider !== 'openai-compat'
  ) {
    return [];
  }

  const baseUrl = provider === 'openai-compat' ? (settings.customBaseUrl || '').trim() : '';
  const cacheKey = `${provider}::${baseUrl}`;
  const cached = providerModelsCache.get(cacheKey);
  if (!options?.forceRefresh && cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS) {
    return cached.models;
  }

  const rawKey = (settings.keys[provider] || '').trim();
  const hasKeychain = Boolean(settings.keychainStatus?.[provider]);
  const apiKey = rawKey || (isTauriRuntime() && hasKeychain ? '__keychain__' : '');

  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    try {
      const models = await invoke<ProviderModelOption[]>('fetch_provider_models', {
        provider,
        apiKey: apiKey || null,
        baseUrl: baseUrl || null,
      });
      if (Array.isArray(models) && models.length > 0) {
        providerModelsCache.set(cacheKey, { models, fetchedAt: Date.now() });
      }
      return Array.isArray(models) ? models : [];
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error(typeof err === 'string' && err.trim() ? err.trim() : 'Failed to load models.');
    }
  }

  // Browser preview fallback: OpenRouter /api/v1/models is public and CORS-enabled
  if (provider === 'openrouter') {
    const res = await fetch('https://openrouter.ai/api/v1/models');
    if (!res.ok) throw new Error(`OpenRouter models HTTP ${res.status}`);
    const data = (await res.json()) as {
      data?: Array<{
        id?: string;
        name?: string;
        context_length?: number;
        created?: number;
        architecture?: { output_modalities?: string[] };
      }>;
    };
    const rows = (data.data || [])
      .filter((m) => {
        if (!m.id || NON_CHAT_MODEL_RE.test(m.id)) return false;
        const mods = m.architecture?.output_modalities;
        if (Array.isArray(mods) && !mods.includes('text')) return false;
        return true;
      })
      .sort((a, b) => {
        const ra = openRouterFamilyRank(a.id || '');
        const rb = openRouterFamilyRank(b.id || '');
        if (ra !== rb) return ra - rb;
        const ca = b.created || 0;
        const cb = a.created || 0;
        if (ca !== cb) return ca - cb;
        return (a.id || '').localeCompare(b.id || '');
      })
      .map((m) => ({
        id: m.id as string,
        name: (m.name || m.id) as string,
        contextLength: m.context_length,
      }));
    if (rows.length > 0) {
      providerModelsCache.set(cacheKey, { models: rows, fetchedAt: Date.now() });
    }
    return rows;
  }

  return PROVIDER_CATALOG[provider].models.map((id) => ({ id, name: id }));
}

export async function connectOpenRouterOAuth(): Promise<{ provider: string; accountLabel: string }> {
  if (!isTauriRuntime()) {
    throw new Error(
      'One-click OpenRouter OAuth uses a localhost PKCE callback in the Cadence desktop app. Launch the desktop app or paste an OpenRouter key below.'
    );
  }
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    return await invoke<{ provider: string; accountLabel: string }>('oauth_start_openrouter');
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(typeof err === 'string' && err.trim() ? err.trim() : 'OpenRouter sign-in failed.');
  }
}

export async function disconnectOpenRouterOAuth(): Promise<void> {
  if (!isTauriRuntime()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    await invoke<void>('oauth_disconnect', { provider: 'openrouter' });
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(typeof err === 'string' && err.trim() ? err.trim() : 'OpenRouter disconnect failed.');
  }
}

export async function cancelAIRequest(requestId: string): Promise<boolean> {
  if (!isTauriRuntime() || !requestId) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<boolean>('ai_cancel', { requestId });
  } catch {
    return false;
  }
}

function isOpenAIReasoningModel(model: string): boolean {
  const lower = model.trim().toLowerCase();
  const short = lower.split('/').pop() || lower;
  return (
    short.startsWith('o1') ||
    short.startsWith('o3') ||
    short.startsWith('o4') ||
    short.startsWith('gpt-5')
  );
}

function stripThinkBlocks(input: string): string {
  return input.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function buildPayload(
  settings: AIProviderSettings,
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number
): { payload: AiCompletePayload; meta: ProviderMeta } {
  const provider = settings.activeProvider;
  const meta = PROVIDER_CATALOG[provider];
  const rawKey = (settings.keys[provider] || '').trim();
  const hasKeychain = Boolean(settings.keychainStatus?.[provider]);
  const apiKey = rawKey || (isTauriRuntime() && hasKeychain ? '__keychain__' : '');
  const model = resolveModelForProvider(settings, provider);

  if (meta.requiresKey && !rawKey && !(isTauriRuntime() && hasKeychain)) {
    throw new Error(
      `No API key configured for ${meta.label}. Open Settings (⌘,) to add a key or pick a detected local CLI.`
    );
  }

  if (
    provider === 'openrouter' &&
    !settings.openrouterConnected &&
    !rawKey &&
    !(isTauriRuntime() && hasKeychain)
  ) {
    throw new Error(
      'OpenRouter is not connected yet. Open Settings (⌘,) and click "Sign in with OpenRouter".'
    );
  }

  if (provider === 'openai-compat' && !(settings.customBaseUrl || '').trim()) {
    throw new Error(
      'Enter a Base URL for your OpenAI-compatible provider (e.g. https://api.deepseek.com/v1) in Settings (⌘,).'
    );
  }

  const baseUrl =
    provider === 'ollama'
      ? settings.localEndpoints?.ollama
      : provider === 'lmstudio'
        ? settings.localEndpoints?.lmstudio
        : provider === 'openai-compat'
          ? settings.customBaseUrl?.trim()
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

  return { payload, meta };
}

function resolveOpenAICompatUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  if (/\/v\d+$/i.test(trimmed)) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

export async function runAICompletion(
  settings: AIProviderSettings,
  systemPrompt: string,
  userPrompt: string,
  maxTokens = 2048,
  signal?: AbortSignal
): Promise<AiCompleteResult> {
  if (signal?.aborted) {
    throw new DOMException('AI request aborted.', 'AbortError');
  }

  if (isRemoteCompanionCached()) {
    return remoteAiComplete({
      systemPrompt,
      userPrompt,
      temperature: settings.temperature,
      maxTokens,
    });
  }

  const { payload, meta } = buildPayload(settings, systemPrompt, userPrompt, maxTokens);
  const { provider, apiKey, model } = payload;

  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    try {
      return await invoke<AiCompleteResult>('ai_complete', { req: payload });
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error(typeof err === 'string' && err.trim() ? err.trim() : 'AI request failed.');
    }
  }

  if (meta.kind === 'cli' || meta.kind === 'local-server') {
    throw new Error(
      `${meta.label} runs locally via the Cadence desktop app. Launch the Tauri desktop app to invoke local CLIs or Ollama.`
    );
  }

  // Browser preview fallback (direct BYOK request)
  if (provider === 'gemini') {
    // Always pass Gemini API key via x-goog-api-key header (never in URL query params)
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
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
    const usage: AiUsage | undefined = data?.usageMetadata
      ? {
          inputTokens: data.usageMetadata.promptTokenCount,
          outputTokens: data.usageMetadata.candidatesTokenCount,
          finishReason: data?.candidates?.[0]?.finishReason,
        }
      : undefined;
    return {
      text: stripThinkBlocks(text),
      model,
      provider,
      usage,
      finishReason: data?.candidates?.[0]?.finishReason,
    };
  }

  if (provider === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal,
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
    const usage: AiUsage | undefined = data?.usage
      ? {
          inputTokens: data.usage.input_tokens,
          outputTokens: data.usage.output_tokens,
          finishReason: data.stop_reason,
        }
      : undefined;
    return {
      text: stripThinkBlocks(text),
      model,
      provider,
      usage,
      finishReason: data?.stop_reason,
    };
  }

  if (provider === 'openrouter') {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal,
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
    const usage: AiUsage | undefined = data?.usage
      ? {
          inputTokens: data.usage.prompt_tokens,
          outputTokens: data.usage.completion_tokens,
          finishReason: data?.choices?.[0]?.finish_reason,
        }
      : undefined;
    return {
      text: stripThinkBlocks(text),
      model,
      provider,
      usage,
      finishReason: data?.choices?.[0]?.finish_reason,
    };
  }

  // OpenAI or OpenAI-compatible endpoint
  const endpoint =
    provider === 'openai-compat' && payload.baseUrl
      ? resolveOpenAICompatUrl(payload.baseUrl)
      : 'https://api.openai.com/v1/chat/completions';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const reasoning = provider === 'openai' && isOpenAIReasoningModel(model);
  const bodyObj: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };
  if (reasoning) {
    bodyObj.max_completion_tokens = maxTokens;
  } else {
    bodyObj.max_tokens = maxTokens;
    bodyObj.temperature = settings.temperature;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    signal,
    headers,
    body: JSON.stringify(bodyObj),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data?.error?.message ||
        `${provider === 'openai-compat' ? 'Custom API' : 'OpenAI'} HTTP ${res.status}`
    );
  }
  const text = data?.choices?.[0]?.message?.content || '';
  const usage: AiUsage | undefined = data?.usage
    ? {
        inputTokens: data.usage.prompt_tokens,
        outputTokens: data.usage.completion_tokens,
        finishReason: data?.choices?.[0]?.finish_reason,
      }
    : undefined;
  return {
    text: stripThinkBlocks(text),
    model,
    provider,
    usage,
    finishReason: data?.choices?.[0]?.finish_reason,
  };
}

export async function runAICompletionStream(
  settings: AIProviderSettings,
  systemPrompt: string,
  userPrompt: string,
  options?: {
    maxTokens?: number;
    onDelta?: (delta: string, accumulated: string) => void;
    signal?: AbortSignal;
  }
): Promise<AiCompleteResult> {
  const maxTokens = options?.maxTokens ?? 2048;
  const onDelta = options?.onDelta;
  const signal = options?.signal;

  if (signal?.aborted) {
    throw new DOMException('AI request aborted.', 'AbortError');
  }

  // In Remote Companion or browser mode, cleanly fall back to runAICompletion
  if (isRemoteCompanionCached() || !isTauriRuntime()) {
    const res = await runAICompletion(settings, systemPrompt, userPrompt, maxTokens, signal);
    if (res.text) {
      onDelta?.(res.text, res.text);
    }
    return res;
  }

  const { payload } = buildPayload(settings, systemPrompt, userPrompt, maxTokens);
  const requestId = `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const [{ invoke }, { listen }] = await Promise.all([
    import('@tauri-apps/api/core'),
    import('@tauri-apps/api/event'),
  ]);

  let accumulated = '';
  const unlisten = await listen<AiStreamChunkEvent>('cadence://ai-chunk', (event) => {
    const chunk = event.payload;
    if (!chunk || chunk.requestId !== requestId) return;
    if (chunk.delta) {
      accumulated += chunk.delta;
      onDelta?.(chunk.delta, accumulated);
    }
  });

  const handleAbort = () => {
    void invoke<boolean>('ai_cancel', { requestId }).catch(() => {});
  };
  signal?.addEventListener('abort', handleAbort, { once: true });

  try {
    if (signal?.aborted) {
      handleAbort();
      throw new DOMException('AI request aborted.', 'AbortError');
    }
    const res = await invoke<AiCompleteResult>('ai_complete_stream', {
      requestId,
      req: payload,
    });
    if (res.text && !accumulated) {
      onDelta?.(res.text, res.text);
    }
    return res;
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(typeof err === 'string' && err.trim() ? err.trim() : 'AI request failed.');
  } finally {
    unlisten();
    signal?.removeEventListener('abort', handleAbort);
  }
}

// ================= PROMPT BUILDERS & ROBUST JSON EXTRACTION =================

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
  let remainingBudget = MAX_PINNED_CONTEXT_TOTAL_CHARS;
  const blocks: string[] = [];

  for (const doc of contextDocs) {
    if (remainingBudget <= 200) break;
    const perDocLimit = Math.min(MAX_PINNED_CONTEXT_PER_DOC_CHARS, remainingBudget);
    const slice = doc.content.slice(0, perDocLimit);
    remainingBudget -= slice.length;
    blocks.push(`--- PINNED CONTEXT: ${doc.path} ---\n${slice}`);
  }

  if (!blocks.length) return '';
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

/**
 * Slices a balanced ±900-char surrounding context window centered around `[startOffset, endOffset]`
 * rather than truncating from Page 1 (`content.slice(0, 1400)`).
 */
export function buildSurroundingContextWindow(
  fullOrExcerpt: string,
  passage: string,
  startOffset?: number,
  endOffset?: number
): string {
  if (!fullOrExcerpt || fullOrExcerpt === passage) return '';

  let start = startOffset;
  let end = endOffset;

  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    start < 0 ||
    end > fullOrExcerpt.length ||
    end < start
  ) {
    const idx = passage ? fullOrExcerpt.indexOf(passage) : -1;
    if (idx !== -1) {
      start = idx;
      end = idx + passage.length;
    } else {
      return fullOrExcerpt.slice(0, CONTEXT_WINDOW_HALF_CHARS * 2);
    }
  }

  const beforeStart = Math.max(0, start - CONTEXT_WINDOW_HALF_CHARS);
  const afterEnd = Math.min(fullOrExcerpt.length, end + CONTEXT_WINDOW_HALF_CHARS);
  const before = fullOrExcerpt.slice(beforeStart, start).trim();
  const after = fullOrExcerpt.slice(end, afterEnd).trim();

  if (!before && !after) return '';
  const parts: string[] = [];
  if (before) {
    parts.push(`${beforeStart > 0 ? '…' : ''}${before}`);
  }
  parts.push('[... PASSAGE TO REVISE ...]');
  if (after) {
    parts.push(`${after}${afterEnd < fullOrExcerpt.length ? '…' : ''}`);
  }
  return parts.join('\n\n');
}

function computeDynamicMaxTokens(passage: string, floor = 2048): number {
  const estimated = Math.ceil(passage.length / 2.2) + 512;
  return Math.min(8192, Math.max(floor, estimated));
}

/**
 * Extracts a JSON object or array from model output using:
 * 1. Direct parse after stripping `<think>` blocks and markdown code fences
 * 2. String-aware brace/bracket-balanced scanning to recover JSON embedded in prose
 */
export function extractJsonFromText<T>(raw: string, expected: 'object' | 'array'): T | null {
  const stripped = stripThinkBlocks(raw).trim();
  const unfenced = stripped
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const matchesExpected = (val: unknown): val is T => {
    if (expected === 'array') return Array.isArray(val);
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
  };

  try {
    const direct = JSON.parse(unfenced) as unknown;
    if (matchesExpected(direct)) return direct;
  } catch {
    // Fall through to balanced scan
  }

  const openChar = expected === 'array' ? '[' : '{';
  const closeChar = expected === 'array' ? ']' : '}';

  for (let i = 0; i < stripped.length; i++) {
    if (stripped[i] !== openChar) continue;
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let j = i; j < stripped.length; j++) {
      const ch = stripped[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === openChar) {
        depth++;
      } else if (ch === closeChar) {
        depth--;
        if (depth === 0) {
          const candidate = stripped.slice(i, j + 1);
          try {
            const parsed = JSON.parse(candidate) as unknown;
            if (matchesExpected(parsed)) return parsed;
          } catch {
            // Try next balanced candidate
          }
          break;
        }
      }
    }
  }

  return null;
}

function buildEditorialPrompts(params: {
  action: EditorialActionId;
  docKind: DocKind;
  passage: string;
  surroundingExcerpt: string;
  fullContent?: string;
  startOffset?: number;
  endOffset?: number;
  voice?: VoiceProfile;
  contextDocs: WorkspaceDocument[];
  customInstruction?: string;
}): { systemPrompt: string; userPrompt: string; maxTokens: number } {
  const {
    action,
    docKind,
    passage,
    surroundingExcerpt,
    fullContent,
    startOffset,
    endOffset,
    voice,
    contextDocs,
    customInstruction,
  } = params;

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

  const contextWindow = buildSurroundingContextWindow(
    fullContent ?? surroundingExcerpt,
    passage,
    startOffset,
    endOffset
  );

  const userPrompt = [
    `EDITORIAL TASK: ${actionDirectives[action]}`,
    contextWindow
      ? `SURROUNDING CONTEXT (do not repeat in output):\n"""\n${contextWindow}\n"""`
      : '',
    `PASSAGE TO REVISE:\n"""\n${passage}\n"""`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const maxTokens = computeDynamicMaxTokens(passage, 2048);
  return { systemPrompt, userPrompt, maxTokens };
}

function parseEditorialResponse(
  rawText: string
): { proposedText: string; rationale: string } {
  const parsed = extractJsonFromText<{ revised?: string; rationale?: string }>(rawText, 'object');
  if (parsed && typeof parsed.revised === 'string' && parsed.revised.trim()) {
    return {
      proposedText: parsed.revised.trim(),
      rationale: parsed.rationale?.trim() || 'Edited to sharpen cadence and voice.',
    };
  }
  const cleaned = stripThinkBlocks(rawText)
    .trim()
    .replace(/^```(?:json|markdown|fountain)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return {
    proposedText: cleaned,
    rationale: 'Suggested editorial revision.',
  };
}

export async function runEditorialPass(params: {
  settings: AIProviderSettings;
  action: EditorialActionId;
  docKind: DocKind;
  passage: string;
  surroundingExcerpt: string;
  fullContent?: string;
  startOffset?: number;
  endOffset?: number;
  voice?: VoiceProfile;
  contextDocs: WorkspaceDocument[];
  customInstruction?: string;
}): Promise<{
  proposedText: string;
  rationale: string;
  provider: AIProviderId;
  model: string;
  usage?: AiUsage;
  hunks?: DiffHunk[];
  baseContentHash?: string;
}> {
  const { systemPrompt, userPrompt, maxTokens } = buildEditorialPrompts(params);
  const res = await runAICompletion(params.settings, systemPrompt, userPrompt, maxTokens);
  const { proposedText, rationale } = parseEditorialResponse(res.text);
  const usage: AiUsage | undefined =
    res.usage || res.finishReason
      ? {
          ...(res.usage || {}),
          finishReason: res.usage?.finishReason ?? res.finishReason,
        }
      : undefined;

  return {
    proposedText,
    rationale,
    provider: res.provider,
    model: res.model,
    usage,
    hunks: computeDiffHunks(params.passage, proposedText),
    baseContentHash: fnv1aHash(params.fullContent ?? params.surroundingExcerpt ?? params.passage),
  };
}

export async function runEditorialPassStream(
  params: {
    settings: AIProviderSettings;
    action: EditorialActionId;
    docKind: DocKind;
    passage: string;
    surroundingExcerpt?: string;
    fullContent?: string;
    startOffset?: number;
    endOffset?: number;
    docPath?: string;
    voice?: VoiceProfile;
    contextDocs: WorkspaceDocument[];
    customInstruction?: string;
  },
  hooks?: {
    onDelta?: (delta: string, accumulated: string) => void;
    signal?: AbortSignal;
  }
): Promise<DiffProposal> {
  const surroundingExcerpt = params.surroundingExcerpt ?? params.fullContent ?? params.passage;
  const { systemPrompt, userPrompt, maxTokens } = buildEditorialPrompts({
    ...params,
    surroundingExcerpt,
  });

  const res = await runAICompletionStream(params.settings, systemPrompt, userPrompt, {
    maxTokens,
    onDelta: hooks?.onDelta,
    signal: hooks?.signal,
  });

  const { proposedText, rationale } = parseEditorialResponse(res.text);
  const baseDoc = params.fullContent ?? surroundingExcerpt;
  const startOffset =
    typeof params.startOffset === 'number'
      ? params.startOffset
      : Math.max(0, baseDoc.indexOf(params.passage));
  const endOffset =
    typeof params.endOffset === 'number' ? params.endOffset : startOffset + params.passage.length;

  const usage: AiUsage | undefined =
    res.usage || res.finishReason
      ? {
          ...(res.usage || {}),
          finishReason: res.usage?.finishReason ?? res.finishReason,
        }
      : undefined;

  return {
    id: `diff-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    action: params.action,
    label: ACTION_LABELS[params.action] || 'Editorial Pass',
    originalText: params.passage,
    proposedText,
    startOffset,
    endOffset,
    rationale,
    provider: res.provider,
    model: res.model,
    docPath: params.docPath,
    baseContentHash: fnv1aHash(baseDoc),
    hunks: computeDiffHunks(params.passage, proposedText),
    usage,
  };
}

// ================= MARGIN CRITIQUE, CUSTOM CHECKS & THREAD REPLIES =================

function findQuoteLineHint(content: string, quote: string): number | undefined {
  const cleanQuote = quote.trim();
  if (!cleanQuote) return undefined;

  const lines = content.split('\n');
  // 1. Exact substring search on a single line
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(cleanQuote)) return i + 1;
  }
  // 2. Case-insensitive single-line match
  const lowerQuote = cleanQuote.toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toLowerCase().includes(lowerQuote)) return i + 1;
  }
  // 3. Full-document match (handles multi-line quotes)
  const docIdx = content.toLowerCase().indexOf(lowerQuote);
  if (docIdx !== -1) {
    return content.slice(0, docIdx).split('\n').length;
  }
  // 4. Anchor by first 4 significant words
  const words = lowerQuote.split(/\s+/).filter((w) => w.length > 2).slice(0, 4);
  if (words.length >= 2) {
    const phrase = words.join(' ');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(phrase)) return i + 1;
    }
  }
  return undefined;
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
    `DRAFT TO CRITIQUE:\n"""\n${passage.slice(0, 12000)}\n"""`,
    2048
  );

  const parsed = extractJsonFromText<Array<Partial<Omit<MarginNote, 'id'>>>>(res.text, 'array');
  if (!parsed) {
    throw new Error('Could not parse margin critique notes from the AI response. Please try again.');
  }

  return parsed.slice(0, 6).map((item, idx) => ({
    id: `mn-${Date.now()}-${idx}`,
    quote: String(item.quote || '').slice(0, 140),
    note: String(item.note || ''),
    severity: (['voice', 'pacing', 'clarity', 'subtext'].includes(String(item.severity))
      ? item.severity
      : 'voice') as MarginNote['severity'],
  }));
}

export async function runCustomCheck(
  doc: WorkspaceDocument,
  check: CustomCheck,
  settings: AIProviderSettings,
  voice?: VoiceProfile,
  contextDocs: WorkspaceDocument[] = []
): Promise<MarginComment[]> {
  const systemPrompt = [
    `You are Cadence running the custom editorial check: "${check.name}".`,
    `CHECK CRITERIA: ${check.instruction}`,
    'Leave concise, specific margin comments anchored to exact quotes from the draft. Do NOT rewrite the full document.',
    formatGuidance(doc.kind),
    buildVoiceBlock(voice),
    buildContextBlock(contextDocs),
    'Return ONLY a JSON array of 2 to 6 objects: [{"quote": "exact short excerpt (4-14 words verbatim from draft)", "body": "specific actionable feedback (1-2 sentences)"}]. If nothing needs flagging, return []. No markdown code fences.',
  ].join('\n\n');

  const res = await runAICompletion(
    settings,
    systemPrompt,
    `DOCUMENT (${doc.path}):\n"""\n${doc.content.slice(0, 16000)}\n"""`,
    2048
  );

  const parsed = extractJsonFromText<Array<{ quote?: string; body?: string; note?: string }>>(
    res.text,
    'array'
  );
  if (!parsed) {
    throw new Error(`Could not parse findings for "${check.name}". Please try again.`);
  }

  const now = Date.now();
  return parsed
    .filter((item) => (item.body || item.note || '').trim().length > 0)
    .slice(0, 8)
    .map((item, idx) => {
      const quote = String(item.quote || '').trim().slice(0, 160);
      return {
        id: `mc-${now}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        quote,
        lineHint: findQuoteLineHint(doc.content, quote),
        body: String(item.body || item.note || '').trim(),
        author: 'ai' as const,
        resolved: false,
        createdAt: now + idx,
        replies: [],
        checkName: check.name,
      };
    });
}

export async function replyToMarginComment(params: {
  doc: WorkspaceDocument;
  comment: MarginComment;
  userReply: string;
  settings: AIProviderSettings;
  voice?: VoiceProfile;
  contextDocs?: WorkspaceDocument[];
}): Promise<MarginCommentReply> {
  const { doc, comment, userReply, settings, voice, contextDocs = [] } = params;
  const quoteIdx = comment.quote ? doc.content.indexOf(comment.quote) : -1;
  const localExcerpt =
    quoteIdx !== -1
      ? doc.content.slice(
          Math.max(0, quoteIdx - 600),
          Math.min(doc.content.length, quoteIdx + comment.quote.length + 600)
        )
      : doc.content.slice(0, 1600);

  const threadHistory = [
    `[${comment.author === 'ai' ? 'Editor' : 'Writer'}]: ${comment.body}`,
    ...(comment.replies || []).map(
      (r) => `[${r.author === 'ai' ? 'Editor' : 'Writer'}]: ${r.body}`
    ),
    `[Writer]: ${userReply.trim()}`,
  ].join('\n');

  const systemPrompt = [
    'You are Cadence, a sharp, concise line editor replying in a margin comment thread.',
    'Keep replies brief (2–4 sentences), concrete, and directly responsive to the writer’s note. Offer an optional 1-line suggested phrasing only if helpful.',
    formatGuidance(doc.kind),
    buildVoiceBlock(voice),
    buildContextBlock(contextDocs),
  ].join('\n\n');

  const userPrompt = [
    comment.quote ? `ANCHORED QUOTE:\n"${comment.quote}"` : '',
    `LOCAL DRAFT EXCERPT:\n"""\n${localExcerpt}\n"""`,
    `MARGIN THREAD:\n${threadHistory}`,
    'Write the next concise Editor reply in plain text (no JSON, no speaker prefix).',
  ]
    .filter(Boolean)
    .join('\n\n');

  const res = await runAICompletion(settings, systemPrompt, userPrompt, 1024);
  return {
    author: 'ai',
    body: stripThinkBlocks(res.text).trim() || 'Noted — keeping that nuance intact.',
    createdAt: Date.now(),
  };
}

export type RevisionScope = 'phrase' | 'sentence' | 'paragraph';

export interface FeedbackRevisionResult {
  scope: RevisionScope;
  originalSlice: string;
  proposedSlice: string;
  startOffset: number;
  endOffset: number;
  provider: AIProviderId;
  usage?: AiUsage;
}

/**
 * Locate a margin note's quote inside document content and expand cleanly to
 * the requested phrase, sentence, or paragraph range.
 */
export function extractFeedbackScopeSlice(
  content: string,
  quote: string,
  scope: RevisionScope,
  lineHint?: number
): { originalSlice: string; startOffset: number; endOffset: number } | null {
  if (!content) return null;
  const trimmed = quote.trim().replace(/^[“”"']+|[“”"']+$/g, '');

  let anchorStart = -1;
  let anchorEnd = -1;

  if (trimmed) {
    // 1. Exact verbatim match
    const exactIdx = content.indexOf(trimmed);
    if (exactIdx !== -1) {
      anchorStart = exactIdx;
      anchorEnd = exactIdx + trimmed.length;
    }

    // 2. Case-insensitive verbatim match
    if (anchorStart === -1) {
      const lowerIdx = content.toLowerCase().indexOf(trimmed.toLowerCase());
      if (lowerIdx !== -1) {
        anchorStart = lowerIdx;
        anchorEnd = lowerIdx + trimmed.length;
      }
    }

    // 3. First 4 significant words fallback
    if (anchorStart === -1) {
      const words = trimmed
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 2)
        .slice(0, 4);
      if (words.length >= 2) {
        const phrase = words.join(' ');
        const idx = content.toLowerCase().indexOf(phrase);
        if (idx !== -1) {
          anchorStart = idx;
          anchorEnd = Math.min(content.length, idx + Math.max(phrase.length, trimmed.length));
        }
      }
    }
  }

  // 4. Fallback to lineHint if provided
  if (anchorStart === -1 && lineHint && lineHint >= 1) {
    const lines = content.split('\n');
    const targetIdx = Math.min(lines.length - 1, Math.max(0, lineHint - 1));
    let offset = 0;
    for (let i = 0; i < targetIdx; i++) {
      offset += lines[i].length + 1;
    }
    const lineText = lines[targetIdx] || '';
    if (lineText.trim().length > 0) {
      anchorStart = offset;
      anchorEnd = offset + lineText.length;
    }
  }

  if (anchorStart === -1 || anchorEnd <= anchorStart) return null;

  let start = anchorStart;
  let end = anchorEnd;

  if (scope === 'sentence') {
    // Expand left to previous sentence boundary or newline (preserving leading list/quote prefixes)
    let i = start;
    while (i > 0 && content[i - 1] !== '\n') {
      const prev = content[i - 1];
      if (
        (prev === '.' || prev === '!' || prev === '?') &&
        i < start &&
        /\s/.test(content[i])
      ) {
        break;
      }
      i--;
    }
    // Skip leading whitespace or markdown list/blockquote/heading prefix on that line
    while (i < start && /[ \t]/.test(content[i])) i++;
    const lineLead = content.slice(i, start);
    const prefixMatch = lineLead.match(/^(?:#{1,6}\s+|>\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/);
    if (prefixMatch) {
      i += prefixMatch[0].length;
    }
    start = i;

    // Expand right to end of sentence or newline
    let j = end;
    while (j < content.length && content[j] !== '\n') {
      const ch = content[j];
      if (ch === '.' || ch === '!' || ch === '?') {
        j++;
        // Include trailing closing quote or parenthesis if attached
        while (j < content.length && /["”’')\]*]/.test(content[j])) j++;
        break;
      }
      j++;
    }
    end = j;
  } else if (scope === 'paragraph') {
    // Expand left to blank line or start of document
    let i = start;
    while (i > 0) {
      if (content[i - 1] === '\n' && (i - 2 < 0 || content[i - 2] === '\n')) {
        break;
      }
      i--;
    }
    while (i < start && content[i] === '\n') i++;
    start = i;

    // Expand right to blank line or end of document
    let j = end;
    while (j < content.length) {
      if (content[j] === '\n' && (j + 1 >= content.length || content[j + 1] === '\n')) {
        break;
      }
      j++;
    }
    end = j;
  }

  const originalSlice = content.slice(start, end);
  if (!originalSlice.trim()) return null;
  return { originalSlice, startOffset: start, endOffset: end };
}

export async function reviseFromFeedback(params: {
  doc: WorkspaceDocument;
  quote: string;
  noteBody: string;
  scope: RevisionScope;
  steer?: string;
  lineHint?: number;
  settings: AIProviderSettings;
  voice?: VoiceProfile;
  contextDocs?: WorkspaceDocument[];
}): Promise<FeedbackRevisionResult> {
  const {
    doc,
    quote,
    noteBody,
    scope,
    steer,
    lineHint,
    settings,
    voice,
    contextDocs = [],
  } = params;

  const target = extractFeedbackScopeSlice(doc.content, quote, scope, lineHint);
  if (!target) {
    throw new Error(
      'Could not locate that quoted passage in the current draft (it may already have been edited).'
    );
  }

  const { originalSlice, startOffset, endOffset } = target;
  const ctxBefore = doc.content.slice(Math.max(0, startOffset - 450), startOffset);
  const ctxAfter = doc.content.slice(endOffset, Math.min(doc.content.length, endOffset + 450));

  const scopeInstruction =
    scope === 'phrase'
      ? 'Revise ONLY the exact target phrase so it drops seamlessly back into the surrounding sentence.'
      : scope === 'sentence'
        ? 'Revise ONLY the target sentence to address the editorial note cleanly, matching the rhythm of adjacent sentences.'
        : 'Revise ONLY the target paragraph to address the editorial note cleanly while preserving its core intent and structure.';

  const systemPrompt = [
    'You are Cadence, a precision line editor implementing ONE specific editorial margin note.',
    scopeInstruction,
    'Return ONLY the revised replacement text for the target span — no quotes wrapping it, no commentary, no preamble, no markdown code fences. Preserve any inline Markdown/Fountain formatting appropriate to the target span.',
    formatGuidance(doc.kind),
    buildVoiceBlock(voice),
    buildContextBlock(contextDocs),
  ].join('\n\n');

  const userPrompt = [
    `EDITORIAL FEEDBACK TO ADDRESS:\n${noteBody.trim()}`,
    steer?.trim() ? `WRITER DIRECTION:\n${steer.trim()}` : '',
    `SURROUNDING CONTEXT:\n"""\n${ctxBefore}<<<TARGET>>>${originalSlice}<<<END TARGET>>>${ctxAfter}\n"""`,
    `TARGET ${scope.toUpperCase()} TO REVISE:\n${originalSlice}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const res = await runAICompletion(settings, systemPrompt, userPrompt, 1200);
  let proposed = stripThinkBlocks(res.text).trim();

  // Strip accidental code fences or matching outer quotes if the original didn't have them
  proposed = proposed.replace(/^```(?:markdown|md|fountain|text)?\s*\n?/i, '').replace(/\n?```$/, '').trim();
  if (
    proposed.length >= 2 &&
    ((proposed.startsWith('"') && proposed.endsWith('"') && !originalSlice.startsWith('"')) ||
      (proposed.startsWith('“') && proposed.endsWith('”') && !originalSlice.startsWith('“')))
  ) {
    proposed = proposed.slice(1, -1).trim();
  }

  if (!proposed) {
    throw new Error('The AI returned an empty revision. Try adjusting your direction or scope.');
  }

  return {
    scope,
    originalSlice,
    proposedSlice: proposed,
    startOffset,
    endOffset,
    provider: settings.activeProvider,
    usage: res.usage,
  };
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
      bannedPatterns: ['delve into', 'game-changer', 'tapestry', "in today's fast-paced world"],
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
    1400
  );

  const parsed =
    extractJsonFromText<Partial<Omit<VoiceProfile, 'id'>>>(res.text, 'object') || {};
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

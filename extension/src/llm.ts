export type Provider = 'aistudio' | 'opencode';

export type LLMConfig = {
  provider: Provider;
  apiKey: string;
  model: string;
  baseUrl?: string;
};

export const DEFAULT_MODEL: Record<Provider, string> = {
  aistudio: 'gemini-3.1-flash-lite',
  opencode: 'glm-5.3-flash',
};

/**
 * Models measured too slow to drive a live loop (~8s per decision instead of
 * ~1-2s). An install that saved one of these before the default changed would
 * otherwise keep timing out forever, so resolveModel() migrates it away.
 */
const TOO_SLOW = new Set(['deepseek-v4-pro']);
const OPENCODE_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';

type Stored = Record<string, string | undefined>;

/**
 * The provider to use: whatever is saved, or the first supported key found.
 * Installs saved under a removed provider (deepseek/openai/…) fall back to
 * OpenCode when its key exists, otherwise Gemini.
 */
export function resolveProvider(data: Stored): Provider {
  const saved = data.provider as Provider | undefined;
  if (saved === 'aistudio' || saved === 'opencode') return saved;
  return data.opencodeKey ? 'opencode' : 'aistudio';
}

/** Saved model when it belongs to the resolved provider, else its default. */
export function resolveModel(data: Stored, provider: Provider): string {
  const saved = data.provider === provider ? data.model?.trim() : undefined;
  if (!saved) return DEFAULT_MODEL[provider];
  return TOO_SLOW.has(saved) ? DEFAULT_MODEL[provider] : saved;
}

/** True when a saved model was replaced by the default (popup shows a notice). */
export function modelWasMigrated(data: Stored, provider: Provider): boolean {
  return data.provider === provider && !!data.model && TOO_SLOW.has(data.model.trim());
}

export async function getConfig(): Promise<LLMConfig | null> {
  const data = (await chrome.storage.local.get([
    'apiKey',
    'provider',
    'model',
    'aistudioKey',
    'opencodeKey',
    'AISTUDIO_API_KEY',
  ])) as Stored;
  const provider = resolveProvider(data);
  const apiKey =
    data[`${provider}Key`] ||
    data.apiKey ||
    (provider === 'aistudio' ? data.AISTUDIO_API_KEY : undefined);
  if (!apiKey) return null;

  return {
    provider,
    apiKey,
    model: resolveModel(data, provider),
    baseUrl: provider === 'opencode' ? OPENCODE_BASE_URL : undefined,
  };
}

function openAIBaseUrl(config: LLMConfig): string {
  return (config.baseUrl || OPENCODE_BASE_URL).replace(/\/$/, '');
}

/**
 * Streaming LLM call (SSE) — pushes growing text to onDelta so the pill
 * can show live thinking. Throws on any failure; caller falls back to callLLM.
 */
export async function streamLLM(
  system: string,
  user: string,
  onDelta: (accumulated: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const cfg = await getConfig();
  if (!cfg) throw new Error('No API key — set in HandsFree popup');

  let url: string;
  let body: unknown;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.provider === 'aistudio') {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:streamGenerateContent?alt=sse&key=${cfg.apiKey}`;
    body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ parts: [{ text: user }] }],
      generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
    };
  } else {
    url = `${openAIBaseUrl(cfg)}/chat/completions`;
    headers['Authorization'] = `Bearer ${cfg.apiKey}`;
    headers['x-opencode-session'] = 'handsfree';
    body = {
      model: cfg.model,
      temperature: 0.1,
      stream: true,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    };
  }

  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) {
    // status-tagged: the caller must NOT retry a non-stream call on auth or
    // quota errors — it would fail identically and double the wait
    const text = await res.text().catch(() => '');
    const err: Error & { status?: number } = new Error(
      `HTTP ${res.status}: ${text.slice(0, 160) || res.statusText}`,
    );
    err.status = res.status;
    throw err;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let acc = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const data = t.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const j = JSON.parse(data);
        const piece =
          cfg.provider === 'aistudio'
            ? (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('')
            : (j.choices?.[0]?.delta?.content ?? '');
        if (piece) {
          acc += piece;
          onDelta(acc);
        }
      } catch {
        // partial chunk — more bytes coming
      }
    }
  }
  if (!acc.trim()) throw new Error('empty stream');
  return acc;
}

export async function hasLLM(): Promise<boolean> {
  return (await getConfig().catch(() => null)) !== null;
}

/** Cheap validity probe: one tiny request, 8 s cap. Throws when rejected. */
export async function validateKey(config?: LLMConfig): Promise<void> {
  const cfg = config ?? (await getConfig());
  if (!cfg) throw new Error('no key saved');
  const signal = AbortSignal.timeout(8000);
  if (cfg.provider === 'aistudio') {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}?key=${cfg.apiKey}`,
      { signal },
    );
    if (!res.ok) throw new Error(`rejected (${res.status}) — check key and model`);
    return;
  }
  // OpenCode Go has no GET /models: prove authentication with a tiny completion.
  const res = await fetch(`${openAIBaseUrl(cfg)}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
      'x-opencode-session': 'handsfree-test',
    },
    signal,
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: 8,
      messages: [{ role: 'user', content: 'Reply OK' }],
    }),
  });
  if (!res.ok) throw new Error(`rejected (${res.status}) — check key and model`);
}

/** Non-chat entries every provider also lists (embeddings, speech, image, research). */
const NOT_CHAT =
  /embedding|whisper|tts|moderation|dall-e|transcribe|imagen|learnlm|image|nano-banana|deep-research|antigravity|computer-use/i;

/** Fast, JSON-reliable models first — that is what a live run wants. */
function byUsefulness(a: string, b: string): number {
  const rank = (name: string) =>
    (/flash-lite|flash|mini|haiku|luna|instant|spark/i.test(name) ? 0 : 2) +
    (/pro|max|opus|thinking|reason/i.test(name) ? 1 : 0);
  return rank(a) - rank(b) || a.localeCompare(b);
}

/**
 * Ask the provider which text models this key can use, so the popup offers a
 * list instead of a free-text field. Throws on failure — the caller falls back
 * to the provider default model.
 */
export async function listModels(provider: Provider, apiKey: string): Promise<string[]> {
  const signal = AbortSignal.timeout(8000);
  if (provider === 'aistudio') {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { signal },
    );
    if (!res.ok) throw new Error(`Gemini model list rejected (${res.status})`);
    const body = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const models = (body.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m) => (m.name ?? '').replace(/^models\//, ''))
      .filter((id) => id && !NOT_CHAT.test(id))
      .sort(byUsefulness);
    if (!models.length) throw new Error('Gemini returned no text models');
    return models;
  }
  const res = await fetch(`${OPENCODE_BASE_URL.replace(/\/$/, '')}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  });
  if (!res.ok) throw new Error(`OpenCode model list rejected (${res.status})`);
  const body = (await res.json()) as { data?: Array<{ id?: string }> };
  const models = (body.data ?? [])
    .map((m) => m.id ?? '')
    .filter((id) => id && !NOT_CHAT.test(id) && !/decision/i.test(id))
    .sort(byUsefulness);
  if (!models.length) throw new Error('OpenCode returned no text models');
  return models;
}

export async function callLLM(system: string, user: string, signal?: AbortSignal): Promise<string> {
  const cfg = await getConfig();
  if (!cfg) throw new Error('No API key — set in HandsFree popup');

  if (cfg.provider === 'aistudio') {
    // use Gemini API directly via fetch (no SDK in extension to keep bundle small)
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:generateContent?key=${cfg.apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ parts: [{ text: user }] }],
          generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
        }),
      },
    );
    if (!res.ok) throw new Error(`Gemini ${res.status}: ${await res.text()}`);
    const j = await res.json();
    return j.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
  }

  const res = await fetch(`${openAIBaseUrl(cfg)}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
      'x-opencode-session': 'handsfree',
    },
    signal,
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  });
  if (!res.ok) throw new Error(`${cfg.provider} ${res.status}: ${await res.text()}`);
  const j = await res.json();
  return j.choices?.[0]?.message?.content ?? '{}';
}

/**
 * Voice transcription with the saved provider key — the second half of our
 * own audio pipeline (getUserMedia + MediaRecorder live in content.ts).
 * Gemini transcribes audio natively; OpenCode Go is text-only and borrows
 * the separately saved Gemini voice key.
 */
export async function transcribeAudio(
  b64: string,
  mime: string,
  signal?: AbortSignal,
): Promise<string> {
  let cfg = await getConfig();
  if (!cfg) throw new Error('No API key — set in HandsFree popup');
  if (cfg.provider === 'opencode') {
    // OpenCode Go is text-only. Preserve the separately saved Gemini voice provider.
    const voice = (await chrome.storage.local.get([
      'aistudioKey',
      'AISTUDIO_API_KEY',
      'aistudioModel',
    ])) as Record<string, string | undefined>;
    const apiKey = voice.aistudioKey || voice.AISTUDIO_API_KEY;
    if (!apiKey)
      throw new Error(
        'OpenCode Go is text-only — add a separate Gemini key in the popup (Voice) or type your command',
      );
    cfg = { provider: 'aistudio', apiKey, model: voice.aistudioModel || DEFAULT_MODEL.aistudio };
  }
  const timeout = AbortSignal.timeout(25000);
  const anyOf = (AbortSignal as unknown as { any?: (sigs: AbortSignal[]) => AbortSignal }).any;
  const sig =
    signal && typeof anyOf === 'function' ? anyOf.call(AbortSignal, [signal, timeout]) : timeout;
  const cleanMime = mime.split(';')[0] || 'audio/webm';

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:generateContent?key=${cfg.apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: sig,
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { inlineData: { mimeType: cleanMime, data: b64 } },
              {
                text: 'Transcribe this short voice command exactly. Reply with ONLY the transcribed words, no quotes or commentary.',
              },
            ],
          },
        ],
        generationConfig: { temperature: 0, maxOutputTokens: 100 },
      }),
    },
  );
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    const err: Error & { status?: number } = new Error(
      `HTTP ${res.status}: ${t.slice(0, 160) || res.statusText}`,
    );
    err.status = res.status;
    throw err;
  }
  const j = await res.json();
  const text = ((j.candidates?.[0]?.content?.parts ?? []) as Array<{ text?: string }>)
    .map((p) => p.text ?? '')
    .join('')
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, '');
  if (!text) throw new Error('transcription came back empty — speak closer and try again');
  return text;
}

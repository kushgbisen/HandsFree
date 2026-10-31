export type Provider = 'openrouter' | 'aistudio' | 'deepseek' | 'openai' | 'unbiased' | 'generic';

export type LLMConfig = {
  provider: Provider;
  apiKey: string;
  model: string;
  baseUrl?: string;
};

const DEFAULT_MODEL: Record<Provider, string> = {
  aistudio: 'gemini-3.1-flash-lite',
  openrouter: 'google/gemini-2.0-flash-exp:free',
  deepseek: 'deepseek-chat',
  openai: 'gpt-4o-mini',
  unbiased: 'pareto',
  generic: 'gpt-4o-mini',
};
const BASE_URL: Partial<Record<Provider, string>> = {
  openrouter: 'https://openrouter.ai/api/v1',
  deepseek: 'https://api.deepseek.com',
  openai: 'https://api.openai.com/v1',
  unbiased: 'https://api.unbiased.ai/v1',
};

export async function getConfig(): Promise<LLMConfig | null> {
  const data = (await chrome.storage.local.get([
    'apiKey',
    'provider',
    'model',
    'aistudioKey',
    'openrouterKey',
    'deepseekKey',
    'openaiKey',
    'unbiasedKey',
    'AISTUDIO_API_KEY',
    'baseUrl',
  ])) as Record<string, string | undefined>;
  // popup stores apiKey generically, plus explicit provider/model
  const provider = (data.provider as Provider) || detectProvider(data);
  const apiKey =
    data[`${provider}Key`] ||
    data.apiKey ||
    (provider === 'aistudio' ? data.AISTUDIO_API_KEY : undefined);

  if (!apiKey || !(provider in DEFAULT_MODEL)) return null;
  if (provider === 'generic' && !data.baseUrl) return null;

  return {
    provider,
    apiKey,
    model: provider === 'unbiased' ? 'pareto' : data.model || DEFAULT_MODEL[provider],
    baseUrl: provider === 'generic' ? data.baseUrl : BASE_URL[provider],
  };
}

function detectProvider(data: Record<string, string | undefined>): Provider {
  if (data.openrouterKey) return 'openrouter';
  if (data.aistudioKey) return 'aistudio';
  if (data.deepseekKey) return 'deepseek';
  if (data.openaiKey) return 'openai';
  if (data.unbiasedKey) return 'unbiased';
  return 'aistudio';
}

function openAIBaseUrl(config: LLMConfig): string {
  return (config.baseUrl || BASE_URL[config.provider] || BASE_URL.openai!).replace(/\/$/, '');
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
    if (cfg.provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/handsfree';
      headers['X-Title'] = 'HandsFree';
    }
    headers['Authorization'] = `Bearer ${cfg.apiKey}`;
    body = {
      model: cfg.model,
      temperature: 0.1,
      stream: true,
      response_format: { type: 'json_object' },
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
  const signal = AbortSignal.timeout(cfg.provider === 'unbiased' ? 30000 : 8000);
  if (cfg.provider === 'unbiased') {
    // Unbiased has no GET /v1/models: prove authentication with a real completion.
    const res = await fetch(`${openAIBaseUrl(cfg)}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      signal,
      body: JSON.stringify({
        model: 'pareto',
        max_tokens: 32,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
      }),
    });
    if (!res.ok) throw new Error(`Unbiased ${res.status} — check key and account access`);
    const reply = await res.json();
    if (!reply.choices?.[0]?.message?.content?.trim())
      throw new Error('Unbiased returned an empty reply');
    return;
  }
  if (cfg.provider === 'aistudio') {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}?key=${cfg.apiKey}`,
      { signal },
    );
    if (!res.ok) throw new Error(`rejected (${res.status}) — check key and model`);
    return;
  }
  const headers: Record<string, string> = { Authorization: `Bearer ${cfg.apiKey}` };
  if (cfg.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/handsfree';
    headers['X-Title'] = 'HandsFree';
  }
  const res = await fetch(`${openAIBaseUrl(cfg)}/models`, { headers, signal });
  if (!res.ok) throw new Error(`rejected (${res.status}) — check key and model`);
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

  const baseUrl = openAIBaseUrl(cfg);

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
      ...(cfg.provider === 'openrouter'
        ? { 'HTTP-Referer': 'https://github.com/handsfree', 'X-Title': 'HandsFree' }
        : {}),
    },
    signal,
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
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
 * Gemini transcribes audio natively; OpenAI-compatible providers use Whisper.
 */
export async function transcribeAudio(
  b64: string,
  mime: string,
  signal?: AbortSignal,
): Promise<string> {
  let cfg = await getConfig();
  if (!cfg) throw new Error('No API key — set in HandsFree popup');
  if (cfg.provider === 'unbiased') {
    // Pareto is text-only. Preserve the separately saved Gemini voice provider.
    const voice = (await chrome.storage.local.get([
      'aistudioKey',
      'AISTUDIO_API_KEY',
      'aistudioModel',
    ])) as Record<string, string | undefined>;
    const apiKey = voice.aistudioKey || voice.AISTUDIO_API_KEY;
    if (!apiKey)
      throw new Error(
        'Pareto needs a separate Gemini key for voice — save Gemini first, then switch back to Unbiased; or type your command',
      );
    cfg = { provider: 'aistudio', apiKey, model: voice.aistudioModel || 'gemini-3.1-flash-lite' };
  }
  const timeout = AbortSignal.timeout(25000);
  const anyOf = (AbortSignal as unknown as { any?: (sigs: AbortSignal[]) => AbortSignal }).any;
  const sig =
    signal && typeof anyOf === 'function' ? anyOf.call(AbortSignal, [signal, timeout]) : timeout;
  const cleanMime = mime.split(';')[0] || 'audio/webm';

  if (cfg.provider === 'aistudio') {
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

  if (cfg.provider === 'deepseek' || cfg.provider === 'generic') {
    throw new Error('voice needs a Gemini or OpenAI-compatible key — type instead for now');
  }
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const form = new FormData();
  form.append('file', new Blob([bin], { type: cleanMime }), 'cmd.webm');
  form.append('model', 'whisper-1');
  form.append('response_format', 'json');
  const headers: Record<string, string> = { Authorization: `Bearer ${cfg.apiKey}` };
  if (cfg.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/handsfree';
    headers['X-Title'] = 'HandsFree';
  }
  const res = await fetch(`${openAIBaseUrl(cfg)}/audio/transcriptions`, {
    method: 'POST',
    headers,
    signal: sig,
    body: form,
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    const err: Error & { status?: number } = new Error(
      `HTTP ${res.status}: ${t.slice(0, 160) || res.statusText}`,
    );
    err.status = res.status;
    throw err;
  }
  const j = await res.json();
  const text = ((j.text ?? '') as string).trim();
  if (!text) throw new Error('transcription came back empty — speak closer and try again');
  return text;
}

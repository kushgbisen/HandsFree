type Provider =
  'openrouter' | 'aistudio' | 'deepseek' | 'openai' | 'unbiased' | 'generic' | 'opencode';

type LLMConfig =
  | { provider: 'openrouter'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'aistudio'; apiKey: string; model: string }
  | { provider: 'deepseek'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'openai'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'unbiased'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'generic'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'opencode'; apiKey: string; model: string; baseUrl: string };

function getConfig(): LLMConfig | null {
  const explicit = process.env.LLM_PROVIDER as Provider | undefined;

  // helper to pick first available key
  const aistudioKey =
    process.env.AISTUDIO_API_KEY || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
  const openrouterKey = process.env.OPENROUTER_API_KEY;
  const deepseekKey = process.env.DEEPSEEK_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  const unbiasedKey = process.env.UNBIASED_API_KEY;
  const genericKey = process.env.LLM_API_KEY;
  const opencodeKey = process.env.OPENCODE_API_KEY;

  if (explicit) {
    switch (explicit) {
      case 'openrouter':
        if (!openrouterKey) return null;
        return {
          provider: 'openrouter',
          apiKey: openrouterKey,
          model: process.env.OPENROUTER_MODEL ?? 'google/gemini-2.0-flash-exp:free',
          baseUrl: process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1',
        };
      case 'aistudio':
        if (!aistudioKey) return null;
        return {
          provider: 'aistudio',
          apiKey: aistudioKey,
          model: process.env.GEMINI_MODEL ?? 'gemini-3.1-flash-lite',
        };
      case 'deepseek':
        if (!deepseekKey) return null;
        return {
          provider: 'deepseek',
          apiKey: deepseekKey,
          model: process.env.DEEPSEEK_MODEL ?? 'deepseek-chat',
          baseUrl: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
        };
      case 'openai':
        if (!openaiKey) return null;
        return {
          provider: 'openai',
          apiKey: openaiKey,
          model: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
          baseUrl: 'https://api.openai.com/v1',
        };
      case 'unbiased':
        if (!unbiasedKey) return null;
        return {
          provider: 'unbiased',
          apiKey: unbiasedKey,
          model: 'pareto',
          baseUrl: 'https://api.unbiased.ai/v1',
        };
      case 'generic':
        if (!genericKey || !process.env.LLM_BASE_URL) return null;
        return {
          provider: 'generic',
          apiKey: genericKey,
          model: process.env.LLM_MODEL ?? 'gpt-4o-mini',
          baseUrl: process.env.LLM_BASE_URL!,
        };
      case 'opencode':
        if (!opencodeKey) return null;
        return {
          provider: 'opencode',
          apiKey: opencodeKey,
          model: process.env.OPENCODE_MODEL ?? 'deepseek-v4-pro',
          baseUrl: process.env.OPENCODE_BASE_URL ?? 'https://opencode.ai/inference/go/openai/v1',
        };
    }
  }

  // auto-detect priority: openrouter > aistudio > deepseek > openai > unbiased > generic
  if (openrouterKey) {
    return {
      provider: 'openrouter',
      apiKey: openrouterKey,
      model: process.env.OPENROUTER_MODEL ?? 'google/gemini-2.0-flash-exp:free',
      baseUrl: process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1',
    };
  }
  if (aistudioKey) {
    return {
      provider: 'aistudio',
      apiKey: aistudioKey,
      model: process.env.GEMINI_MODEL ?? 'gemini-3.1-flash-lite',
    };
  }
  if (deepseekKey) {
    return {
      provider: 'deepseek',
      apiKey: deepseekKey,
      model: process.env.DEEPSEEK_MODEL ?? 'deepseek-chat',
      baseUrl: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
    };
  }
  if (openaiKey) {
    return {
      provider: 'openai',
      apiKey: openaiKey,
      model: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com/v1',
    };
  }
  if (unbiasedKey) {
    return {
      provider: 'unbiased',
      apiKey: unbiasedKey,
      model: 'pareto',
      baseUrl: 'https://api.unbiased.ai/v1',
    };
  }
  if (genericKey && process.env.LLM_BASE_URL) {
    return {
      provider: 'generic',
      apiKey: genericKey,
      model: process.env.LLM_MODEL ?? 'gpt-4o-mini',
      baseUrl: process.env.LLM_BASE_URL!,
    };
  }
  if (opencodeKey) {
    return {
      provider: 'opencode',
      apiKey: opencodeKey,
      model: process.env.OPENCODE_MODEL ?? 'deepseek-v4-pro',
      baseUrl: process.env.OPENCODE_BASE_URL ?? 'https://opencode.ai/inference/go/openai/v1',
    };
  }
  return null;
}

export function hasLLM(): boolean {
  return getConfig() !== null;
}

export function getLLMInfo(): string {
  const cfg = getConfig();
  if (!cfg) return 'none (fallback)';
  return `${cfg.provider}:${cfg.model}`;
}

/**
 * Cheap startup probe: proves authentication without spending a decision call.
 * Returns 'unknown' when the provider has no discovery endpoint (e.g. OpenCode),
 * so a missing /models route never raises a false failure.
 */
export async function validateLLM(signal?: AbortSignal): Promise<'ok' | 'unknown'> {
  const cfg = getConfig();
  if (!cfg) throw new Error('no LLM config');
  const timeout = AbortSignal.timeout(8000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response =
    cfg.provider === 'aistudio'
      ? await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}`, {
          headers: { 'x-goog-api-key': cfg.apiKey },
          signal: sig,
        })
      : await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/models`, {
          headers: { Authorization: `Bearer ${cfg.apiKey}` },
          signal: sig,
        });
  if (response.ok) return 'ok';
  if (response.status === 401 || response.status === 403)
    throw new Error(`${cfg.provider} key rejected (${response.status})`);
  return 'unknown';
}

/**
 * Unified LLM call — Gemini and OpenAI-compatible providers, including Unbiased Pareto.
 * Returns raw string content (expected to be JSON).
 */
export async function callLLM(
  systemPrompt: string,
  userPrompt: string,
  userSignal?: AbortSignal,
): Promise<string> {
  const cfg = getConfig();
  if (!cfg) {
    const provider = process.env.LLM_PROVIDER;
    const hint =
      provider === 'unbiased'
        ? 'UNBIASED_API_KEY'
        : provider === 'opencode'
          ? 'OPENCODE_API_KEY'
          : provider === 'openai'
            ? 'OPENAI_API_KEY'
            : provider === 'aistudio'
              ? 'AISTUDIO_API_KEY'
              : provider === 'deepseek'
                ? 'DEEPSEEK_API_KEY'
                : provider === 'openrouter'
                  ? 'OPENROUTER_API_KEY'
                  : provider === 'generic'
                    ? 'LLM_API_KEY and LLM_BASE_URL'
                    : 'a provider key';
    throw new Error(`no LLM config — set ${hint}${provider ? ` (LLM_PROVIDER=${provider})` : ''}`);
  }

  const timeout = AbortSignal.timeout(12000);
  const signal = userSignal ? AbortSignal.any([userSignal, timeout]) : timeout;
  const gemini = cfg.provider === 'aistudio';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let url: string;
  let body: object;
  if (gemini) {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:generateContent`;
    headers['x-goog-api-key'] = cfg.apiKey;
    body = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        maxOutputTokens: 512,
        ...(/^gemini-3.*flash/i.test(cfg.model)
          ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } }
          : /^gemini-2\.5-flash/i.test(cfg.model)
            ? { thinkingConfig: { thinkingBudget: 0 } }
            : {}),
      },
    };
  } else {
    url = `${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`;
    headers.Authorization = `Bearer ${cfg.apiKey}`;
    if (cfg.provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/handsfree';
      headers['X-Title'] = 'HandsFree';
    }
    if (cfg.provider === 'opencode') headers['x-opencode-session'] = 'handsfree';
    body = {
      model: cfg.model,
      temperature: 0.1,
      max_tokens: 512,
      ...(cfg.provider === 'opencode' ? {} : { response_format: { type: 'json_object' } as const }),
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };
  }
  // One or two abortable requests. Transient 5xx/network failures retry once with a
  // short backoff; deterministic 4xx (including 429 quota) never retries, so latency
  // stays predictable and a dead key fails fast.
  let lastError: Error | undefined;
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => resolve();
      const timer = setTimeout(done, ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          done();
        },
        { once: true },
      );
    });
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt === 1) throw lastError;
      await pause(350 * (attempt + 1));
      continue;
    }
    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      lastError = new Error(
        `${cfg.provider} HTTP ${response.status}: ${detail.error?.message?.slice(0, 240) ?? response.statusText}`,
      );
      if (response.status < 500 || attempt === 1) throw lastError;
      await pause(350 * (attempt + 1));
      continue;
    }
    const result = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = gemini
      ? result.candidates?.[0]?.content?.parts
          ?.filter((p) => !p.thought)
          .map((p) => p.text ?? '')
          .join('')
      : result.choices?.[0]?.message?.content;
    if (!text?.trim()) {
      // Some reasoning models emit only reasoning and no final content; one retry helps.
      lastError = new Error(`${cfg.provider} returned an empty decision`);
      if (attempt === 1) throw lastError;
      await pause(350 * (attempt + 1));
      continue;
    }
    return text;
  }
  throw lastError ?? new Error(`${cfg.provider} request failed`);
}

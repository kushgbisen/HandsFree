type Provider = 'openrouter' | 'aistudio' | 'deepseek' | 'openai' | 'unbiased' | 'generic';

type LLMConfig =
  | { provider: 'openrouter'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'aistudio'; apiKey: string; model: string }
  | { provider: 'deepseek'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'openai'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'unbiased'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'generic'; apiKey: string; model: string; baseUrl: string };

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
 * Unified LLM call — Gemini and OpenAI-compatible providers, including Unbiased Pareto.
 * Returns raw string content (expected to be JSON).
 */
export async function callLLM(
  systemPrompt: string,
  userPrompt: string,
  userSignal?: AbortSignal,
): Promise<string> {
  const cfg = getConfig();
  if (!cfg)
    throw new Error('no LLM config — set the selected provider key (UNBIASED_API_KEY for Pareto)');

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
    body = {
      model: cfg.model,
      temperature: 0.1,
      max_tokens: 512,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };
  }
  // A single abortable request: SDK auto-retries cannot silently multiply latency.
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(
      `${cfg.provider} HTTP ${response.status}: ${detail.error?.message?.slice(0, 240) ?? response.statusText}`,
    );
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
  if (!text?.trim()) throw new Error(`${cfg.provider} returned an empty decision`);
  return text;
}

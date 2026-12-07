import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hasLLM } from './llm.js';

type STTProvider = 'aistudio' | 'openai' | 'generic' | 'windows' | 'local' | 'none';

const STT_OPTIONS: STTProvider[] = ['aistudio', 'openai', 'generic', 'windows', 'local', 'none'];

const STT_ALIASES: Record<string, STTProvider> = {
  gemini: 'aistudio',
  google: 'aistudio',
  aistudio: 'aistudio',
  openai: 'openai',
  whisper: 'openai',
  generic: 'generic',
  windows: 'windows',
  local: 'local',
  'whisper-local': 'local',
  offline: 'local',
  browser: 'none',
  webspeech: 'none',
  none: 'none',
};

/** Runtime override set via /stt or the "set speech to X" command; undefined = auto. */
let runtimeOverride: STTProvider | undefined;

export function setSTTProvider(provider: string): string {
  const key = provider.trim().toLowerCase();
  const normalized = STT_ALIASES[key] ?? (key as STTProvider);
  if (!STT_OPTIONS.includes(normalized))
    return `Unknown speech engine "${provider}". Options: ${STT_OPTIONS.join(', ')} (plus auto).`;
  runtimeOverride = normalized;
  return `Speech engine set to ${getSTTInfo()}`;
}

export function availableSTT(): { provider: STTProvider | 'auto'; current: string } {
  return { provider: runtimeOverride ?? 'auto', current: getSTTInfo() };
}

type STTConfig =
  | { provider: 'aistudio'; apiKey: string; model: string }
  | { provider: 'openai'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'generic'; apiKey: string; model: string; baseUrl: string }
  | { provider: 'windows' }
  | { provider: 'local' }
  | { provider: 'none' };

export type AudioPayload = {
  /** Raw audio bytes. */
  data: Buffer;
  /** e.g. audio/wav, audio/webm, audio/mp3. */
  mimeType: string;
  lang?: string;
};

const OPENAI_AUDIO = ['wav', 'mp3', 'mp4', 'mpeg', 'mpga', 'm4a', 'ogg', 'webm', 'flac'];
const GEMINI_AUDIO = ['wav', 'mp3', 'aiff', 'aac', 'ogg', 'flac', 'webm'];

function ext(mimeType: string): string {
  const explicit = mimeType.split('/')[1]?.split(';')[0]?.trim();
  if (explicit && explicit !== 'x-wav' && explicit !== 'mpeg') return explicit;
  if (mimeType.includes('webm')) return 'webm';
  if (mimeType.includes('wav')) return 'wav';
  if (mimeType.includes('mpeg')) return 'mp3';
  return explicit ?? 'wav';
}

export function getSTTConfig(): STTConfig {
  const explicit = (runtimeOverride ?? process.env.STT_PROVIDER) as STTProvider | undefined;
  const geminiKey =
    process.env.AISTUDIO_API_KEY || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  const genericKey = process.env.STT_API_KEY || process.env.LLM_API_KEY;

  if (explicit === 'none') return { provider: 'none' };
  if (explicit) {
    switch (explicit) {
      case 'aistudio':
        if (!geminiKey) return { provider: 'none' };
        return {
          provider: 'aistudio',
          apiKey: geminiKey,
          model: process.env.STT_MODEL ?? process.env.GEMINI_MODEL ?? 'gemini-3.1-flash-lite',
        };
      case 'openai':
        if (!openaiKey) return { provider: 'none' };
        return {
          provider: 'openai',
          apiKey: openaiKey,
          model: process.env.STT_MODEL ?? 'whisper-1',
          baseUrl: process.env.STT_BASE_URL ?? 'https://api.openai.com/v1',
        };
      case 'generic':
        if (!genericKey || !(process.env.STT_BASE_URL || process.env.LLM_BASE_URL))
          return { provider: 'none' };
        return {
          provider: 'generic',
          apiKey: genericKey,
          model: process.env.STT_MODEL ?? 'whisper-1',
          baseUrl: process.env.STT_BASE_URL ?? process.env.LLM_BASE_URL!,
        };
      case 'windows':
        return { provider: 'windows' };
      case 'local':
        return { provider: 'local' };
    }
  }

  // Auto-detect: prefer the key we already know works (Gemini), then OpenAI, then generic.
  if (geminiKey)
    return {
      provider: 'aistudio',
      apiKey: geminiKey,
      model: process.env.STT_MODEL ?? process.env.GEMINI_MODEL ?? 'gemini-3.1-flash-lite',
    };
  if (openaiKey)
    return {
      provider: 'openai',
      apiKey: openaiKey,
      model: process.env.STT_MODEL ?? 'whisper-1',
      baseUrl: process.env.STT_BASE_URL ?? 'https://api.openai.com/v1',
    };
  if (genericKey && (process.env.STT_BASE_URL || process.env.LLM_BASE_URL))
    return {
      provider: 'generic',
      apiKey: genericKey,
      model: process.env.STT_MODEL ?? 'whisper-1',
      baseUrl: process.env.STT_BASE_URL ?? process.env.LLM_BASE_URL!,
    };
  // Offline, zero-install fallback on Windows: built-in System.Speech recognizer.
  if (process.platform === 'win32') return { provider: 'windows' };
  return { provider: 'none' };
}

export function hasSTT(): boolean {
  return getSTTConfig().provider !== 'none';
}

export function getSTTInfo(): string {
  const cfg = getSTTConfig();
  if (cfg.provider === 'none') return 'none (browser Web Speech fallback)';
  if (cfg.provider === 'windows') return 'windows:system.speech (offline)';
  if (cfg.provider === 'local')
    return `local:${process.env.LOCAL_STT_MODEL ?? 'Xenova/whisper-tiny.en'} (offline cpu)`;
  return `${cfg.provider}:${cfg.model}`;
}

/**
 * Transcribe one audio clip in the backend. Gemini uses inline audio; OpenAI-compatible
 * providers use the /audio/transcriptions multipart endpoint. Never touches the browser.
 */
export async function transcribeAudio(
  audio: AudioPayload,
  userSignal?: AbortSignal,
): Promise<string> {
  const cfg = getSTTConfig();
  if (cfg.provider === 'none')
    throw new Error('no STT config — set STT_PROVIDER/aistudio key, or use the browser mic path');
  if (audio.data.length === 0) throw new Error('empty audio clip');
  if (audio.data.length > 10 * 1024 * 1024) throw new Error('audio clip is too large');

  const timeout = AbortSignal.timeout(30000);
  const signal = userSignal ? AbortSignal.any([userSignal, timeout]) : timeout;

  if (cfg.provider === 'windows') {
    if (process.platform !== 'win32')
      throw new Error(
        'Windows STT only runs on Windows; set STT_PROVIDER=aistudio/openai/generic/local',
      );
    return transcribeWindows(audio.data, signal);
  }

  if (cfg.provider === 'local') return transcribeLocal(audio.data);

  if (cfg.provider === 'aistudio') {
    const format = ext(audio.mimeType);
    if (!GEMINI_AUDIO.includes(format))
      throw new Error(`Gemini STT does not accept audio/${format}; record WAV`);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:generateContent`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                inlineData: {
                  mimeType: `audio/${format === 'mpeg' ? 'mp3' : format}`,
                  data: audio.data.toString('base64'),
                },
              },
              {
                text: `Transcribe the speech in this audio verbatim as a short browser command. Return ONLY the transcript text, no punctuation beyond what is spoken, no quotes, no commentary.${audio.lang ? ` Language: ${audio.lang}.` : ''}`,
              },
            ],
          },
        ],
        generationConfig: { temperature: 0, maxOutputTokens: 256 },
      }),
      signal,
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(
        `Gemini STT HTTP ${response.status}: ${detail.error?.message?.slice(0, 240) ?? response.statusText}`,
      );
    }
    const result = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = result.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? '')
      .join('')
      .trim();
    if (!text) throw new Error('Gemini STT returned an empty transcript');
    return text;
  }

  // OpenAI-compatible /audio/transcriptions (OpenAI, Groq, DeepInfra, LM Studio, etc.)
  const format = ext(audio.mimeType);
  if (!OPENAI_AUDIO.includes(format))
    throw new Error(`STT does not accept audio/${format}; record WAV or WebM`);
  const form = new FormData();
  const filename = `clip.${format === 'mpeg' ? 'mp3' : format}`;
  form.append('file', new File([new Uint8Array(audio.data)], filename, { type: audio.mimeType }));
  form.append('model', cfg.model);
  if (audio.lang) form.append('language', audio.lang);
  form.append('response_format', 'json');
  const response = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.apiKey}` },
    body: form,
    signal,
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(
      `STT HTTP ${response.status}: ${detail.error?.message?.slice(0, 240) ?? response.statusText}`,
    );
  }
  const result = (await response.json()) as { text?: string };
  if (!result.text?.trim()) throw new Error('STT returned an empty transcript');
  return result.text.trim();
}

/** Offline Windows recognizer via the in-box System.Speech engine (no model download). */
async function transcribeWindows(wav: Buffer, signal: AbortSignal): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'handsfree-stt-'));
  const wavPath = path.join(dir, 'clip.wav');
  const script = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$r = New-Object System.Speech.Recognition.SpeechRecognitionEngine
try {
  $r.SetInputToWaveFile('${wavPath.replace(/'/g, "''")}')
  $r.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $res = $r.Recognize()
  if ($res) { [Console]::Out.Write($res.Text) } else { [Console]::Error.Write('NO_SPEECH') }
} finally { $r.Dispose() }
`;
  try {
    await writeFile(wavPath, wav);
    const text = await runPowerShell(script, signal);
    if (!text.trim()) throw new Error('No speech recognized — speak closer to the mic');
    return text.trim();
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function runPowerShell(script: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (chunk) => (stdout += chunk));
    child.stderr!.on('data', (chunk) => (stderr += chunk));
    const onAbort = () => {
      try {
        child.kill();
      } catch {
        /* noop */
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (error) => {
      signal.removeEventListener('abort', onAbort);
      reject(
        new Error(
          `Windows STT could not start PowerShell: ${error.message}. Is Speech Recognition enabled?`,
        ),
      );
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
      if (code !== 0)
        return reject(new Error(stderr.trim() || `Windows STT exited with code ${code}`));
      resolve(stdout.trim());
    });
  });
}

type LocalTranscriber = (audio: Float32Array) => Promise<{ text: string }>;
let localTranscriber: LocalTranscriber | undefined;
let localLoading: Promise<LocalTranscriber> | undefined;

/** Lazily load Whisper tiny.en (Transformers.js) — pure JS/WASM, CPU, no native build. */
function getLocalTranscriber(): Promise<LocalTranscriber> {
  if (localTranscriber) return Promise.resolve(localTranscriber);
  if (!localLoading) {
    localLoading = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.allowRemoteModels = true;
      const model = process.env.LOCAL_STT_MODEL ?? 'Xenova/whisper-tiny.en';
      const asr = await pipeline('automatic-speech-recognition', model);
      localTranscriber = async (audio: Float32Array) => {
        // English-only tiny model: pass no task/language options.
        const out = (await asr(audio)) as { text?: string };
        return { text: (out?.text ?? '').trim() };
      };
      return localTranscriber;
    })();
  }
  return localLoading;
}

function wavToFloat32(wav: Buffer): Float32Array {
  const header = 44;
  const samples = Math.floor((wav.length - header) / 2);
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) out[i] = wav.readInt16LE(header + i * 2) / 32768;
  return out;
}

function rms(audio: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < audio.length; i++) sum += audio[i] * audio[i];
  return Math.sqrt(sum / Math.max(1, audio.length));
}

async function transcribeLocal(wav: Buffer): Promise<string> {
  const audio = wavToFloat32(wav);
  if (rms(audio) < 0.002) throw new Error('No speech detected — the clip was too quiet');
  const transcribe = await getLocalTranscriber();
  const { text } = await transcribe(audio);
  if (!text) throw new Error('Local STT returned an empty transcript');
  return text;
}

/** Convenience for health/log output: planner + STT. */
export function getModelLine(): string {
  return `planner ${hasLLM() ? 'on' : 'off'} | stt ${getSTTInfo()}`;
}

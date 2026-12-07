import { getPage } from './launch.js';

export type HudUpdate = {
  transcript?: string;
  plan?: string;
  status?: string;
  verification?: string;
  showStop?: boolean;
  isFinal?: boolean;
  taskIndex?: number;
  taskCount?: number;
  timings?: {
    observeMs: number;
    modelMs: number;
    actMs: number;
    settleMs: number;
    totalMs: number;
    modelCalls: number;
  };
};
let sink: ((update: HudUpdate) => void) | undefined;
let latest: HudUpdate = {};
export function setHudSink(callback: (update: HudUpdate) => void): void {
  sink = callback;
}

/** Self-contained script installed on every task page, including newly opened tabs. */
function installHud(serverUrl: string): void {
  const state = window as unknown as {
    __hfHudInstalled?: boolean;
    __hfWorking?: boolean;
    __hfCommand?: (
      text: string,
    ) => Promise<{ message?: string; interrupted?: boolean; success?: boolean }>;
  };
  if (state.__hfHudInstalled) return;
  state.__hfHudInstalled = true;
  const installer = {
    inject(): void {
      if (
        !document.body ||
        document.getElementById('hf-hud') ||
        (location.origin === serverUrl && location.pathname === '/')
      )
        return;
      const style = document.createElement('style');
      style.textContent = `#hf-hud{position:fixed;right:18px;bottom:18px;z-index:2147483647;width:380px;max-width:calc(100vw - 36px);padding:16px;border-radius:20px;background:linear-gradient(180deg,rgba(22,22,26,.98),rgba(12,12,16,.98));color:#eee;border:1px solid #333;box-shadow:0 16px 50px #000a,0 0 0 1px #ffffff0a inset;font:14px/1.45 system-ui,-apple-system,sans-serif}#hf-hud *{box-sizing:border-box}#hf-head{display:flex;align-items:center;gap:8px;margin-bottom:10px}#hf-title{font-weight:700;letter-spacing:-.3px;font-size:15px}#hf-dot{width:9px;height:9px;border-radius:50%;background:#3f3f46;flex:none}#hf-dot.busy{background:#facc15;box-shadow:0 0 10px #facc15}#hf-dot.ok{background:#22c55e;box-shadow:0 0 10px #22c55e}#hf-dot.err{background:#ef4444;box-shadow:0 0 10px #ef4444}#hf-min{margin-left:auto;border:0;background:#1c1c20;color:#aaa;border-radius:8px;cursor:pointer;padding:4px 9px;font:inherit;font-size:12px}#hf-status{margin:0 0 8px;min-height:20px;overflow-wrap:anywhere;font-size:14px}#hf-timings{font-size:11px;color:#888;margin-bottom:10px}#hf-row{display:flex;gap:8px;align-items:center}#hf-hud input{flex:1;min-width:0;border:1px solid #3f3f46;border-radius:12px;background:#18181b;color:white;padding:11px 12px;font:inherit;font-size:14px}#hf-hud input:focus{outline:2px solid #facc15;border-color:#facc15}#hf-hud button{border:0;border-radius:12px;background:#facc15;color:#111;cursor:pointer;padding:10px 13px;font:inherit;font-weight:700}#hf-stop{display:none!important;background:#ef4444!important;color:white!important}#hf-stop.on{display:block!important}#hf-hud.hf-min{width:auto;padding:12px 14px}#hf-hud.hf-min #hf-status,#hf-hud.hf-min #hf-timings,#hf-hud.hf-min #hf-row{display:none}#hf-hud.hf-min #hf-head{margin-bottom:0}`;
      const hud = document.createElement('div');
      hud.id = 'hf-hud';
      hud.innerHTML =
        '<div id="hf-head"><span id="hf-dot"></span><span id="hf-title">HandsFree</span><button id="hf-min" aria-label="Minimize">—</button></div><div id="hf-status">Tap mic or type a command</div><div id="hf-timings"></div><div id="hf-row"><button id="hf-mic" aria-label="Voice input">🎤</button><input id="hf-input" aria-label="HandsFree command" placeholder="Search, open, fill…"><button id="hf-stop">■</button></div>';
      document.head.appendChild(style);
      document.body.appendChild(hud);
      const input = hud.querySelector('input')!;
      const statusEl = hud.querySelector('#hf-status')!;
      const dotEl = hud.querySelector('#hf-dot')!;
      let sequence = 0;
      const commands = {
        async send(text: string): Promise<void> {
          if (!text.trim()) return;
          const own = ++sequence;
          state.__hfWorking = true;
          dotEl.className = 'hf-dot busy';
          statusEl.textContent = `Working: ${text}`;
          try {
            const result = state.__hfCommand
              ? await state.__hfCommand(text)
              : ((await fetch(serverUrl + '/command', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ text }),
                }).then((response) => response.json())) as {
                  message?: string;
                  interrupted?: boolean;
                  success?: boolean;
                });
            if (own !== sequence) return;
            statusEl.textContent = result.interrupted
              ? 'Stopped'
              : `${result.success ? '✓ ' : ''}${result.message ?? 'Finished'}`;
            dotEl.className =
              'hf-dot' + (result.interrupted ? '' : result.success ? ' ok' : ' err');
          } catch (error) {
            if (own === sequence) {
              statusEl.textContent = `Failed: ${(error as Error).message}`;
              dotEl.className = 'hf-dot err';
            }
          } finally {
            if (own === sequence) state.__hfWorking = false;
          }
        },
      };
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          const text = input.value;
          input.value = '';
          void commands.send(text);
        }
      });
      hud.querySelector('#hf-stop')!.addEventListener('click', () => {
        void commands.send('stop');
      });
      hud.querySelector('#hf-min')!.addEventListener('click', () => {
        hud.classList.toggle('hf-min');
      });
      // Backend transcription: record PCM/WAV in the page, send to the local server.
      const wsUrl = serverUrl.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws/audio';
      let backendRec: { stop(): Promise<Float32Array | null> } | undefined;
      const voice = {
        encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
          const buffer = new ArrayBuffer(44 + samples.length * 2);
          const view = new DataView(buffer);
          view.setUint32(0, 0x46464952, true); // "RIFF"
          view.setUint32(4, 36 + samples.length * 2, true);
          view.setUint32(8, 0x45564157, true); // "WAVE"
          view.setUint32(12, 0x20746d66, true); // "fmt "
          view.setUint32(16, 16, true);
          view.setUint16(20, 1, true);
          view.setUint16(22, 1, true);
          view.setUint32(24, sampleRate, true);
          view.setUint32(28, sampleRate * 2, true);
          view.setUint16(32, 2, true);
          view.setUint16(34, 16, true);
          view.setUint32(36, 0x61746164, true); // "data"
          view.setUint32(40, samples.length * 2, true);
          let offset = 44;
          for (let i = 0; i < samples.length; i++, offset += 2) {
            const s = Math.max(-1, Math.min(1, samples[i]));
            view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
          }
          return buffer;
        },
        resample(samples: Float32Array, from: number, to: number): Float32Array {
          if (from === to) return samples;
          const ratio = from / to;
          const out = new Float32Array(Math.floor(samples.length / ratio));
          for (let i = 0; i < out.length; i++) {
            const pos = i * ratio;
            const idx = Math.floor(pos);
            const frac = pos - idx;
            const a = samples[idx];
            const b = samples[Math.min(idx + 1, samples.length - 1)];
            out[i] = a + (b - a) * frac;
          }
          return out;
        },
        bufferToBase64(buffer: ArrayBuffer): string {
          const bytes = new Uint8Array(buffer);
          let binary = '';
          const chunk = 0x8000;
          for (let i = 0; i < bytes.length; i += chunk)
            binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
          return btoa(binary);
        },
        wsTranscribe(wav: ArrayBuffer): Promise<string> {
          return new Promise((resolve, reject) => {
            let settled = false;
            const ws = new WebSocket(wsUrl);
            const timer = setTimeout(() => {
              if (settled) return;
              settled = true;
              try {
                ws.close();
              } catch {
                /* noop */
              }
              reject(new Error('transcription timed out'));
            }, 30000);
            ws.onopen = () =>
              ws.send(
                JSON.stringify({
                  type: 'audio',
                  data: voice.bufferToBase64(wav),
                  mimeType: 'audio/wav',
                  lang: 'en-US',
                }),
              );
            ws.onmessage = (event) => {
              const message = JSON.parse(event.data as string) as {
                type?: string;
                text?: string;
                message?: string;
              };
              if (message.type === 'transcript') {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try {
                  ws.close();
                } catch {
                  /* noop */
                }
                resolve(message.text ?? '');
              } else if (message.type === 'error') {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try {
                  ws.close();
                } catch {
                  /* noop */
                }
                reject(new Error(message.message ?? 'voice server error'));
              }
            };
            ws.onerror = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              reject(new Error('voice server unreachable'));
            };
          });
        },
        startBackendMic(): Promise<void> {
          return new Promise((resolve, reject) => {
            const media = navigator.mediaDevices;
            if (!media?.getUserMedia) {
              reject(new Error('no getUserMedia'));
              return;
            }
            media
              .getUserMedia({
                audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
              })
              .then((stream) => {
                const AC =
                  window.AudioContext ??
                  (window as Window & { webkitAudioContext?: typeof AudioContext })
                    .webkitAudioContext;
                if (!AC) {
                  stream.getTracks().forEach((t) => t.stop());
                  reject(new Error('no AudioContext'));
                  return;
                }
                const ctx = new AC();
                const source = ctx.createMediaStreamSource(stream);
                const processor = ctx.createScriptProcessor(4096, 1, 1);
                const chunks: Float32Array[] = [];
                const rate = ctx.sampleRate;
                let stopped = false;
                processor.onaudioprocess = (event) =>
                  chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
                source.connect(processor);
                processor.connect(ctx.destination);
                backendRec = {
                  stop() {
                    return new Promise((resolveStop) => {
                      if (stopped) return resolveStop(null);
                      stopped = true;
                      processor.onaudioprocess = null;
                      source.disconnect();
                      processor.disconnect();
                      stream.getTracks().forEach((t) => t.stop());
                      void ctx.close().catch(() => {});
                      let total = 0;
                      chunks.forEach((c) => (total += c.length));
                      const merged = new Float32Array(total);
                      let offset = 0;
                      chunks.forEach((c) => {
                        merged.set(c, offset);
                        offset += c.length;
                      });
                      resolveStop(voice.resample(merged, rate, 16000));
                    });
                  },
                };
                resolve();
              })
              .catch(reject);
          });
        },
      };
      type Recognition = {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        start(): void;
        stop(): void;
        onstart: (() => void) | null;
        onend: (() => void) | null;
        onerror: (() => void) | null;
        onresult:
          | ((event: {
              results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
            }) => void)
          | null;
      };
      const speech = window as unknown as {
        SpeechRecognition?: new () => Recognition;
        webkitSpeechRecognition?: new () => Recognition;
      };
      const SR = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
      const recognition = SR ? new SR() : null;
      let listening = false;
      if (recognition) {
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = 'en-US';
        recognition.onstart = () => {
          listening = true;
          hud.querySelector('#hf-mic')!.textContent = '●';
        };
        recognition.onend = () => {
          listening = false;
          hud.querySelector('#hf-mic')!.textContent = '🎤';
        };
        recognition.onerror = () => {
          hud.querySelector('#hf-status')!.textContent = 'Mic unavailable — type your command';
        };
        recognition.onresult = (event) => {
          const result = event.results[event.results.length - 1];
          if (result.isFinal) void commands.send(result[0].transcript.trim());
        };
      }
      hud.querySelector('#hf-mic')!.addEventListener('click', async () => {
        const mic = hud.querySelector('#hf-mic')!;
        if (state.__hfWorking) return;
        if (backendRec) {
          mic.textContent = '🎤';
          const samples = await backendRec.stop().catch(() => null);
          backendRec = undefined;
          if (!samples) return;
          hud.querySelector('#hf-status')!.textContent = 'Transcribing…';
          try {
            const text = await voice.wsTranscribe(voice.encodeWav(samples, 16000));
            if (!text.trim()) return;
            input.value = text;
            await commands.send(text);
          } catch {
            hud.querySelector('#hf-status')!.textContent = 'Mic unavailable — type your command';
          }
          return;
        }
        try {
          await voice.startBackendMic();
          mic.textContent = '●';
          hud.querySelector('#hf-status')!.textContent = 'Listening…';
        } catch {
          backendRec = undefined;
        }
        if (backendRec) return;
        if (!recognition) {
          input.focus();
          return;
        }
        if (listening) recognition.stop();
        else
          try {
            recognition.start();
          } catch {
            /* already listening */
          }
      });
    },
    watch(): void {
      if (!document.documentElement) {
        setTimeout(() => installer.watch(), 0);
        return;
      }
      new MutationObserver(() => installer.inject()).observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    },
  };
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', () => installer.inject());
  installer.inject();
  installer.watch();
}

export async function injectHud(serverUrl = 'http://localhost:3000'): Promise<void> {
  const page = getPage();
  await page.context().addInitScript(installHud, serverUrl);
  await page.evaluate(installHud, serverUrl);
}

export async function updateHud(update: HudUpdate): Promise<void> {
  latest = { ...latest, ...update };
  sink?.(update);
  await getPage()
    .evaluate((u: HudUpdate) => {
      const status = document.getElementById('hf-status');
      if (status) status.textContent = u.verification || u.plan || u.status || '';
      const dot = document.getElementById('hf-dot');
      if (dot) {
        dot.className = 'hf-dot';
        if (u.showStop) dot.classList.add('busy');
        else if (u.status === 'Verified') dot.classList.add('ok');
        else if (u.status === 'Failed' || u.status === 'Blocked') dot.classList.add('err');
      }
      const stop = document.getElementById('hf-stop');
      stop?.classList.toggle('on', !!u.showStop);
      const timings = document.getElementById('hf-timings');
      if (timings && u.timings)
        timings.textContent = `${(u.timings.totalMs / 1000).toFixed(1)}s · ${u.timings.modelCalls} AI calls · DOM ${u.timings.observeMs}ms`;
    }, latest)
    .catch(() => {});
}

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
      style.textContent = `#hf-hud{position:fixed;right:16px;bottom:16px;z-index:2147483647;width:310px;padding:14px;border-radius:18px;background:rgba(18,18,20,.96);color:#eee;border:1px solid #333;box-shadow:0 12px 40px #0006;font:12px/1.5 system-ui,sans-serif}#hf-hud input{flex:1;min-width:0;border:1px solid #444;border-radius:9px;background:#222;color:white;padding:9px;font:inherit}#hf-hud button{border:0;border-radius:9px;background:#facc15;color:#111;cursor:pointer;padding:8px 11px;font:inherit}#hf-status{margin:6px 0;overflow-wrap:anywhere}#hf-timings{font-size:10px;color:#aaa;margin-bottom:8px}#hf-row{display:flex;gap:6px}#hf-stop{display:none!important}#hf-stop.on{display:block!important;background:#ef4444!important;color:white!important}`;
      const hud = document.createElement('div');
      hud.id = 'hf-hud';
      hud.innerHTML =
        '<b>HandsFree</b><div id="hf-status">Tap mic or type a command</div><div id="hf-timings"></div><div id="hf-row"><button id="hf-mic" aria-label="Voice input">🎤</button><input id="hf-input" aria-label="HandsFree command" placeholder="Search, open, fill…"><button id="hf-stop">■</button></div>';
      document.head.appendChild(style);
      document.body.appendChild(hud);
      const input = hud.querySelector('input')!;
      let sequence = 0;
      const commands = {
        async send(text: string): Promise<void> {
          if (!text.trim()) return;
          const own = ++sequence;
          state.__hfWorking = true;
          hud.querySelector('#hf-status')!.textContent = `Working: ${text}`;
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
            hud.querySelector('#hf-status')!.textContent = result.interrupted
              ? 'Stopped'
              : `${result.success ? '✓ ' : ''}${result.message ?? 'Finished'}`;
          } catch (error) {
            if (own === sequence)
              hud.querySelector('#hf-status')!.textContent = `Failed: ${(error as Error).message}`;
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
      hud.querySelector('#hf-mic')!.addEventListener('click', () => {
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
      const stop = document.getElementById('hf-stop');
      stop?.classList.toggle('on', !!u.showStop);
      const timings = document.getElementById('hf-timings');
      if (timings && u.timings)
        timings.textContent = `${(u.timings.totalMs / 1000).toFixed(1)}s · ${u.timings.modelCalls} AI calls · DOM ${u.timings.observeMs}ms`;
    }, latest)
    .catch(() => {});
}

/**
 * HandsFree — content script. Runs on YOUR tabs (youtube.com included),
 * not a robot window. Clean card + observe/act/highlight.
 */
const HUD_ID = 'hf-hud';
const STYLE_ID = 'hf-hud-style';
const HIGHLIGHT_CLASS = 'hf-highlight';

const MIC_SVG = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1"/><line x1="12" y1="18" x2="12" y2="22"/></svg>`;
const STOP_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>`;
const MINUS_SVG = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>`;

// Fire-and-forget messaging that stays silent when this build is orphaned
// (extension reloaded/updated — the new build arrives on tab refresh).
function safeSend(msg: Record<string, unknown>): void {
  try {
    if (!chrome.runtime?.id) return;
    const p = chrome.runtime.sendMessage(msg) as unknown as Promise<unknown> | undefined;
    if (p && typeof (p as Promise<unknown>).catch === 'function') {
      (p as Promise<unknown>).catch(() => {});
    }
  } catch {
    // dead context — nothing to do until refresh
  }
}

function connectKeepalive(): void {
  try {
    if (!chrome.runtime?.id) return;
    const p = chrome.runtime.connect({ name: 'keepalive' });
    p.onDisconnect.addListener(() => setTimeout(connectKeepalive, 1000));
  } catch {
    // dead context — refresh brings the new build
  }
}
connectKeepalive();

// extension was reloaded/updated → this context is orphaned; say so instead
// of failing silently on every message (the pill cannot fix itself otherwise)
if ((chrome.runtime as any).onInvalidated) {
  (chrome.runtime as any).onInvalidated.addListener(() => {
    setPillStatus('Extension updated — refresh this tab (Ctrl+Shift+R)');
    setMic('idle');
  });
}

function injectHud(): void {
  if (document.getElementById(HUD_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .${HIGHLIGHT_CLASS}{outline:3px solid #facc15 !important;outline-offset:2px !important;background:rgba(250,204,21,0.15) !important;animation:hf-pulse 1s ease-in-out infinite !important}
    @keyframes hf-pulse{0%,100%{outline-color:#facc15}50%{outline-color:#fde68a}}
    #${HUD_ID} button,#${HUD_ID} input{font:inherit;letter-spacing:inherit}
    #${HUD_ID}{position:fixed;right:20px;bottom:20px;width:300px;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;background:rgba(28,28,30,0.72);backdrop-filter:blur(24px) saturate(180%);-webkit-backdrop-filter:blur(24px) saturate(180%);color:#f5f5f7;z-index:2147483647;border-radius:22px;padding:16px;border:1px solid rgba(255,255,255,0.12);box-shadow:0 16px 48px rgba(0,0,0,0.42),inset 0 1px 0 rgba(255,255,255,0.08);font:13px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;letter-spacing:-0.008em;animation:hf-in 0.32s cubic-bezier(0.32,0.72,0,1)}
    @keyframes hf-in{from{opacity:0;transform:translateY(10px) scale(0.98)}}
    #${HUD_ID} #hf-top{display:flex;align-items:center;gap:8px;margin-bottom:12px}
    #${HUD_ID} #hf-dot{width:7px;height:7px;border-radius:50%;background:#30d158;flex:none;box-shadow:0 0 6px rgba(48,209,88,0.7)}
    #${HUD_ID} #hf-dot.busy{background:#ffd60a;box-shadow:0 0 6px rgba(255,214,10,0.7);animation:hf-blink 1s infinite}
    @keyframes hf-blink{50%{opacity:0.35}}
    #${HUD_ID} #hf-brand{font-size:10.5px;font-weight:600;letter-spacing:0.14em;color:#8e8e93}
    #${HUD_ID} #hf-mode{margin-left:auto;font-size:9px;font-weight:700;letter-spacing:0.1em;padding:2px 7px;border-radius:999px;background:rgba(255,214,10,0.14);color:#ffd60a;border:1px solid rgba(255,214,10,0.35);transition:background 0.2s ease,color 0.2s ease,border-color 0.2s ease}
    #${HUD_ID} #hf-mode.smart{background:rgba(48,209,88,0.14);color:#30d158;border-color:rgba(48,209,88,0.35)}
    #${HUD_ID} #hf-mode.bad{background:rgba(255,69,58,0.14);color:#ff453a;border-color:rgba(255,69,58,0.4)}
    #${HUD_ID} #hf-min{width:24px;height:24px;border-radius:50%;border:0;background:transparent;color:#8e8e93;display:grid;place-items:center;cursor:pointer;transition:background 0.15s ease,color 0.15s ease,transform 0.15s ease}
    #${HUD_ID} #hf-min:hover{background:rgba(255,255,255,0.1);color:#fff}
    #${HUD_ID} #hf-min:active{transform:scale(0.92)}
    #${HUD_ID} #hf-status{color:#f5f5f7;font-weight:500;min-height:20px;margin-bottom:6px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
    #${HUD_ID} #hf-think{font-size:11.5px;line-height:1.45;color:#a1a1a6;min-height:0;margin:0 0 12px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
    #${HUD_ID} #hf-think:empty{display:none;margin:0}
    #${HUD_ID} #hf-think.live{background:linear-gradient(90deg,#a1a1a6 25%,#ffd60a 50%,#a1a1a6 75%);background-size:200% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:hf-shimmer 1.2s linear infinite}
    @keyframes hf-shimmer{to{background-position:-200% 0}}
    #${HUD_ID} #hf-level{height:3px;border-radius:2px;background:rgba(127,127,127,0.25);margin:0 0 12px;overflow:hidden;display:none}
    #${HUD_ID} #hf-level.on{display:block}
    #${HUD_ID} #hf-level i{display:block;height:100%;width:0%;background:#30d158;border-radius:2px}
    #${HUD_ID} #hf-row{display:flex;gap:10px;align-items:center}
    #${HUD_ID} #hf-mic{width:40px;height:40px;flex:none;border-radius:50%;border:0;background:#f5f5f7;color:#1d1d1f;display:grid;place-items:center;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,0.3);transition:transform 0.18s cubic-bezier(0.32,0.72,0,1),background 0.2s ease,box-shadow 0.2s ease}
    #${HUD_ID} #hf-mic:hover{transform:scale(1.06)}
    #${HUD_ID} #hf-mic:active{transform:scale(0.94)}
    #${HUD_ID} #hf-mic:focus-visible{outline:2px solid #ffd60a;outline-offset:2px}
    #${HUD_ID} #hf-mic.listening{background:#ff453a;color:#fff;animation:hf-ring 1s ease-out infinite}
    @keyframes hf-ring{0%{box-shadow:0 0 0 0 rgba(255,69,58,0.5)}100%{box-shadow:0 0 0 12px rgba(255,69,58,0)}}
    #${HUD_ID} #hf-mic.working{background:#ffd60a;color:#1d1d1f}
    #${HUD_ID} #hf-type{flex:1;min-width:0;height:40px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.1);border-radius:14px;color:#fff;font-size:13px;padding:0 14px;outline:none;transition:border-color 0.2s ease,box-shadow 0.2s ease,background 0.2s ease}
    #${HUD_ID} #hf-type::placeholder{color:#8e8e93}
    #${HUD_ID} #hf-type:focus{border-color:rgba(255,214,10,0.7);box-shadow:0 0 0 4px rgba(255,214,10,0.18);background:rgba(255,255,255,0.1)}
    #${HUD_ID}.collapsed #hf-body{display:none}
    #${HUD_ID}.collapsed{width:auto;padding:12px}
    #${HUD_ID}.collapsed #hf-top{margin-bottom:0}
    @media (prefers-color-scheme: light){
      #${HUD_ID}{background:rgba(255,255,255,0.78);color:#1d1d1f;border-color:rgba(0,0,0,0.08);box-shadow:0 16px 48px rgba(0,0,0,0.14),inset 0 1px 0 rgba(255,255,255,0.6)}
      #${HUD_ID} #hf-status{color:#1d1d1f}
      #${HUD_ID} #hf-think{color:#6e6e73}
      #${HUD_ID} #hf-think.live{background:linear-gradient(90deg,#6e6e73 25%,#b8860b 50%,#6e6e73 75%);background-size:200% 100%;-webkit-background-clip:text;background-clip:text;color:transparent}
      #${HUD_ID} #hf-mode{background:rgba(0,0,0,0.05);color:#8a6d1a;border-color:rgba(0,0,0,0.12)}
      #${HUD_ID} #hf-mode.smart{background:rgba(27,138,60,0.1);color:#1b8a3c;border-color:rgba(27,138,60,0.3)}
      #${HUD_ID} #hf-mode.bad{background:rgba(255,69,58,0.12);color:#c72a35;border-color:rgba(255,69,58,0.35)}
      #${HUD_ID} #hf-min:hover{background:rgba(0,0,0,0.06);color:#000}
      #${HUD_ID} #hf-mic{background:#1d1d1f;color:#fff}
      #${HUD_ID} #hf-mic.listening{background:#ff453a;color:#fff}
      #${HUD_ID} #hf-mic.working{background:#ffd60a;color:#1d1d1f}
      #${HUD_ID} #hf-type{background:rgba(0,0,0,0.045);border-color:rgba(0,0,0,0.07);color:#1d1d1f}
      #${HUD_ID} #hf-type::placeholder{color:#8e8e93}
      #${HUD_ID} #hf-type:focus{background:rgba(0,0,0,0.03)}
    }
  `;
  document.head.appendChild(style);
  const hud = document.createElement('div');
  hud.id = HUD_ID;
  hud.innerHTML = `
    <div id="hf-top">
      <span id="hf-dot"></span>
      <span id="hf-brand">HANDSFREE</span>
      <span id="hf-mode">BASIC</span>
      <button id="hf-min" title="Minimize">${MINUS_SVG}</button>
    </div>
    <div id="hf-body">
      <div id="hf-status">Tap mic or type below</div>
      <div id="hf-think"></div>
      <div id="hf-level"><i id="hf-leveli"></i></div>
      <div id="hf-row">
        <button id="hf-mic" title="Tap to speak">${MIC_SVG}</button>
        <input id="hf-type" placeholder="Try “comment nice video”" aria-label="Type command" autocomplete="off" />
      </div>
    </div>
  `;
  (document.body || document.documentElement).appendChild(hud);

  const mic = document.getElementById('hf-mic') as HTMLButtonElement;
  const mode: 'idle' | 'listening' | 'working' = 'idle';
  (window as unknown as { __hfMode: string }).__hfMode = mode;
  mic.addEventListener('click', () => {
    const m = (window as unknown as { __hfMode: string }).__hfMode;
    if (m === 'working') {
      safeSend({ type: 'speech', text: 'stop', isFinal: true });
    } else {
      toggleMic();
    }
  });
  document.getElementById('hf-min')?.addEventListener('click', () => {
    hud.classList.toggle('collapsed');
  });
  const typeEl = document.getElementById('hf-type') as HTMLInputElement | null;
  typeEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const text = typeEl.value.trim();
      if (!text) return;
      typeEl.value = '';
      safeSend({ type: 'speech', text, isFinal: true });
    }
  });
  // first-run nudge: no key saved and pill still idle → point at the toolbar.
  refreshKeyStatus();
  void chrome.runtime
    .sendMessage({ type: 'hudState' })
    .then((res?: { update?: Record<string, unknown> }) => {
      const u = res?.update;
      // restore the run's current state, including a result that landed while
      // this page was reloading (the background only keeps it for a few seconds)
      if (u) applyHudUpdate(u);
    })
    .catch(() => {});
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectHud);
else injectHud();
new MutationObserver(() => {
  if (!document.getElementById(HUD_ID) && document.body) injectHud();
}).observe(document.documentElement, { childList: true, subtree: true });

function setPillStatus(t: string): void {
  const st = document.getElementById('hf-status');
  if (st) st.textContent = t;
}

/** Statuses that are safe to overwrite with a fresh key check. */
const IDLE_STATUS = /^(Tap mic|No key yet|Saved key was rejected|Extension updated)/;

/**
 * Ask the background whether a working key exists, then reflect it on the
 * pill: SMART/BASIC chip + a nudge when there is no (or a rejected) key.
 * Re-run on every `configSaved` so saving in the popup updates open tabs live.
 */
function refreshKeyStatus(): void {
  const setMode = (cls: 'smart' | 'bad' | '', text: string): void => {
    const mode = document.getElementById('hf-mode');
    if (!mode) return;
    mode.textContent = text;
    mode.classList.toggle('smart', cls === 'smart');
    mode.classList.toggle('bad', cls === 'bad');
  };
  try {
    if (!chrome.runtime?.id) throw new Error('dead');
    chrome.runtime
      .sendMessage({ type: 'hello' })
      .then((res: any) => {
        const hasKey = !!(res && res.hasKey);
        const bad = hasKey && res.keyOk === false;
        const smart = hasKey && !bad;
        setMode(bad ? 'bad' : smart ? 'smart' : '', bad ? 'KEY?' : smart ? 'SMART' : 'BASIC');
        const st = document.getElementById('hf-status');
        if (!st || !IDLE_STATUS.test(st.textContent || '')) return; // command in flight
        if (!res) st.textContent = 'Extension updated — refresh this tab';
        else if (!hasKey)
          st.textContent = 'No key yet — open the toolbar popup to enable smart mode';
        else if (bad)
          st.textContent = 'Saved key was rejected — open the popup, hit Test, then Save';
        else st.textContent = 'Tap mic or type below';
      })
      .catch(() => {
        setMode('', 'BASIC');
        setPillStatus('Extension updated — refresh this tab');
      });
  } catch {
    setMode('', 'BASIC');
    setPillStatus('Extension updated — refresh this tab');
  }
}

// --- voice input: runs HERE in the page, not in the offscreen document ---
// The tap is a real user gesture and the mic permission bubble appears
// on the actual site (youtube.com asks once, then remembers).
// --- voice input: we own the audio pipeline (getUserMedia + MediaRecorder),
// transcribed with the saved provider key. A live level bar proves sound
// arrives — "no audio" is always visible, never a mystery.
type RecState = {
  mr: MediaRecorder;
  stream: MediaStream;
  chunks: Blob[];
  raf: number;
  analyser: AnalyserNode;
  actx: AudioContext;
  startedAt: number;
  lastSoundAt: number;
  lastSec: number;
  stopTimer: number;
};
let recording: RecState | null = null;
const REC_MAX_MS = 20000;
const SILENCE_MS = 1600;
const LEVEL_GATE = 0.02;

/** Pre-flight mic check: names the exact blocker instead of failing silent. */
async function diagnoseMic(): Promise<string | null> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined')
    return 'Voice needs Chrome desktop — type instead';
  try {
    const devices = await navigator.mediaDevices?.enumerateDevices?.();
    if (devices && !devices.some((d) => d.kind === 'audioinput')) {
      return 'No microphone found on this device — plug one in or type instead';
    }
  } catch {
    // enumerate unavailable — continue to permission check
  }
  try {
    const st = await navigator.permissions.query({ name: 'microphone' });
    if (st.state === 'denied') {
      return 'Microphone is Blocked for this site — click the icon left of the address bar → Site settings → Microphone → Allow, then tap mic again';
    }
  } catch {
    // permissions API unavailable — continue to start attempt
  }
  return null;
}

function toggleMic(): void {
  if (recording) {
    stopRecording();
    return;
  }
  void startRecording();
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result ?? '').split(',')[1] ?? '');
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

function setLevel(on: boolean, frac = 0): void {
  const wrap = document.getElementById('hf-level');
  const fill = document.getElementById('hf-leveli') as HTMLElement | null;
  if (wrap) wrap.classList.toggle('on', on);
  if (fill) fill.style.width = `${Math.round(Math.min(1, Math.max(0, frac)) * 100)}%`;
}

async function startRecording(): Promise<void> {
  // fast local pre-checks first (no device / hard-blocked), then the real prompt
  const problem = await diagnoseMic();
  if (problem) {
    setPillStatus(problem);
    return;
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e: unknown) {
    const n = (e as Error)?.name || '';
    setMic('idle');
    setPillStatus(
      n === 'NotAllowedError'
        ? 'Mic blocked — click the icon left of the address bar → Site settings → Microphone → Allow, then tap again'
        : n === 'NotFoundError' || n === 'OverconstrainedError'
          ? 'No microphone found — plug one in or type instead'
          : n === 'NotReadableError'
            ? 'Mic is busy in another app — close it and tap again'
            : 'Mic issue (' + (n || 'unknown') + ') — try again or type instead',
    );
    return;
  }
  const mime =
    ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => {
      try {
        return MediaRecorder.isTypeSupported(m);
      } catch {
        return false;
      }
    }) || '';
  const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  const actx = new AudioContext();
  const analyser = actx.createAnalyser();
  analyser.fftSize = 512;
  try {
    actx.createMediaStreamSource(stream).connect(analyser);
  } catch {
    /* level meter optional — recording still works */
  }
  const st: RecState = {
    mr,
    stream,
    chunks: [],
    raf: 0,
    analyser,
    actx,
    startedAt: Date.now(),
    lastSoundAt: Date.now(),
    lastSec: -1,
    stopTimer: 0,
  };
  mr.ondataavailable = (ev) => {
    if (ev.data && ev.data.size) st.chunks.push(ev.data);
  };
  mr.onerror = () => {
    if (recording === st) {
      stopRecording();
      setPillStatus('Recording failed — try again or type instead');
    }
  };
  mr.onstop = () => {
    st.stream.getTracks().forEach((t) => t.stop());
    void st.actx.close().catch(() => {});
    if (!st.chunks.length) {
      setPillStatus('Nothing heard — speak closer or type instead');
      return;
    }
    setPillStatus('Heard you — transcribing…');
    const blob = new Blob(st.chunks, { type: mr.mimeType || 'audio/webm' });
    blobToBase64(blob).then(
      (b64) => {
        if (!b64) {
          setPillStatus('Recording failed — try again or type instead');
          return;
        }
        safeSend({ type: 'speechAudio', audio: b64, mime: blob.type });
      },
      () => setPillStatus('Recording failed — try again or type instead'),
    );
  };
  recording = st;
  setMic('listening');
  setLevel(true, 0);
  try {
    mr.start(250);
  } catch {
    recording = null;
    setMic('idle');
    setLevel(false);
    setPillStatus('Mic busy — try again');
    return;
  }
  st.stopTimer = window.setTimeout(() => stopRecording(), REC_MAX_MS);
  meterLoop(st);
}

/** Level proof + elapsed clock + silence auto-stop. */
function meterLoop(st: RecState): void {
  const data = new Uint8Array(st.analyser.frequencyBinCount);
  const tick = () => {
    if (recording !== st) return;
    st.analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / data.length);
    setLevel(true, rms * 5);
    const now = Date.now();
    if (rms > LEVEL_GATE) st.lastSoundAt = now;
    const sec = Math.floor((now - st.startedAt) / 1000);
    if (sec !== st.lastSec) {
      st.lastSec = sec;
      setPillStatus(`Listening ${sec}s — speak, tap mic to stop`);
    }
    if (now - st.lastSoundAt > SILENCE_MS && now - st.startedAt > 1200) {
      stopRecording();
      return;
    }
    st.raf = requestAnimationFrame(tick);
  };
  st.raf = requestAnimationFrame(tick);
}

function stopRecording(): void {
  const st = recording;
  recording = null;
  if (!st) return;
  cancelAnimationFrame(st.raf);
  window.clearTimeout(st.stopTimer);
  setMic('idle'); // background marks working again when transcribing/running
  setLevel(false);
  try {
    if (st.mr.state !== 'inactive') st.mr.stop();
    else st.stream.getTracks().forEach((t) => t.stop());
  } catch {
    st.stream.getTracks().forEach((t) => t.stop());
  }
}

function setMic(mode: 'idle' | 'listening' | 'working'): void {
  (window as unknown as { __hfMode: string }).__hfMode = mode;
  const mic = document.getElementById('hf-mic');
  if (!mic) return;
  mic.classList.toggle('listening', mode === 'listening');
  mic.classList.toggle('working', mode === 'working');
  mic.innerHTML = mode === 'working' ? STOP_SVG : MIC_SVG;
  mic.title = mode === 'working' ? 'Stop' : 'Tap to speak';
}

// NOTE: no import/export here — content scripts load as classic scripts,
// one module token kills the whole file (no pill). Keep this file dependency-free.
type Candidate = {
  id: number;
  selector: string;
  description: string;
  method?: string;
  role?: string;
  name?: string;
  value?: string;
  href?: string;
  order?: number;
  checked?: boolean;
  selected?: boolean;
  sensitive?: boolean;
  options?: Array<{ label: string; value: string }>;
};

type ToolReceipt = {
  ok: true;
  tool: 'click' | 'fill' | 'pressEnter' | 'scroll';
  targetId?: number;
  valueMatches?: boolean;
  changed?: boolean;
  checked?: boolean;
  selected?: boolean;
  submission?: 'form' | 'keyboard';
};

// Broad net — the role filter below decides what is truly actionable.
const OBSERVE_SELECTOR =
  'button, a[href], input, select, textarea, [contenteditable="true"], [contenteditable=""], [role], [onclick], summary, [tabindex]:not([tabindex="-1"])';

// Roles a voice command can meaningfully act on. Everything else is noise.
const ACTIONABLE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'option',
]);

function computedRole(el: Element): string {
  const explicit = el.getAttribute('role');
  if (explicit) return explicit.split(' ')[0].toLowerCase();
  const tag = el.tagName.toLowerCase();
  if (tag === 'button') return 'button';
  if (tag === 'a' && el.hasAttribute('href')) return 'link';
  if (tag === 'summary') return 'button';
  if (tag === 'select') return 'combobox';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'input') {
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    if (t === 'hidden' || t === 'submit' || t === 'button') return t === 'hidden' ? '' : 'button';
    if (t === 'checkbox') return 'checkbox';
    if (t === 'radio') return 'radio';
    if (t === 'search') return 'searchbox';
    if (['text', 'email', 'password', 'tel', 'url', 'number'].includes(t)) return 'textbox';
    return '';
  }
  if ((el as HTMLElement).isContentEditable) return 'textbox';
  return '';
}

/** Accessible-name computation: labelledby > label > aria-label > text > placeholder. */
function accessibleName(el: Element): string {
  const labelledby = el.getAttribute('aria-labelledby');
  if (labelledby) {
    const parts = labelledby
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
      .filter(Boolean);
    if (parts.length) return parts.join(' ');
  }
  const id = el.id;
  if (id) {
    const root = el.getRootNode() as Document | ShadowRoot;
    const label = root.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent?.trim();
    if (label) return label;
  }
  const wrapping = (el as HTMLElement).closest('label')?.textContent?.trim();
  if (wrapping) return wrapping;
  const field = ['textbox', 'searchbox', 'combobox'].includes(computedRole(el));
  return (
    el.getAttribute('aria-label')?.trim() ||
    (!field ? el.textContent?.trim() : '') ||
    el.getAttribute('placeholder')?.trim() ||
    el.getAttribute('data-placeholder')?.trim() ||
    el.getAttribute('alt')?.trim() ||
    el.getAttribute('title')?.trim() ||
    (!field ? el.getAttribute('value')?.trim() : '') ||
    ''
  );
}

function isVisible(el: Element): boolean {
  const html = el as HTMLElement;
  const r = html.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const s = getComputedStyle(html);
  if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false;
  if ((html as HTMLInputElement).type === 'hidden') return false;
  return true;
}

/**
 * ARIA-first observation: every actionable control as role + accessible name —
 * the language LLMs natively understand. Scans deep (cap 200); the background
 * ranks by intent and sends only the top 15 to the model.
 *
 * Shadow-DOM aware: component pages (YouTube et al) hide their controls
 * inside open shadow roots, invisible to document.querySelectorAll. We walk
 * into them, and cache live element handles — a selector string cannot cross
 * a shadow boundary, but the cached handle can.
 */
const elCache = new Map<number, Element>();
let nextElementId = 0;

function collectDeep(root: Document | ShadowRoot, into: Element[], depth: number): void {
  if (depth > 6 || into.length >= 600) return;
  root.querySelectorAll(OBSERVE_SELECTOR).forEach((el) => {
    if (into.length < 600) into.push(el);
  });
  if (depth >= 6) return;
  root.querySelectorAll('*').forEach((el) => {
    const sr = (el as HTMLElement).shadowRoot;
    if (sr) collectDeep(sr, into, depth + 1);
  });
}

/** IDs identify the exact observed handle; a replacement must be re-observed. */
function resolveEl(id: number | undefined, selector: string): HTMLElement | null {
  if (id !== undefined) {
    const cached = elCache.get(id);
    return cached?.isConnected ? (cached as HTMLElement) : null;
  }
  return document.querySelector(selector) as HTMLElement | null;
}

async function observe(): Promise<Candidate[]> {
  elCache.forEach((el) => {
    try {
      el.removeAttribute('data-hf-id');
    } catch {
      /* detached — dropped below */
    }
  });
  elCache.clear();
  const raw: Element[] = [];
  collectDeep(document, raw, 0);
  const els = raw.filter((el) => {
    if ((el as HTMLElement).closest(`#${HUD_ID}`)) return false;
    if (!ACTIONABLE_ROLES.has(computedRole(el))) return false;
    if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') return false;
    return isVisible(el);
  });

  return els.slice(0, 200).map((el, i) => {
    const id = nextElementId++;
    elCache.set(id, el);
    try {
      (el as HTMLElement).setAttribute('data-hf-id', String(id));
    } catch {
      /* some shadow hosts reject attributes — cache still holds the handle */
    }
    const role = computedRole(el);
    const isFill = role === 'textbox' || role === 'searchbox' || role === 'combobox';
    const sensitive = el instanceof HTMLInputElement && el.type === 'password';
    const name = accessibleName(el).replace(/\s+/g, ' ').slice(0, 80) || role;
    return {
      id,
      description: `${role} "${name}"`,
      selector: `[data-hf-id="${id}"]`,
      method: isFill ? 'fill' : 'click',
      role,
      name,
      order: i,
      value: isFill
        ? sensitive
          ? '[redacted]'
          : fieldValue(el as HTMLElement).slice(0, 120)
        : undefined,
      sensitive: sensitive || undefined,
      href: el instanceof HTMLAnchorElement ? el.href : undefined,
      checked:
        el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)
          ? el.checked
          : el.hasAttribute('aria-checked')
            ? el.getAttribute('aria-checked') === 'true'
            : undefined,
      selected: el.hasAttribute('aria-selected')
        ? el.getAttribute('aria-selected') === 'true'
        : undefined,
      options:
        el instanceof HTMLSelectElement
          ? Array.from(el.options)
              .filter((o) => !o.matches(':disabled'))
              .slice(0, 20)
              .map((o) => ({ label: o.label, value: o.value }))
          : undefined,
    };
  });
}

function pageContext(): { headings: string[]; messages: string[]; text: string } {
  const texts = (selector: string): string[] =>
    Array.from(document.querySelectorAll(selector))
      .filter((el) => !(el as HTMLElement).closest(`#${HUD_ID}`) && isVisible(el))
      .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160))
      .filter(Boolean)
      .slice(0, 8);
  const invalid = Array.from(document.querySelectorAll('input, select, textarea'))
    .filter(
      (el) =>
        isVisible(el) &&
        (el as HTMLInputElement).willValidate &&
        !(el as HTMLInputElement).validity.valid,
    )
    .map((el) => `${accessibleName(el) || 'Field'}: ${(el as HTMLInputElement).validationMessage}`)
    .slice(0, 4);
  // The model can only reason about what it is shown: give it the readable text
  // of the main region, so "summarize", "cheapest", "what does it say" can work.
  // Take the RICHEST content region, not the first match: some sites ship a
  // decorative <main>/<article> (books.toscrape: 48 chars) while the real
  // content is in the body. Prefer a region only when it is substantial.
  const norm = (el: Element | null): string =>
    ((el as HTMLElement | null)?.innerText ?? '').replace(/\s+/g, ' ').trim();
  const bodyText = norm(document.body);
  const regions = Array.from(document.querySelectorAll('main, [role="main"], article'))
    .map(norm)
    .sort((a, b) => b.length - a.length);
  const richest = regions[0] ?? '';
  let text = richest.length > bodyText.length * 0.4 ? richest : bodyText;
  const hud = document.getElementById(HUD_ID) as HTMLElement | null;
  if (hud) text = text.replace((hud.innerText ?? '').replace(/\s+/g, ' ').trim(), '');
  return {
    headings: texts('h1, h2, [role="heading"]'),
    messages: [
      ...texts('[role="alert"], [role="status"], [aria-live="assertive"], [aria-live="polite"]'),
      ...invalid,
    ],
    // head+tail is applied again by the loop; keep a generous sample here
    text: text.slice(0, 6000),
  };
}

async function scrollPage(): Promise<ToolReceipt> {
  // Pages like Gmail scroll an inner container, not the window: walk up to the
  // nearest scrollable ancestor and report the change from THAT element.
  const scroller = (): HTMLElement => {
    for (
      let node = document.scrollingElement as HTMLElement | null;
      node;
      node = node.parentElement
    ) {
      if (node.scrollHeight > node.clientHeight + 40) return node;
    }
    return document.body;
  };
  const target = scroller();
  const before = target.scrollTop;
  const step = Math.round((target.clientHeight || window.innerHeight) * 0.8);
  target.scrollBy({ top: step, behavior: 'instant' as ScrollBehavior });
  if (target.scrollTop === before)
    window.scrollBy({ top: step, behavior: 'instant' as ScrollBehavior });
  return { ok: true, tool: 'scroll', changed: target.scrollTop !== before };
}

let lastHl: Element | null = null;
async function highlight(selector: string, id?: number): Promise<void> {
  try {
    lastHl?.classList.remove(HIGHLIGHT_CLASS);
  } catch {
    /* detached */
  }
  lastHl = null;
  const el = resolveEl(id, selector);
  if (el) {
    lastHl = el;
    el.classList.add(HIGHLIGHT_CLASS);
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    await new Promise((r) => setTimeout(r, 150));
  }
}

function fieldValue(el: HTMLElement): string {
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  )
    return el.value;
  return el.isContentEditable ? (el.textContent ?? '') : '';
}

function actionableTarget(id: number | undefined, selector: string): HTMLElement {
  const el = resolveEl(id, selector);
  if (!el) throw new Error('Target disappeared; observe again');
  if (!isVisible(el) || el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true')
    throw new Error('Target is hidden or disabled; observe again');
  return el;
}

async function act(
  candidate: Candidate,
  tool: 'click' | 'fill',
  value?: string,
): Promise<ToolReceipt> {
  const el = actionableTarget(candidate.id, candidate.selector);
  if (tool !== 'click' && tool !== 'fill')
    throw new Error('Action needs an explicit click or fill tool');
  if (tool === 'click') {
    el.click();
    setTimeout(() => el.classList.remove(HIGHLIGHT_CLASS), 300);
    return {
      ok: true,
      tool,
      targetId: candidate.id,
      checked:
        el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)
          ? el.checked
          : undefined,
      selected: el.hasAttribute('aria-selected')
        ? el.getAttribute('aria-selected') === 'true'
        : undefined,
    };
  }
  if (typeof value !== 'string') throw new Error('Fill needs a value');
  if (el.hasAttribute('readonly') || el.getAttribute('aria-readonly') === 'true')
    throw new Error('Field is read-only');
  if (!(
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    el.isContentEditable
  ))
    throw new Error('Target cannot be filled; choose a textbox or select');
  if (
    el instanceof HTMLInputElement &&
    !['text', 'search', 'email', 'password', 'tel', 'url', 'number'].includes(el.type)
  )
    throw new Error('Target is not a text input');
  let expected = value;
  el.focus();
  if (el.isContentEditable) {
    // rich editors (YouTube comments): execCommand registers as real typing,
    // textContent assignment is often ignored by the editor framework
    let done = false;
    try {
      const sel = window.getSelection();
      sel?.selectAllChildren(el);
      done = document.execCommand('insertText', false, value);
    } catch {
      done = false;
    }
    if (!done) el.textContent = value;
    el.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        composed: true,
        data: value,
        inputType: 'insertText',
      }),
    );
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    // Bypass framework-installed instance setters so its change tracker sees input.
    const proto =
      el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  } else if (el instanceof HTMLSelectElement) {
    const options = Array.from(el.options).filter(
      (o) =>
        !o.disabled &&
        !(o.parentElement instanceof HTMLOptGroupElement && o.parentElement.disabled),
    );
    const exact = options.filter((o) => o.value === value);
    const matches = exact.length
      ? exact
      : options.filter((o) => o.label.trim().toLowerCase() === value.trim().toLowerCase());
    if (matches.length !== 1)
      throw new Error('Select option is missing or ambiguous; use a listed option value');
    expected = matches[0].value;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, expected);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }
  await new Promise((r) => setTimeout(r, 100));
  if (!el.isConnected || fieldValue(el) !== expected)
    throw new Error('Requested value did not stick; observe again');
  setTimeout(() => el.classList.remove(HIGHLIGHT_CLASS), 300);
  return { ok: true, tool, targetId: candidate.id, valueMatches: true };
}

async function pressEnter(selector: string, id?: number): Promise<ToolReceipt> {
  const el = actionableTarget(id, selector);
  const form = (el as HTMLInputElement).form ?? el.closest('form');
  el.focus();
  let submitted = false;
  let handled = false;
  let changed = false;
  let validation = '';
  const beforeUrl = location.href;
  const onSubmit = () => {
    submitted = true;
  };
  const onInvalid = (e: Event) => {
    validation = (e.target as HTMLInputElement).validationMessage;
  };
  const observer = new MutationObserver((records) => {
    if (
      records.some((record) => {
        const node = record.target instanceof Element ? record.target : record.target.parentElement;
        return node && !node.closest(`#${HUD_ID}`) && (!form || form.contains(node));
      })
    )
      changed = true;
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  form?.addEventListener('submit', onSubmit, true);
  form?.addEventListener('invalid', onInvalid, true);
  try {
    for (const type of ['keydown', 'keypress', 'keyup']) {
      if (type === 'keypress' && (submitted || handled)) continue;
      const event = new KeyboardEvent(type, {
        bubbles: true,
        composed: true,
        cancelable: true,
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
      });
      if (!el.dispatchEvent(event)) handled = true;
    }
    // Give application handlers a turn before using native form submission.
    await new Promise((r) => setTimeout(r, 50));
    if (form && !submitted && !handled && !changed && location.href === beforeUrl) {
      const isSubmitter = (node: Element): boolean =>
        (node instanceof HTMLButtonElement || node instanceof HTMLInputElement) &&
        node.type === 'submit' &&
        !node.disabled;
      const submitter = isSubmitter(el) ? el : Array.from(form.elements).find(isSubmitter);
      HTMLFormElement.prototype.requestSubmit.call(form, submitter as HTMLElement | undefined);
      if (validation) throw new Error(`Form validation blocked submission: ${validation}`);
      if (!submitted) throw new Error('Form did not submit; observe validation messages');
    }
    if (!submitted && !handled && !changed && location.href === beforeUrl)
      throw new Error('Enter had no observable effect; try the submit button');
    return {
      ok: true,
      tool: 'pressEnter',
      targetId: id,
      submission: submitted ? 'form' : 'keyboard',
    };
  } finally {
    observer.disconnect();
    form?.removeEventListener('submit', onSubmit, true);
    form?.removeEventListener('invalid', onInvalid, true);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'observe') {
        const candidates = await observe();
        sendResponse({ candidates, context: pageContext() });
      } else if (msg.type === 'scroll') {
        sendResponse(await scrollPage());
      } else if (msg.type === 'highlight') {
        await highlight(msg.selector, msg.id);
        sendResponse({ ok: true });
      } else if (msg.type === 'act') {
        sendResponse(await act(msg.candidate, msg.tool, msg.value));
      } else if (msg.type === 'readValue') {
        const el = actionableTarget(msg.id, msg.selector);
        sendResponse({
          ok: true,
          value:
            el instanceof HTMLInputElement && el.type === 'password'
              ? '[redacted]'
              : fieldValue(el),
        });
      } else if (msg.type === 'playerQuality') {
        const player = document.getElementById('movie_player') as unknown as {
          getAvailableQualityLevels?: () => string[];
          setPlaybackQuality?: (q: string) => void;
          setPlaybackQualityRange?: (min: string, max: string) => void;
        } | null;
        const levels: string[] =
          typeof player?.getAvailableQualityLevels === 'function'
            ? (player.getAvailableQualityLevels() ?? [])
            : [];
        if (!player || !levels.length) {
          sendResponse({ ok: false, error: 'no video player with quality levels on this page' });
        } else {
          const want: number | null = typeof msg.want === 'number' ? msg.want : null;
          const pick = want
            ? (levels.find((l) => l.includes(String(want))) ?? levels[0])
            : levels[0];
          player.setPlaybackQualityRange?.(pick, pick);
          player.setPlaybackQuality?.(pick);
          sendResponse({ ok: true, level: pick });
        }
      } else if (msg.type === 'pressEnter') {
        sendResponse(await pressEnter(msg.selector, msg.id));
      } else if (msg.type === 'configSaved') {
        // popup saved a key → re-probe and flip the pill without a reload
        refreshKeyStatus();
        sendResponse({ ok: true });
      } else if (msg.type === 'hud') {
        applyHudUpdate(msg.update);
        sendResponse({ ok: true });
      }
    } catch (e) {
      // never leave the caller hanging with a dead port — report why
      sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  })();
  return true;
});

/**
 * Apply one pill update. Also used on load: after a navigation the page is new,
 * so the background replays the run's current state instead of showing "idle".
 */
function applyHudUpdate(u: Record<string, unknown>): void {
  {
    const uu = u as unknown as {
      thought?: string;
      thinking?: boolean;
      transcript?: string;
      isFinal?: boolean;
      plan?: string;
      status?: string;
      verification?: string;
      working?: boolean;
      showStop?: boolean;
      showMic?: boolean;
    };
    const u2 = uu;
    const st = document.getElementById('hf-status');
    const dot = document.getElementById('hf-dot');
    const think = document.getElementById('hf-think');
    if (think && u2.thought !== undefined) think.textContent = u2.thought;
    if (think) think.classList.toggle('live', !!u2.thinking);
    if (u2.transcript !== undefined && st) {
      st.textContent = u2.isFinal ? `Heard: "${u2.transcript}"` : u2.transcript || 'Listening…';
    }
    if (u2.plan !== undefined && st && u2.plan) st.textContent = u2.plan;
    if (u2.status !== undefined && st) st.textContent = u2.status;
    if (u2.verification !== undefined && st && u2.verification) st.textContent = u2.verification;
    // Terminal result (verification present, or a settled status) must
    // ALWAYS release the mic — otherwise the button stays a stop square
    // after the first command and "tap to speak" becomes "tap to stop".
    const terminal =
      u2.verification !== undefined ||
      /verified|blocked|failed|interrupted|stopped|\bdone\b/i.test(u2.status || '');
    const working =
      u2.working ??
      (terminal
        ? false
        : u2.showStop || (u2.status && !/idle|need help|interrupt/i.test(u2.status)));
    if (dot) dot.classList.toggle('busy', !!working || !!u2.showMic);
    if (u2.showMic) setMic('listening');
    else if (working) setMic('working');
    else setMic('idle');
  }
}

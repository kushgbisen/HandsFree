/**
 * HandsFree preflight — run this 10 minutes before the demo starts.
 *
 *   npm run preflight
 *
 * It exercises the REAL code path (getLLMInfo → plan → parseDecision, browser
 * launch, target reachability) so anything that would fail on stage fails here
 * instead. Read-only: no server start, no state mutation.
 */
import 'dotenv/config';
import { chromium } from 'playwright';
import { getLLMInfo, hasLLM, validateLLM } from '../src/agent/llm.js';
import { plan } from '../src/agent/planner.js';
import type { Candidate, Observation } from '../src/browser/observe.js';

type Level = 'pass' | 'warn' | 'fail';
const results: Array<{ level: Level; name: string; detail: string }> = [];

function record(level: Level, name: string, detail = ''): void {
  results.push({ level, name, detail });
  const glyph =
    level === 'pass'
      ? '\x1b[32m✓\x1b[0m'
      : level === 'warn'
        ? '\x1b[33m!\x1b[0m'
        : '\x1b[31m✗\x1b[0m';
  console.log(`${glyph} ${name}${detail ? ` — ${detail}` : ''}`);
}

console.log('\n\x1b[1mHandsFree preflight\x1b[0m');

// ------------------------------------------------------- 1. model + decision
if (!hasLLM()) {
  record('fail', 'model provider', 'no key configured — the agent would run in basic no-AI mode');
} else {
  record('pass', 'model provider', getLLMInfo());
  try {
    await validateLLM();
  } catch (error) {
    record('warn', 'key probe', (error as Error).message.slice(0, 90));
  }
  // One real decision through the real prompt/schema, twice: the second call
  // shows warm latency, which is what the demo actually experiences.
  const observation: Observation = {
    url: 'https://duckduckgo.com/',
    title: 'DuckDuckGo',
    text: 'Search the web privately.',
    alerts: [],
    revision: 0,
    candidates: [
      {
        id: 1,
        selector: '[data-hf-id="1"]',
        description: 'searchbox "Search"',
        name: 'Search',
        role: 'searchbox',
        method: 'fill',
        order: 0,
        main: true,
      },
      {
        id: 2,
        selector: '[data-hf-id="2"]',
        description: 'button "Search"',
        name: 'Search',
        role: 'button',
        method: 'click',
        order: 1,
      },
    ] as Candidate[],
  };
  const timings: number[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = performance.now();
    try {
      const decision = await plan(
        'search for red panda facts',
        observation,
        [],
        AbortSignal.timeout(20000),
        attempt === 0 ? '' : 'Previous reply was not usable.',
      );
      timings.push(Math.round(performance.now() - started));
      if (!('action' in decision) && !('actions' in decision) && !('done' in decision))
        throw new Error('unexpected decision shape');
      if (attempt === 1) {
        const warm = Math.max(...timings);
        const first = timings[0];
        const level: Level = warm < 3000 ? 'pass' : warm < 6000 ? 'warn' : 'fail';
        record(
          level,
          'decision round-trip',
          `${first}ms cold, ${warm}ms warm${
            level === 'pass'
              ? ' — each demo step costs about this'
              : level === 'warn'
                ? ' — sluggish; expect long runs on 3-task commands'
                : ' — too slow for a live demo; switch model before you demo'
          }`,
        );
      }
    } catch (error) {
      record('fail', 'decision round-trip', (error as Error).message.slice(0, 140));
      break;
    }
  }
}

// -------------------------------------------------- 2. voice transcription
const sttProvider = process.env.STT_PROVIDER;
const geminiKey =
  process.env.AISTUDIO_API_KEY || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;
const sttEngine =
  sttProvider === 'none'
    ? null
    : sttProvider === 'windows' || (process.platform === 'win32' && !sttProvider)
      ? 'windows System.Speech (offline, no key)'
      : sttProvider === 'local'
        ? 'local Whisper tiny.en (offline, no key)'
        : sttProvider === 'openai' && process.env.OPENAI_API_KEY
          ? 'openai:whisper-1'
          : geminiKey
            ? `aistudio:${process.env.STT_MODEL ?? process.env.GEMINI_MODEL ?? 'gemini-3.1-flash-lite'}`
            : null;
if (sttEngine) record('pass', 'voice transcription', sttEngine);
else record('warn', 'voice transcription', 'no backend STT — falls back to browser Web Speech');

// ------------------------------------------------------------- 3. browser
const headless = process.env.HEADLESS === 'true';
try {
  const started = Date.now();
  let browser;
  try {
    browser = await chromium.launch({ headless, ...(headless ? {} : { channel: 'chrome' }) });
  } catch {
    browser = await chromium.launch({ headless, ...(headless ? { channel: 'chrome' } : {}) });
  }
  const page = await browser.newPage();
  await page.goto('about:blank');
  await browser.close();
  record(
    'pass',
    'browser launch',
    `${headless ? 'headless' : 'headed Chrome'} in ${Date.now() - started}ms${headless ? ' — judges will not see the page; set HEADLESS=false' : ''}`,
  );
} catch (error) {
  record('fail', 'browser launch', (error as Error).message.split('\n')[0]);
}

// ------------------------------------------------------------- 4. targets
type Target = { label: string; url: string; expect: RegExp; demo: boolean };
const targets: Target[] = [
  {
    label: 'wikipedia',
    url: 'https://en.wikipedia.org/wiki/Red_panda',
    expect: /red panda/i,
    demo: true,
  },
  { label: 'duckduckgo', url: 'https://duckduckgo.com/', expect: /duckduckgo/i, demo: true },
  { label: 'youtube', url: 'https://www.youtube.com/', expect: /youtube/i, demo: true },
  {
    label: 'demo login site',
    url: 'https://the-internet.herokuapp.com/login',
    expect: /username|password/i,
    demo: true,
  },
  { label: 'google', url: 'https://www.google.com/', expect: /google/i, demo: false },
];

async function probe({ label, url, expect, demo }: Target): Promise<void> {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    const body = await response.text();
    const wall = /unusual traffic|sorry\/index|verify (?:that )?you are human/i.test(body);
    const ms = Date.now() - started;
    if (wall)
      record(demo ? 'fail' : 'pass', label, `bot-blocked here (${ms}ms) — keep it out of the demo`);
    else if (response.ok && expect.test(body))
      record('pass', label, `HTTP ${response.status} in ${ms}ms`);
    else
      record('warn', label, `unexpected content (HTTP ${response.status}) — pick another target`);
  } catch (error) {
    record(demo ? 'warn' : 'pass', label, `unreachable: ${(error as Error).message.slice(0, 60)}`);
  }
}
await Promise.all(targets.map(probe));

// ------------------------------------------------- 5. local server + fixtures
const ports = [Number(process.env.PORT ?? 3000), 3000, 3001, 3002, 4000];
let live: string | null = null;
for (const port of [...new Set(ports)]) {
  try {
    const response = await fetch(`http://localhost:${port}/health`, {
      signal: AbortSignal.timeout(1500),
    });
    if (response.ok) {
      const info = (await response.json()) as { model?: string; stt?: string };
      live = `http://localhost:${port}`;
      record('pass', 'local server', `${live} · model ${info.model} · stt ${info.stt}`);
      break;
    }
  } catch {
    /* not this port */
  }
}
if (live) {
  try {
    const form = await fetch(`${live}/form.html`, { signal: AbortSignal.timeout(3000) });
    if (form.ok) record('pass', 'form fixture', `${live}/form.html — the zero-network demo target`);
    else
      record(
        'warn',
        'form fixture',
        'form.html not served; run `npm run build` or use npm run dev',
      );
  } catch {
    record('warn', 'form fixture', 'could not load /form.html');
  }
} else {
  record('warn', 'local server', 'not running — start it with `npm run dev` before you present');
}

console.log('\n\x1b[1mVerified demo script\x1b[0m');
console.log('  1. open http://localhost:PORT/form.html, then fill out the form:');
console.log(
  '       name Alice, email alice@example.com, topic Contact, then click Submit   ~5s, no network risk',
);
console.log(
  '  2. login to the-internet.herokuapp.com                                     ~4s, 0 AI calls',
);
console.log('  3. open Wikipedia, then search for red panda, then open the first result     ~7s');
console.log(
  '  4. remember that I need two tickets for Friday evening → what do you remember   instant',
);
console.log(
  '  5. open YouTube, then search for Interstellar trailer, then play the first result   ~13s',
);

const failed = results.filter((r) => r.level === 'fail');
const warned = results.filter((r) => r.level === 'warn');
const passed = results.length - failed.length - warned.length;
if (failed.length) {
  console.log(
    `\x1b[31mNOT READY TO DEMO\x1b[0m — ${passed} pass, ${warned.length} warn, ${failed.length} fail\n`,
  );
  for (const f of failed) console.log(`  fix: ${f.name} — ${f.detail}`);
  console.log('');
} else {
  console.log(
    `\x1b[${warned.length ? '33mREADY (warnings above)' : '32mREADY TO DEMO'}\x1b[0m — ${passed} pass, ${warned.length} warn\n`,
  );
}
process.exitCode = failed.length ? 1 : 0;

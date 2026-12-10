/**
 * HandsFree evaluation suite - runs real commands through the REAL extension.
 *
 *   npm run eval                      # 10 fixed goals, pass/fail + median time
 *   npm run eval -- --shots           # also refresh docs/img/*.png
 *   ONLY="open Wikipedia" npm run eval # subset, matched against goal text
 *
 * Provider/model come from .env (LLM_PROVIDER); override with
 *   P_PROVIDER=opencode P_MODEL=glm-5.3-flash npm run eval
 *
 * Each goal gets its own tab, so a bot-walled page cannot contaminate the next
 * one. Nothing is asserted in advance: the suite reports what actually happened.
 */
import 'dotenv/config';
import { chromium } from 'playwright';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const EXT = path.resolve('extension');
const IMG = path.resolve('docs/img');
mkdirSync(IMG, { recursive: true });

const ctx = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'hf-suite-')), {
  headless: true,
  channel: 'chromium',
  viewport: { width: 1280, height: 820 },
  deviceScaleFactor: 2,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const extId = new URL(sw.url()).host;
const PROVIDER = process.env.P_PROVIDER ?? 'aistudio';
const MODEL = process.env.P_MODEL ?? 'gemini-3.1-flash-lite';
const KEY = PROVIDER === 'opencode' ? process.env.OPENCODE_API_KEY : process.env.AISTUDIO_API_KEY;
await sw.evaluate(
  async ({ provider, model, k }) => {
    await chrome.storage.local.set({
      provider,
      apiKey: k,
      [`${provider}Key`]: k,
      ...(provider === 'aistudio' ? { AISTUDIO_API_KEY: k } : {}),
      model,
      hfKeyOk: true,
    });
  },
  { provider: PROVIDER, model: MODEL, k: KEY },
);

let page;
async function newTab() {
  if (page) await page.close().catch(() => {});
  page = await ctx.newPage();
  await page.goto('https://example.com/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#hf-hud');
  await page.waitForFunction(
    () => document.getElementById('hf-mode')?.textContent === 'SMART',
    undefined,
    {
      timeout: 20000,
    },
  );
}
await newTab();

async function read() {
  for (let i = 0; i < 3; i++) {
    try {
      return await page.evaluate(
        () =>
          `${document.getElementById('hf-status')?.textContent ?? ''}||${document.getElementById('hf-think')?.textContent ?? ''}`,
      );
    } catch {
      await page.waitForTimeout(150);
    }
  }
  return '';
}

async function send(cmd) {
  for (let i = 0; i < 12; i++) {
    try {
      await page.waitForSelector('#hf-type', { timeout: 3000 });
      await page.evaluate((text) => {
        const el = document.getElementById('hf-type');
        el.value = text;
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }, cmd);
      return true;
    } catch {
      await page.waitForTimeout(300);
    }
  }
  return false;
}

async function run(cmd, { shotMid, shotEnd } = {}) {
  const started = Date.now();
  if (!(await send(cmd))) return { ok: false, status: 'pill never ready', ms: 0, url: page.url() };
  let last = '';
  let stable = 0;
  let midShot = false;
  while (Date.now() - started < 60000) {
    await page.waitForTimeout(300);
    const now = await read();
    if (!now) continue;
    if (shotMid && !midShot && /Acting|Planning|Observing/.test(now)) {
      midShot = true;
      await page.screenshot({ path: shotMid });
    }
    if (now === last) stable++;
    else {
      last = now;
      stable = 0;
    }
    const s = now.split('||')[0];
    if (/^✓|^Failed|^Blocked|^Stopped|^Interrupted/.test(s) && stable >= 8) break;
  }
  const [status, think] = last.split('||');
  if (shotEnd) await page.screenshot({ path: shotEnd });
  return { ok: /^✓/.test(status), status, think, ms: Date.now() - started, url: page.url() };
}

const goals = [
  'open news.ycombinator.com, then what is the title of the top story on this page?',
  'open https://books.toscrape.com/, then which book on this page is the cheapest and what does it cost?',
  'open Wikipedia, then search for red panda, then open the first result',
  'open https://books.toscrape.com/, then open the cheapest book on the page and tell me whether it is in stock',
  'open https://docs.python.org/3/, then what Python version is documented on this page?',
  'open https://httpbin.org/forms/post, then fill customer name with Ada Lovelace, choose size large, then submit the form and tell me the JSON it returned',
  'open https://quotes.toscrape.com/, then what is the first quote on this page?',
  'open https://en.wikipedia.org/wiki/Red_panda, then what family does the red panda belong to?',
  'open https://httpbin.org/html, then what is the name of the character in the text?',
  'open YouTube, then open the first video',
];

// --- screenshots: pill mid-run and pill with a verified answer
if (process.argv.includes('--shots')) {
  console.log('capturing screenshots...');
  await run(goals[4], {
    shotMid: path.join(IMG, 'pill-midrun.png'),
    shotEnd: path.join(IMG, 'pill-verified.png'),
  });
  const popup = await ctx.newPage();
  await popup.setViewportSize({ width: 420, height: 760 });
  await popup.goto(`chrome-extension://${extId}/src/popup.html`);
  await popup.waitForTimeout(2500);
  await popup.screenshot({ path: path.join(IMG, 'popup.png'), fullPage: true });
  await popup.close();
  console.log('screenshots written to docs/img/\n');
}

// --- evaluation suite
const only = process.env.ONLY ? process.env.ONLY.split('|') : null;
const results = [];
for (const goal of goals.filter((g) => !only || only.some((o) => g.includes(o)))) {
  await newTab();
  const r = await run(goal);
  results.push({ goal, ...r });
  const verdict = r.ok ? 'PASS' : /Blocked/.test(r.status) ? 'BLOCK' : 'FAIL';
  console.log(`${verdict.padEnd(5)} ${(r.ms / 1000).toFixed(1)}s  ${goal}`);
  console.log(`      -> ${(r.status || '').slice(0, 150)}`);
}
const pass = results.filter((r) => r.ok).length;
const times = results.map((r) => r.ms).sort((a, b) => a - b);
console.log(
  `\n${pass}/${results.length} passed | median ${(times[Math.floor(times.length / 2)] / 1000).toFixed(1)}s`,
);
await ctx.close();

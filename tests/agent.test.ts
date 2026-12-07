import assert from 'node:assert/strict';
import { before, after, afterEach, test, type TestContext } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { runGoal, runChain, type Decider } from '../src/agent/loop.js';
import { observePage } from '../src/browser/observe.js';
import { executeAction } from '../src/browser/actions.js';
import { parseDecision, basicDecision } from '../src/agent/planner.js';
import { callLLM, getLLMInfo, hasLLM } from '../src/agent/llm.js';
import { splitGoal, directTarget, loginGoal, resolveUrl } from '../src/agent/tasks.js';
import { loginFlow } from '../src/browser/login.js';
import type { Candidate } from '../src/browser/observe.js';

let browser: Browser;
const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
before(async () => {
  try {
    browser = await chromium.launch({ headless: true });
  } catch {
    browser = await chromium.launch({ headless: true, channel: 'chrome' });
  }
});
after(async () => browser.close());
afterEach(() => {
  globalThis.fetch = originalFetch;
  process.env = { ...originalEnv };
});

async function fixture(t: TestContext, html?: string): Promise<Page> {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route('https://hf.test/**', (route) => {
    const url = new URL(route.request().url());
    const query = url.searchParams.get('q');
    return route.fulfill({
      contentType: 'text/html',
      body:
        html ??
        (query
          ? `<title>Search results</title><main><h1>Results for ${query}</h1><a href="/article">First result</a></main>`
          : '<title>Search fixture</title><main><form action="/results"><input name="q" type="search" aria-label="Search"><button>Search</button></form></main>'),
    });
  });
  await page.goto('https://hf.test/');
  return page;
}

test('the DOM observer keeps names, password redaction, link destinations and shadow controls', async (t) => {
  const page = await fixture(
    t,
    '<main><input aria-label="Search" value="cats"><input type="password" aria-label="Password" value="fake-secret"><a href="/article">Article</a><div id="component"></div></main>',
  );
  await page.evaluate(() => {
    document.getElementById('component')!.attachShadow({ mode: 'open' }).innerHTML =
      '<input aria-label="Shadow search">';
  });
  const snapshot = await observePage(page);
  assert.ok(!JSON.stringify(snapshot).includes('fake-secret'));
  assert.equal(snapshot.candidates.find((c) => c.name === 'Search')?.value, 'cats');
  assert.equal(
    snapshot.candidates.find((c) => c.name === 'Article')?.href,
    'https://hf.test/article',
  );
  assert.ok(snapshot.candidates.some((c) => c.name === 'Shadow search'));
});

test('one decision types, submits, loads results and verifies the entire search', async (t) => {
  const page = await fixture(t);
  let decisions = 0;
  const decide: Decider = async (_goal, snapshot) => {
    decisions++;
    const field = snapshot.candidates.find((c) => c.role === 'searchbox')!;
    return { action: { tool: 'fill', id: field.id, value: 'cats', submit: true } };
  };
  const result = await runGoal('search for cats', new AbortController().signal, { page, decide });
  assert.equal(result.success, true);
  assert.equal(decisions, 1);
  assert.equal(result.timings.modelCalls, 1);
  assert.equal(new URL(result.url).searchParams.get('q'), 'cats');
  assert.match(result.reason, /Results loaded/);
});

test('compound open-and-search goals finish on the same page with one model decision', async (t) => {
  const page = await fixture(t);
  let decisions = 0;
  const decide: Decider = async (_goal, snapshot) => {
    decisions++;
    return {
      action: {
        tool: 'fill',
        id: snapshot.candidates.find((c) => c.role === 'searchbox')!.id,
        value: 'cats',
        submit: true,
      },
    };
  };
  const result = await runChain(
    'open https://hf.test/, then search for cats',
    new AbortController().signal,
    { page, decide },
  );
  assert.equal(result.success, true);
  assert.equal(result.tasks?.length, 2);
  assert.equal(decisions, 1);
  assert.equal(result.timings.modelCalls, 1);
});

test('search redirects to a matching article are verified locally in one decision', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    document.querySelector('form')!.addEventListener('submit', (event) => {
      event.preventDefault();
      history.pushState({}, '', '/wiki/Artificial_intelligence');
      document.title = 'Artificial intelligence - Encyclopedia';
      document.querySelector('main')!.innerHTML =
        '<h1>Artificial intelligence</h1><p>Article content.</p>';
    });
  });
  let decisions = 0;
  const decide: Decider = async (_goal, snapshot) => {
    decisions++;
    return {
      action: {
        tool: 'fill',
        id: snapshot.candidates[0].id,
        value: 'artificial intelligence',
        submit: true,
      },
    };
  };
  const result = await runGoal('search for artificial intelligence', new AbortController().signal, {
    page,
    decide,
  });
  assert.equal(result.success, true);
  assert.equal(decisions, 1);
  assert.match(result.reason, /destination title confirmed/);
});

test('a fresh page observation supports model completion without a separate verifier request', async (t) => {
  const page = await fixture(
    t,
    '<main><button onclick="document.getElementById(\'receipt\').textContent=\'Saved successfully\'">Save</button><p role="status" id="receipt"></p></main>',
  );
  let decisions = 0;
  const decide: Decider = async (_goal, snapshot, history) => {
    if (++decisions === 1) return { action: { tool: 'click', id: snapshot.candidates[0].id } };
    assert.match(history.at(-1)!, /"tool":"click"/);
    assert.ok(snapshot.text.includes('Saved successfully'));
    return {
      done: true,
      outcome: 'success',
      reason: 'Saved the form',
      evidence: 'Saved successfully',
    };
  };
  const result = await runGoal('save the form', new AbortController().signal, { page, decide });
  assert.equal(result.success, true);
  assert.equal(decisions, 2);
});

test('native clicking a textbox preserves its value', async (t) => {
  const page = await fixture(t, '<input aria-label="Email" value="keep@example.com">');
  const snapshot = await observePage(page);
  await executeAction(
    page,
    { tool: 'click', id: snapshot.candidates[0].id },
    snapshot,
    new AbortController().signal,
  );
  assert.equal(await page.locator('input').inputValue(), 'keep@example.com');
});

test('a same-page batch fills multiple fields and submits with one planning decision', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(new URL('../src/hud/form.html', import.meta.url).href);
  let decisions = 0;
  const decide: Decider = async (_goal, snapshot, history) => {
    if (++decisions === 1) {
      const id = (name: string) => snapshot.candidates.find((c) => c.name === name)!.id;
      return parseDecision(
        JSON.stringify({
          actions: [
            { action: { tool: 'fill', id: id('Name'), value: 'Kushagra' } },
            { action: { tool: 'fill', id: id('Email'), value: 'kushagra@example.com' } },
            { action: { tool: 'fill', id: id('Topic'), value: 'ai' } },
            { action: { tool: 'click', id: id('Submit registration') } },
          ],
        }),
        snapshot.candidates,
      );
    }
    assert.equal(history.filter((h) => h.includes('"valueMatches":true')).length, 3);
    return {
      done: true,
      outcome: 'success',
      reason: 'Registration submitted',
      evidence: 'Registration complete',
    };
  };
  const result = await runGoal(
    'Fill the form with name Kushagra, email kushagra@example.com, topic Artificial Intelligence, and submit it',
    new AbortController().signal,
    { page, decide },
  );
  assert.equal(result.success, true);
  assert.equal(decisions, 2);
  assert.equal(result.receipts.length, 4);
  assert.match((await page.locator('#receipt').textContent()) ?? '', /Registered Kushagra/);
});

test('a batch stops at navigation and never uses previous-page ids afterward', async (t) => {
  const page = await fixture(t);
  let decisions = 0;
  const decide: Decider = async (_goal, snapshot) => {
    if (++decisions === 1)
      return {
        actions: [
          { tool: 'navigate', target: 'https://hf.test/new-page' },
          { tool: 'fill', id: snapshot.candidates[0].id, value: 'must not be typed' },
        ],
      };
    return { done: true, outcome: 'blocked', reason: 'End test after the navigation boundary' };
  };
  const result = await runGoal('navigate and fill later', new AbortController().signal, {
    page,
    decide,
  });
  assert.equal(result.receipts.length, 1);
  assert.equal(await page.locator('input').inputValue(), '');
});

test('replacement elements cannot inherit an observed target id', async (t) => {
  const page = await fixture(t, '<button>Save</button>');
  const snapshot = await observePage(page);
  await page.evaluate(() => {
    const button = document.querySelector('button')!;
    button.outerHTML = button.outerHTML;
  });
  await assert.rejects(
    executeAction(
      page,
      { tool: 'click', id: snapshot.candidates[0].id },
      snapshot,
      new AbortController().signal,
    ),
    /replaced/,
  );
});

test('validation blocks a search rather than claiming filled text means success', async (t) => {
  const page = await fixture(
    t,
    '<main><form><input type="email" aria-label="Search" required><button>Search</button></form></main>',
  );
  let decisions = 0;
  const decide: Decider = async (_goal, snapshot, _history, _signal, error) => {
    if (++decisions === 1)
      return {
        action: { tool: 'fill', id: snapshot.candidates[0].id, value: 'cats', submit: true },
      };
    assert.ok(snapshot.alerts.length > 0);
    assert.match(error ?? '', /Submit had no observed effect/);
    return { done: true, outcome: 'blocked', reason: 'This form requires an email address' };
  };
  const result = await runGoal('search for cats', new AbortController().signal, { page, decide });
  assert.equal(result.success, false);
  assert.equal(result.outcome, 'blocked');
  assert.equal(page.url(), 'https://hf.test/');
});

test('repeated no-effect actions stop before clicking again', async (t) => {
  const page = await fixture(
    t,
    '<main><button onclick="window.clicks=(window.clicks||0)+1">Save</button></main>',
  );
  const decide: Decider = async (_goal, snapshot) => ({
    action: { tool: 'click', id: snapshot.candidates[0].id },
  });
  const result = await runGoal('save the form', new AbortController().signal, { page, decide });
  assert.equal(result.success, false);
  assert.match(result.reason, /Repeated action/);
  assert.equal(await page.evaluate(() => (window as unknown as { clicks: number }).clicks), 1);
});

test('fabricated success evidence gets one correction opportunity and then fails', async (t) => {
  const page = await fixture(t);
  let decisions = 0;
  const decide: Decider = async () => {
    decisions++;
    return { done: true, outcome: 'success', reason: 'Done', evidence: 'Invented completion' };
  };
  const result = await runGoal('save the form', new AbortController().signal, { page, decide });
  assert.equal(result.success, false);
  assert.equal(decisions, 2);
});

test('interrupting a pending decision prevents later browser actions', async (t) => {
  const page = await fixture(t);
  const controller = new AbortController();
  const decide: Decider = async (_goal, _snapshot, _history, signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      controller.abort();
    });
  await assert.rejects(runGoal('search for cats', controller.signal, { page, decide }), {
    name: 'AbortError',
  });
  assert.equal(await page.locator('input').inputValue(), '');
});

test('task splitting protects quoted values and refuses silent truncation', () => {
  assert.deepEqual(splitGoal('fill Search with "cats, dogs and birds", then click Search'), [
    'fill Search with "cats, dogs and birds"',
    'click Search',
  ]);
  assert.equal(directTarget('open the first result'), null);
  assert.throws(
    () => splitGoal('open google, search cats, click cats, scroll down, click home, search dogs'),
    /five tasks/,
  );
});

test('site and login goal parsers resolve names, aliases, and domains', () => {
  assert.equal(loginGoal('login to LMS'), 'LMS');
  assert.equal(loginGoal('sign in to github'), 'github');
  assert.equal(resolveUrl('github'), 'https://github.com/');
  assert.equal(
    resolveUrl('the-internet.herokuapp.com/login'),
    'https://the-internet.herokuapp.com/login',
  );
  assert.equal(resolveUrl('localhost:3000/hud'), 'http://localhost:3000/hud');
  assert.equal(resolveUrl('LMS'), null); // unknown nickname without an alias
});

test('deterministic login flow fills credentials and verifies success', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route('https://hf.test/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/secure') {
      return route.fulfill({
        contentType: 'text/html',
        body: '<title>Secure Area</title><main>You logged into a secure area! <a href="/logout">Logout</a></main>',
      });
    }
    return route.fulfill({
      contentType: 'text/html',
      body: '<title>Login</title><main><form action="/secure"><input type="text" aria-label="Username"><input type="password" aria-label="Password"><button>Login</button></form></main>',
    });
  });
  await page.goto('https://hf.test/login');
  const result = await loginFlow(
    page,
    { url: 'https://hf.test/login', username: 'tomsmith', password: 'SuperSecretPassword!' },
    new AbortController().signal,
  );
  assert.equal(result.success, true, JSON.stringify(result));
  assert.match((await page.textContent('main')) ?? '', /logged into a secure area/);
});

test('the model client sends one short request and does not auto-retry quota errors', async () => {
  process.env.LLM_PROVIDER = 'aistudio';
  process.env.AISTUDIO_API_KEY = 'fixture-key';
  process.env.GEMINI_MODEL = 'gemini-3.1-flash-lite';
  let requests = 0;
  globalThis.fetch = async (url, init) => {
    requests++;
    assert.ok(!String(url).includes('fixture-key'));
    const body = JSON.parse(String(init?.body));
    assert.equal(body.generationConfig.maxOutputTokens, 512);
    assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL');
    return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 });
  };
  await assert.rejects(callLLM('system', 'user'), /HTTP 429/);
  assert.equal(requests, 1);
});

test('the model client retries a transient 5xx once, then succeeds', async () => {
  process.env.LLM_PROVIDER = 'generic';
  process.env.LLM_API_KEY = 'fixture-key';
  process.env.LLM_MODEL = 'fixture-model';
  process.env.LLM_BASE_URL = 'https://fixture.invalid/v1';
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    if (requests === 1)
      return new Response(JSON.stringify({ error: { message: 'upstream down' } }), {
        status: 503,
      });
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  };
  assert.equal(await callLLM('system', 'user'), '{"ok":true}');
  assert.equal(requests, 2);
});

test('invalid target ids are rejected before executing', () => {
  assert.throws(
    () => parseDecision('{"action":{"tool":"click","id":999}}', []),
    /current observation/,
  );
});

test('parseDecision extracts the first balanced JSON from prose and code fences', () => {
  const candidate = {
    id: 1,
    selector: '[data-hf-id="1"]',
    description: 'button "Search"',
    name: 'Search',
    role: 'button',
    method: 'click',
    order: 0,
  } as Candidate;
  const decision = parseDecision(
    'Sure, here you go:\n```json\n{"action":{"tool":"click","id":1}}\n``` end',
    [candidate],
  );
  assert.deepEqual(decision, { action: { tool: 'click', id: 1 } });
});

test('parseDecision ignores stray braces in leading prose', () => {
  const candidate = {
    id: 1,
    selector: '[data-hf-id="1"]',
    description: 'button "Search"',
    name: 'Search',
    role: 'button',
    method: 'click',
    order: 0,
  } as Candidate;
  const decision = parseDecision('Step {1} of {2}: {"action":{"tool":"click","id":1}}', [
    candidate,
  ]);
  assert.deepEqual(decision, { action: { tool: 'click', id: 1 } });
});

test('basicDecision handles explicit search without an LLM', () => {
  const candidates = [
    { id: 1, name: 'Search', role: 'searchbox', method: 'fill', order: 0 },
    { id: 2, name: 'Sign in', role: 'button', method: 'click', order: 1 },
  ] as Candidate[];
  assert.deepEqual(basicDecision('search for cats', candidates), {
    action: { tool: 'fill', id: 1, value: 'cats', submit: true },
  });
});

test('explicit Unbiased selects Pareto over Gemini and uses authenticated chat completions', async () => {
  process.env.LLM_PROVIDER = 'unbiased';
  process.env.UNBIASED_API_KEY = 'fixture-pareto-key';
  process.env.AISTUDIO_API_KEY = 'fixture-gemini-key';
  process.env.LLM_MODEL = 'misspelled-pareto';
  let requests = 0;
  globalThis.fetch = async (url, init) => {
    requests++;
    assert.equal(String(url), 'https://api.unbiased.ai/v1/chat/completions');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-pareto-key');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'pareto');
    assert.equal(body.response_format.type, 'json_object');
    assert.equal(body.messages[0].role, 'system');
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  };
  assert.equal(getLLMInfo(), 'unbiased:pareto');
  assert.equal(await callLLM('system', 'user'), '{"ok":true}');
  assert.equal(requests, 1);
});

test('an explicitly selected Unbiased provider never borrows a Gemini key', async () => {
  process.env.LLM_PROVIDER = 'unbiased';
  delete process.env.UNBIASED_API_KEY;
  process.env.AISTUDIO_API_KEY = 'fixture-gemini-key';
  assert.equal(hasLLM(), false);
  await assert.rejects(callLLM('system', 'user'), /UNBIASED_API_KEY/);
});

test('explicit OpenCode Go uses its OpenAI-compatible endpoint and omits JSON mode', async () => {
  process.env.LLM_PROVIDER = 'opencode';
  process.env.OPENCODE_API_KEY = 'fixture-oc-key';
  process.env.OPENCODE_MODEL = 'gpt-5.4-mini';
  let requests = 0;
  globalThis.fetch = async (url, init) => {
    requests++;
    assert.equal(String(url), 'https://opencode.ai/inference/go/openai/v1/chat/completions');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-oc-key');
    assert.equal(new Headers(init?.headers).get('x-opencode-session'), 'handsfree');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, 'gpt-5.4-mini');
    assert.equal(body.response_format, undefined);
    assert.equal(body.messages[0].role, 'system');
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  };
  assert.equal(getLLMInfo(), 'opencode:gpt-5.4-mini');
  assert.equal(await callLLM('system', 'user'), '{"ok":true}');
  assert.equal(requests, 1);
});

test('explicit OpenCode Go never borrows another provider key', async () => {
  process.env.LLM_PROVIDER = 'opencode';
  delete process.env.OPENCODE_API_KEY;
  process.env.OPENAI_API_KEY = 'fixture-openai-key';
  assert.equal(hasLLM(), false);
  await assert.rejects(callLLM('system', 'user'), /OPENCODE_API_KEY/);
});

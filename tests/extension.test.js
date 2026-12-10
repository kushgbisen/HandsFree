import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { actOn, navigateTab } from '../extension/src/tools.js';
import { runChain, runGoal } from '../extension/src/loop.js';
import { splitGoal } from '../extension/src/tasks.js';
import { validateStep } from '../extension/src/prompts.js';
import {
  callLLM,
  getConfig,
  modelWasMigrated,
  resolveModel,
  streamLLM,
  transcribeAudio,
  validateKey,
} from '../extension/src/llm.js';

let browser;
const originalChrome = globalThis.chrome;
const originalFetch = globalThis.fetch;
const contentPath = fileURLToPath(new URL('../extension/src/content.js', import.meta.url));

before(async () => {
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error;
    browser = await chromium.launch({ headless: true, channel: 'chrome' });
  }
});

after(async () => browser?.close());
afterEach(() => {
  globalThis.chrome = originalChrome;
  globalThis.fetch = originalFetch;
});

async function fixture(t, html) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route('https://handsfree.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: html }),
  );
  await page.goto('https://handsfree.test/');
  await page.evaluate(() => {
    window.chrome = {
      runtime: {
        id: 'fixture-extension',
        connect: () => ({ onDisconnect: { addListener() {} } }),
        sendMessage: async () => ({ hasKey: false }),
        onMessage: {
          addListener: (handler) => {
            window.hfTestHandler = handler;
          },
        },
      },
    };
  });
  await page.addScriptTag({ path: contentPath });
  return page;
}

function send(page, message) {
  return page.evaluate(
    (msg) => new Promise((resolve) => window.hfTestHandler(msg, {}, resolve)),
    message,
  );
}

async function control(page, name) {
  const { candidates } = await send(page, { type: 'observe' });
  const found = candidates.find((c) => c.name === name);
  assert.ok(found, `Missing fixture control: ${name}`);
  return found;
}

function model(responder) {
  const prompts = [];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    const prompt = body.contents[0].parts[0].text;
    prompts.push(prompt);
    const step = await responder(prompts.length, prompt);
    const data = { candidates: [{ content: { parts: [{ text: JSON.stringify(step) }] } }] };
    return new Response(`data: ${JSON.stringify(data)}\n\n`);
  };
  return prompts;
}

function agentMocks({ candidates = [], context = { headings: [], messages: [] } } = {}) {
  const hud = [];
  const actions = [];
  globalThis.chrome = {
    storage: { local: { get: async () => ({ provider: 'aistudio', apiKey: 'fixture-key' }) } },
    tabs: {
      get: async () => ({ url: 'https://handsfree.test/', title: 'Fixture', status: 'complete' }),
      sendMessage: async (_id, msg) => {
        if (msg.type === 'observe') return { candidates, context };
        if (msg.type === 'hud') hud.push(msg.update);
        if (msg.type === 'act' || msg.type === 'pressEnter') {
          actions.push(msg);
          return {
            ok: true,
            tool: msg.tool ?? msg.type,
            targetId: msg.candidate?.id,
            valueMatches: msg.tool === 'fill' ? true : undefined,
          };
        }
        return { ok: true };
      },
    },
  };
  return { hud, actions };
}

test('clicking a populated textbox does not erase its value', async (t) => {
  const page = await fixture(t, '<input aria-label="Search" value="keep this">');
  const candidate = await control(page, 'Search');
  const receipt = await send(page, { type: 'act', tool: 'click', candidate });
  assert.equal(receipt.tool, 'click');
  assert.equal(
    await page.getByRole('textbox', { name: 'Search', exact: true }).inputValue(),
    'keep this',
  );
});

test('fill updates framework-tracked application state through the native setter', async (t) => {
  const page = await fixture(t, '<input aria-label="Search"><p id="state"></p>');
  await page.evaluate(() => {
    const input = document.querySelector('input');
    const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    let tracked = input.value;
    Object.defineProperty(input, 'value', {
      get() {
        return native.get.call(this);
      },
      set(value) {
        tracked = value;
        native.set.call(this, value);
      },
    });
    input.addEventListener('input', () => {
      if (input.value !== tracked) {
        document.getElementById('state').textContent = input.value;
        tracked = input.value;
      }
    });
  });
  const candidate = await control(page, 'Search');
  const receipt = await send(page, { type: 'act', tool: 'fill', candidate, value: 'Interstellar' });
  assert.equal(receipt.valueMatches, true);
  assert.equal(await page.locator('#state').textContent(), 'Interstellar');
  const refreshed = await control(page, 'Search');
  assert.equal(refreshed.value, 'Interstellar');
});

test('fill rejects a value truncated or reverted by the application', async (t) => {
  const page = await fixture(t, '<input aria-label="Search">');
  await page.evaluate(() =>
    document.querySelector('input').addEventListener('input', (e) => {
      e.target.value = e.target.value.slice(0, 4);
    }),
  );
  const candidate = await control(page, 'Search');
  const receipt = await send(page, { type: 'act', tool: 'fill', candidate, value: 'Interstellar' });
  assert.equal(receipt.ok, false);
  assert.match(receipt.error, /did not stick/);
});

test('select accepts an option label and reads back the selected value', async (t) => {
  const page = await fixture(
    t,
    '<select aria-label="Quality"><option value="low">Low</option><option value="high">High</option></select>',
  );
  const candidate = await control(page, 'Quality');
  assert.deepEqual(candidate.options, [
    { label: 'Low', value: 'low' },
    { label: 'High', value: 'high' },
  ]);
  const receipt = await send(page, { type: 'act', tool: 'fill', candidate, value: 'High' });
  assert.equal(receipt.valueMatches, true);
  assert.equal(
    (await send(page, { type: 'readValue', id: candidate.id, selector: candidate.selector })).value,
    'high',
  );
  const failure = await send(page, { type: 'act', tool: 'fill', candidate, value: 'unknown' });
  assert.equal(failure.ok, false);
  assert.equal(await page.locator('select').inputValue(), 'high');
});

test('password values are redacted and field names remain stable', async (t) => {
  const page = await fixture(
    t,
    '<label for="password">Password</label><input id="password" type="password" value="fake-demo-secret">',
  );
  const observation = await send(page, { type: 'observe' });
  assert.ok(!JSON.stringify(observation).includes('fake-demo-secret'));
  const candidate = observation.candidates[0];
  assert.equal(candidate.name, 'Password');
  assert.equal(candidate.value, '[redacted]');
  assert.equal(
    (await send(page, { type: 'readValue', id: candidate.id, selector: candidate.selector })).value,
    '[redacted]',
  );
});

test('stale IDs cannot act on replacement elements or later observations', async (t) => {
  const page = await fixture(t, '<button>Save</button>');
  const candidate = await control(page, 'Save');
  await page.evaluate(({ selector }) => {
    const old = document.querySelector(selector);
    old.outerHTML = old.outerHTML;
    window.clicked = 0;
    document.querySelector('button').onclick = () => {
      window.clicked++;
    };
  }, candidate);
  assert.equal((await send(page, { type: 'act', tool: 'click', candidate })).ok, false);
  const fresh = await control(page, 'Save');
  assert.notEqual(fresh.id, candidate.id);
  assert.equal((await send(page, { type: 'act', tool: 'click', candidate })).ok, false);
  assert.equal(await page.evaluate(() => window.clicked), 0);
  assert.equal((await send(page, { type: 'act', tool: 'click', candidate: fresh })).ok, true);
});

test('shadow-root controls keep labels and exact handles and support filling', async (t) => {
  const page = await fixture(t, '<div id="component"></div>');
  await page.evaluate(() => {
    document.getElementById('component').attachShadow({ mode: 'open' }).innerHTML =
      '<label for="shadow-search">Shadow search</label><input id="shadow-search">';
  });
  const candidate = await control(page, 'Shadow search');
  assert.equal(
    (await send(page, { type: 'act', tool: 'fill', candidate, value: 'cats' })).valueMatches,
    true,
  );
});

test('Enter submits a native form exactly once', async (t) => {
  const page = await fixture(
    t,
    '<form><input aria-label="Search"><button type="submit">Search</button></form>',
  );
  await page.evaluate(() => {
    window.submissions = 0;
    document.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      window.submissions++;
    };
  });
  const candidate = await control(page, 'Search');
  const receipt = await send(page, {
    type: 'pressEnter',
    id: candidate.id,
    selector: candidate.selector,
  });
  assert.equal(receipt.submission, 'form');
  assert.equal(await page.evaluate(() => window.submissions), 1);
});

test('Enter preserves application handlers without submitting twice', async (t) => {
  const page = await fixture(t, '<form><input aria-label="Search"></form>');
  await page.evaluate(() => {
    const form = document.querySelector('form');
    window.submissions = 0;
    form.onsubmit = (e) => {
      e.preventDefault();
      window.submissions++;
    };
    document.querySelector('input').onkeydown = (e) => {
      if (e.key === 'Enter') setTimeout(() => form.requestSubmit(), 0);
    };
  });
  const candidate = await control(page, 'Search');
  assert.equal(
    (await send(page, { type: 'pressEnter', id: candidate.id, selector: candidate.selector })).ok,
    true,
  );
  assert.equal(await page.evaluate(() => window.submissions), 1);
});

test('Enter reports native validation failure and exposes its message', async (t) => {
  const page = await fixture(
    t,
    '<form><input type="email" required aria-label="Email"><button>Submit</button></form>',
  );
  const candidate = await control(page, 'Email');
  const receipt = await send(page, {
    type: 'pressEnter',
    id: candidate.id,
    selector: candidate.selector,
  });
  assert.equal(receipt.ok, false);
  assert.match(receipt.error, /validation/);
  assert.ok(
    (await send(page, { type: 'observe' })).context.messages.some((m) => m.startsWith('Email:')),
  );
});

test('Enter on an unhandled standalone input reports no effect', async (t) => {
  const page = await fixture(t, '<input aria-label="Search">');
  const candidate = await control(page, 'Search');
  const receipt = await send(page, {
    type: 'pressEnter',
    id: candidate.id,
    selector: candidate.selector,
  });
  assert.equal(receipt.ok, false);
  assert.match(receipt.error, /no observable effect/);
});

test('scroll receipts distinguish movement from the end of the page', async (t) => {
  const page = await fixture(t, '<main style="height:4000px">Long page</main>');
  assert.equal((await send(page, { type: 'scroll' })).changed, true);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  assert.equal((await send(page, { type: 'scroll' })).changed, false);
});

test('missing or mismatched action acknowledgements fail', async () => {
  const candidate = { id: 7, selector: 'button', description: 'Save' };
  for (const response of [undefined, { ok: true }, { ok: true, tool: 'fill' }]) {
    globalThis.chrome = { tabs: { sendMessage: async () => response } };
    await assert.rejects(actOn(1, candidate, 'click'), /acknowledge/);
  }
});

test('already-aborted navigation never changes the tab', async () => {
  let updates = 0;
  globalThis.chrome = {
    tabs: {
      update: async () => {
        updates++;
      },
    },
  };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(navigateTab(1, 'https://example.com', controller.signal), {
    name: 'AbortError',
  });
  assert.equal(updates, 0);
});

test('navigation timeouts do not turn a still-loading URL into success', async () => {
  globalThis.chrome = {
    tabs: {
      update: async () => {},
      get: async () => ({ url: 'https://example.com', status: 'loading' }),
    },
  };
  await assert.rejects(
    navigateTab(1, 'https://example.com', new AbortController().signal, -1),
    /too long/,
  );
});

test('completion requires an explicit outcome and success evidence', () => {
  assert.equal(validateStep({ done: true, reason: 'Login required' }, 0).ok, false);
  assert.equal(validateStep({ done: true, outcome: 'success', reason: 'Done' }, 0).ok, false);
  assert.equal(
    validateStep({ done: true, outcome: 'blocked', reason: 'Login required' }, 0).ok,
    true,
  );
});

test('login-blocked chains stop at the first task without a success badge', async () => {
  const { hud, actions } = agentMocks({
    context: { headings: ['Sign in'], messages: ['Login required'] },
  });
  const prompts = model(() => ({ done: true, outcome: 'blocked', reason: 'Login required' }));
  await runChain('comment hello, click like', 1, new AbortController().signal);
  assert.equal(prompts.length, 1);
  assert.equal(actions.length, 0);
  assert.equal(hud.at(-1).status, 'Blocked');
  assert.match(hud.at(-1).verification, /task 1\/2/);
  assert.ok(!hud.some((u) => u.status === 'Verified'));
});

test('fabricated completion evidence is rejected', async () => {
  const { hud } = agentMocks();
  const prompts = model(() => ({
    done: true,
    outcome: 'success',
    reason: 'Saved',
    evidence: 'Saved successfully',
  }));
  const result = await runGoal('save the form', 1, new AbortController().signal);
  // a bad quote is a grounding problem, not a malformed action
  assert.equal(result.outcome, 'failed');
  assert.match(result.note, /could not quote that answer from the page/);
  // rejected quotes have their own budget and never look like "invalid actions"
  assert.equal(prompts.length, 4);
  assert.ok(!hud.some((u) => u.status === 'Verified'));
});

test('a weak model receives a correction and can finish using observed evidence', async () => {
  agentMocks({ context: { headings: ['Saved successfully'], messages: [] } });
  const prompts = model((n, prompt) => {
    if (n === 1) return { done: true, reason: 'Saved' };
    assert.match(prompt, /done needs outcome/);
    return {
      done: true,
      outcome: 'success',
      reason: 'Already saved',
      evidence: 'Saved successfully',
    };
  });
  const result = await runGoal('save the form', 1, new AbortController().signal);
  assert.equal(result.outcome, 'success');
  assert.equal(prompts.length, 2);
});

test('fill with submit searches in ONE decision without re-indexing', async (t) => {
  const page = await fixture(
    t,
    '<form><input name="q" aria-label="Search"><button>Search</button></form>',
  );
  await page.evaluate(() => {
    document.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      const q = document.querySelector('input[name="q"]').value;
      history.pushState({}, '', `/results?q=${encodeURIComponent(q)}`);
      document.title = `${q} — Search results`;
    };
  });
  const hud = [];
  globalThis.chrome = {
    storage: { local: { get: async () => ({ provider: 'aistudio', apiKey: 'fixture-key' }) } },
    tabs: {
      get: async () => ({ url: page.url(), title: await page.title(), status: 'complete' }),
      sendMessage: async (_id, msg) => {
        if (msg.type === 'hud') hud.push(msg.update);
        return send(page, msg);
      },
    },
  };
  const prompts = model((n) => {
    assert.equal(n, 1, 'a search must not need a second decision');
    return { action: { tool: 'fill', index: 0, value: 'cats', submit: true } };
  });
  const result = await runGoal('search for cats', 1, new AbortController().signal);
  assert.equal(result.outcome, 'success');
  assert.equal(prompts.length, 1);
  assert.match(result.note, /results for "cats"/);
  assert.equal(new URL(page.url()).searchParams.get('q'), 'cats');
});

test('compound phrasing splits into real tasks, including comma+then', () => {
  assert.deepEqual(splitGoal('open YouTube, then open the first video'), [
    'open YouTube',
    'open the first video',
  ]);
  assert.deepEqual(splitGoal('open YouTube then open the first video'), [
    'open YouTube',
    'open the first video',
  ]);
  assert.deepEqual(splitGoal('open YouTube, then open the first song, then comment nice video'), [
    'open YouTube',
    'open the first song',
    'comment nice video',
  ]);
  assert.deepEqual(splitGoal('open the first song and comment nice video'), [
    'open the first song',
    'comment nice video',
  ]);
  // a comma INSIDE a value must not split when the remainder is not action-led
  assert.deepEqual(splitGoal('fill name with Alice, Bob'), ['fill name with Alice, Bob']);
});

test('a repeated action only counts as no-progress when the page itself is unchanged', async (t) => {
  // 1. same action, identical observation → stops as no progress
  agentMocks({
    candidates: [
      {
        id: 1,
        description: 'button "Comment"',
        name: 'Comment',
        role: 'button',
        method: 'click',
        order: 0,
      },
    ],
    context: { headings: [], messages: [] },
  });
  let prompts = model(() => ({ action: { tool: 'click', index: 0 } }));
  let result = await runGoal('comment nice video', 1, new AbortController().signal);
  assert.equal(result.outcome, 'failed');
  assert.match(result.note, /no progress/);
  assert.equal(prompts.length, 3, 'guard fires on the 3rd identical action');

  // 2. same action, but the page changed (an editor opened) → must keep going
  let opened = false;
  const page = await fixture(t, '<button id="c">Comment</button><div id="slot"></div>');
  await page.evaluate(() => {
    document.querySelector('#c').onclick = () => {
      document.querySelector('#slot').innerHTML =
        '<textarea aria-label="Add a comment"></textarea>';
    };
  });
  globalThis.chrome = {
    storage: { local: { get: async () => ({ provider: 'aistudio', apiKey: 'k' }) } },
    tabs: {
      get: async () => ({ url: 'https://video.test/watch', title: 'Song', status: 'complete' }),
      sendMessage: async (_id, msg) => {
        if (msg.type === 'hud') return { ok: true };
        const res = await send(page, msg);
        if (msg.type === 'act') opened = true;
        if (msg.type === 'observe' && opened)
          res.candidates.push({
            id: 99,
            description: 'textbox "Add a comment"',
            name: 'Add a comment',
            role: 'textbox',
            method: 'fill',
            order: 1,
          });
        return res;
      },
    },
  };
  prompts = model((n) => {
    if (n <= 2) return { action: { tool: 'click', index: 0 } }; // same action twice
    return { done: true, outcome: 'blocked', reason: 'needs login' };
  });
  const second = await runGoal('comment nice video', 1, new AbortController().signal);
  assert.equal(
    second.outcome,
    'blocked',
    'the repeated click was allowed because the page changed',
  );
  assert.equal(prompts.length, 3);
});

test('the prompt carries page text and lists controls in page order', async () => {
  const candidates = [
    { id: 7, description: 'link "Inbox"', name: 'Inbox', role: 'link', method: 'click', order: 0 },
    {
      id: 9,
      description: 'link "First email, Quarterly report"',
      name: 'First email, Quarterly report',
      role: 'link',
      method: 'click',
      order: 1,
    },
    {
      id: 11,
      description: 'link "Third email, Newsletter"',
      name: 'Third email, Newsletter',
      role: 'link',
      method: 'click',
      order: 2,
    },
  ];
  agentMocks({
    candidates,
    context: { headings: ['Inbox'], messages: [], text: 'Quarterly report body text' },
  });
  const prompts = model((n, prompt) => {
    if (n === 1) return { action: { tool: 'click', index: 1 } };
    return {
      done: true,
      outcome: 'success',
      reason: 'Opened it',
      evidence: 'Quarterly report body text',
    };
  });
  await runGoal('reply to the first email', 1, new AbortController().signal);
  assert.match(prompts[0], /Page text \(main region\): Quarterly report body text/);
  const controls = JSON.parse(prompts[0].split('Controls (page order):\n')[1]);
  // page order, and the first rows survive even when a later row matches the words better
  assert.deepEqual(
    controls.map((c) => c.order),
    [0, 1, 2],
  );
  assert.equal(controls[1].name, 'First email, Quarterly report');
});

test('repeating the same action on an unchanged page stops as no progress', async () => {
  const candidates = [
    {
      id: 3,
      description: 'button "Reply"',
      name: 'Reply',
      role: 'button',
      method: 'click',
      order: 0,
    },
  ];
  const { hud } = agentMocks({ candidates, context: { headings: [], messages: [] } });
  const prompts = model(() => ({ action: { tool: 'click', index: 0 } }));
  const result = await runGoal('reply to the email', 1, new AbortController().signal);
  assert.equal(result.outcome, 'failed');
  assert.match(result.note, /no progress/);
  assert.ok(
    prompts.length < 12,
    `guard fired after ${prompts.length} decisions, not the whole budget`,
  );
  assert.match(hud.at(-1).verification, /did not change/);
});

test('a saved too-slow model is migrated to the fast default, a deliberate choice is kept', () => {
  const stored = { provider: 'opencode', opencodeKey: 'k', model: 'deepseek-v4-pro' };
  assert.equal(resolveModel(stored, 'opencode'), 'glm-5.3-flash');
  assert.equal(modelWasMigrated(stored, 'opencode'), true);
  // a model the user chose on purpose must survive
  const chosen = { ...stored, model: 'claude-haiku-5-5' };
  assert.equal(resolveModel(chosen, 'opencode'), 'claude-haiku-5-5');
  assert.equal(modelWasMigrated(chosen, 'opencode'), false);
  // no saved model → provider default
  assert.equal(resolveModel({ provider: 'aistudio' }, 'aistudio'), 'gemini-3.1-flash-lite');
});

test('a two-decision model completes a real search form using the harness', async (t) => {
  const page = await fixture(
    t,
    '<form><input name="q" aria-label="Search"><button>Search</button></form>',
  );
  await page.evaluate(() => {
    document.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      const query = document.querySelector('input[name="q"]').value;
      history.pushState({}, '', `/results?q=${encodeURIComponent(query)}`);
      document.title = `${query} — Search results`;
    };
  });
  const hud = [];
  globalThis.chrome = {
    storage: { local: { get: async () => ({ provider: 'aistudio', apiKey: 'fixture-key' }) } },
    tabs: {
      get: async () => ({ url: page.url(), title: await page.title(), status: 'complete' }),
      sendMessage: async (_id, msg) => {
        if (msg.type === 'hud') hud.push(msg.update);
        return send(page, msg);
      },
    },
  };
  const prompts = model((n, prompt) => {
    if (n === 1) return { action: { tool: 'fill', index: 0, value: 'cats' } };
    assert.match(prompt, /"valueMatches":true/);
    const controls = JSON.parse(prompt.split('Controls (page order):\n')[1]);
    assert.equal(controls[0].name, 'Search');
    assert.equal(controls[0].value, 'cats');
    return { action: { tool: 'pressEnter', index: 0 } };
  });
  const result = await runGoal('search for cats', 1, new AbortController().signal);
  assert.equal(result.outcome, 'success');
  assert.equal(prompts.length, 2);
  assert.equal(new URL(page.url()).searchParams.get('q'), 'cats');
  assert.match(hud.at(-1).status, /Verified$/);
});

test('the extension routes Gemini and OpenCode to their own endpoints', async () => {
  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({
          provider: 'opencode',
          apiKey: 'fixture-opencode-key',
          opencodeKey: 'fixture-opencode-key',
          model: 'glm-5.3-flash',
        }),
      },
    },
  };
  let config = await getConfig();
  assert.equal(config.provider, 'opencode');
  assert.equal(config.baseUrl, 'https://opencode.ai/inference/go/openai/v1');
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
    assert.equal(init.headers.Authorization, 'Bearer fixture-opencode-key');
    assert.equal(init.headers['x-opencode-session'], 'handsfree');
    assert.equal(JSON.parse(init.body).model, 'glm-5.3-flash');
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  };
  assert.equal(await callLLM('system', 'user'), '{"ok":true}');

  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({
          provider: 'aistudio',
          apiKey: 'fixture-gemini-key',
          aistudioKey: 'fixture-gemini-key',
          model: 'gemini-3.1-flash-lite',
        }),
      },
    },
  };
  config = await getConfig();
  assert.equal(config.provider, 'aistudio');
  globalThis.fetch = async (url, init) => {
    assert.ok(
      url.startsWith(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=fixture-gemini-key',
      ),
    );
    assert.equal(JSON.parse(init.body).generationConfig.temperature, 0.1);
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] });
  };
  assert.equal(await callLLM('system', 'user'), '{"ok":true}');
});

test('OpenCode streaming decodes OpenAI deltas and key validation never probes /models', async () => {
  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({
          provider: 'opencode',
          apiKey: 'fixture-opencode-key',
          model: 'glm-5.3-flash',
        }),
      },
    },
  };
  const updates = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'glm-5.3-flash');
    if (body.stream) {
      assert.equal(init.headers['x-opencode-session'], 'handsfree');
      const chunks = ['{"ok":', 'true}'].map(
        (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
      );
      return new Response(chunks.join('') + 'data: [DONE]\n\n');
    }
    // validation probe: a tiny completion, never GET /models
    assert.equal(init.headers['x-opencode-session'], 'handsfree-test');
    assert.equal(body.max_tokens, 8);
    return Response.json({ choices: [{ message: { content: 'OK' } }] });
  };
  assert.equal(await streamLLM('system', 'user', (text) => updates.push(text)), '{"ok":true}');
  assert.deepEqual(updates, ['{"ok":', '{"ok":true}']);
  await validateKey();
});

test('OpenCode voice uses only the separately saved Gemini credential', async () => {
  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({
          provider: 'opencode',
          apiKey: 'fixture-opencode-key',
          opencodeKey: 'fixture-opencode-key',
          aistudioKey: 'fixture-voice-key',
          aistudioModel: 'gemini-2.5-flash',
        }),
      },
    },
  };
  globalThis.fetch = async (url, init) => {
    assert.ok(
      url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:'),
    );
    assert.ok(!url.includes('fixture-opencode-key'));
    assert.ok(!JSON.stringify(init).includes('fixture-opencode-key'));
    return Response.json({ candidates: [{ content: { parts: [{ text: 'open wikipedia' }] } }] });
  };
  assert.equal(await transcribeAudio('AA==', 'audio/webm'), 'open wikipedia');
  globalThis.chrome.storage.local.get = async () => ({
    provider: 'opencode',
    apiKey: 'fixture-opencode-key',
  });
  globalThis.fetch = async () => assert.fail('OpenCode must not be called for unsupported audio');
  await assert.rejects(transcribeAudio('AA==', 'audio/webm'), /separate Gemini key/);
});

test('the popup tests and saves OpenCode without overwriting the existing Gemini voice key', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() => {
    const data = {
      provider: 'aistudio',
      apiKey: 'fixture-voice-key',
      aistudioKey: 'fixture-voice-key',
      AISTUDIO_API_KEY: 'fixture-voice-key',
    };
    window.chrome = {
      storage: {
        local: {
          get: async () => ({ ...data }),
          set: async (values) => {
            Object.assign(data, values);
            window.hfSavedConfig = { ...data };
          },
        },
      },
    };
    window.close = () => {};
  });
  await page.route('https://handsfree.test/src/**', (route) =>
    route.fulfill({
      path: fileURLToPath(
        new URL(`../extension${new URL(route.request().url()).pathname}`, import.meta.url),
      ),
    }),
  );
  await page.route('https://opencode.ai/**', (route) => {
    const req = route.request();
    // model discovery: the popup asks for the list instead of a typed name
    if (req.url().endsWith('/models'))
      return route.fulfill({
        json: {
          data: [
            { id: 'glm-5.3-flash' },
            { id: 'glm-5.3-flash' },
            { id: 'text-embedding-3-small' },
          ],
        },
      });
    assert.equal(req.url(), 'https://opencode.ai/inference/go/openai/v1/chat/completions');
    assert.equal(req.postDataJSON().model, 'glm-5.3-flash');
    assert.equal(req.headers()['x-opencode-session'], 'handsfree-test');
    return route.fulfill({ json: { choices: [{ message: { content: 'OK' } }] } });
  });
  await page.route('https://generativelanguage.googleapis.com/**', (route) =>
    route.fulfill({
      json: {
        models: [
          { name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: ['generateContent'] },
        ],
      },
    }),
  );
  await page.goto('https://handsfree.test/src/popup.html');
  await page.waitForFunction(() => document.getElementById('model').value.length > 0);
  await page.locator('#provider').selectOption('opencode');
  assert.equal(await page.locator('#model').inputValue(), 'glm-5.3-flash');
  // the Gemini voice key must never leak into the OpenCode key field
  assert.equal(await page.locator('#key').inputValue(), '');
  await page.locator('#key').fill('fixture-opencode-key');
  await page.locator('#test').click();
  await page.waitForFunction(() =>
    document.getElementById('status').textContent.includes('Key works'),
  );
  await page.locator('#save').click();
  const saved = await page.evaluate(() => window.hfSavedConfig);
  assert.equal(saved.provider, 'opencode');
  assert.equal(saved.model, 'glm-5.3-flash');
  assert.equal(saved.opencodeKey, 'fixture-opencode-key');
  assert.equal(saved.aistudioKey, 'fixture-voice-key');
  assert.equal(saved.AISTUDIO_API_KEY, 'fixture-voice-key');
});

/** Popup page backed by an in-memory chrome.storage.local mock. */
async function openPopup(t, data) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript((seed) => {
    const store = { ...seed };
    window.chrome = {
      storage: {
        local: {
          get: async () => ({ ...store }),
          set: async (values) => {
            Object.assign(store, values);
            window.hfSavedConfig = { ...store };
          },
        },
      },
    };
    window.close = () => {};
  }, data);
  await page.route('https://handsfree.test/src/**', (route) =>
    route.fulfill({
      path: fileURLToPath(
        new URL(`../extension${new URL(route.request().url()).pathname}`, import.meta.url),
      ),
    }),
  );
  // the popup discovers models — keep the tests off the real network
  await page.route('https://opencode.ai/**', (route) =>
    route.fulfill({ json: { data: [{ id: 'glm-5.3-flash' }, { id: 'glm-5.3-flash' }] } }),
  );
  await page.route('https://generativelanguage.googleapis.com/**', (route) =>
    route.fulfill({
      json: {
        models: [
          { name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: ['generateContent'] },
        ],
      },
    }),
  );
  await page.goto('https://handsfree.test/src/popup.html');
  await page.waitForFunction(() => document.getElementById('model').value.length > 0);
  return page;
}

test('Gemini and OpenCode each keep their own saved key', async (t) => {
  const page = await openPopup(t, {
    provider: 'opencode',
    apiKey: 'oc-active-key-000111',
    opencodeKey: 'oc-active-key-000111',
    aistudioKey: 'AIza-fixture-voice-key',
    AISTUDIO_API_KEY: 'AIza-fixture-voice-key',
  });
  // the active provider's own key is what loads into the field
  assert.equal(await page.locator('#key').inputValue(), 'oc-active-key-000111');
  assert.equal(await page.locator('#modeText').textContent(), 'Smart');
  assert.equal(await page.locator('#voiceCard').isVisible(), true);
  // switching to Gemini loads the Gemini key, never the OpenCode one
  await page.locator('#provider').selectOption('aistudio');
  assert.equal(await page.locator('#key').inputValue(), 'AIza-fixture-voice-key');
  assert.equal(await page.locator('#voiceCard').isHidden(), true);
  assert.equal(await page.locator('#voiceNote').isVisible(), true);
  // back to OpenCode → its key again, voice card returns
  await page.locator('#provider').selectOption('opencode');
  assert.equal(await page.locator('#key').inputValue(), 'oc-active-key-000111');
  assert.equal(await page.locator('#voiceCard').isVisible(), true);
  // saving a new OpenCode key must not touch the Gemini voice key
  await page.locator('#key').fill('oc-new-key-999888777');
  await page.locator('#save').click();
  const saved = await page.evaluate(() => window.hfSavedConfig);
  assert.equal(saved.provider, 'opencode');
  assert.equal(saved.model, 'glm-5.3-flash');
  assert.equal(saved.opencodeKey, 'oc-new-key-999888777');
  assert.equal(saved.aistudioKey, 'AIza-fixture-voice-key');
  assert.equal(saved.AISTUDIO_API_KEY, 'AIza-fixture-voice-key');
  assert.equal(await page.locator('#modeText').textContent(), 'Smart');
});

test('a removed provider falls back to Gemini and asks to re-save', async (t) => {
  const page = await openPopup(t, {
    provider: 'deepseek',
    apiKey: 'sk-old-key-123',
    deepseekKey: 'sk-old-key-123',
  });
  assert.equal(await page.locator('#provider').inputValue(), 'aistudio');
  // the stale key never shows up under Gemini
  assert.equal(await page.locator('#key').inputValue(), '');
  assert.equal(await page.locator('#modeText').textContent(), 'Basic');
  assert.match(await page.locator('#status').textContent(), /Unsupported provider/);
  // saving under Gemini leaves the old key alone in storage
  await page.locator('#key').fill('AIza-new-key-456');
  await page.locator('#save').click();
  const saved = await page.evaluate(() => window.hfSavedConfig);
  assert.equal(saved.provider, 'aistudio');
  assert.equal(saved.deepseekKey, 'sk-old-key-123');
});

test('configSaved flips open pills from basic to smart without a reload', async (t) => {
  const page = await fixture(t, '<h1>Fixture</h1>');
  await page.waitForFunction(() =>
    document.getElementById('hf-status').textContent.startsWith('No key yet'),
  );
  assert.equal(await page.locator('#hf-mode').textContent(), 'BASIC');
  // the popup saved a key → the background re-answers hello affirmatively
  await page.evaluate(() => {
    window.chrome.runtime.sendMessage = async (msg) =>
      msg.type === 'hello' ? { hasKey: true, keyOk: true } : { ok: true };
  });
  await send(page, { type: 'configSaved' });
  await page.waitForFunction(() => document.getElementById('hf-mode').textContent === 'SMART');
  assert.equal(await page.locator('#hf-status').textContent(), 'Tap mic or type below');
});

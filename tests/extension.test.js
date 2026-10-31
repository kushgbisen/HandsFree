import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { actOn, navigateTab } from '../extension/src/tools.js';
import { runChain, runGoal } from '../extension/src/loop.js';
import { validateStep } from '../extension/src/prompts.js';
import {
  callLLM,
  getConfig,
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
        if (msg.type === 'act' || msg.type === 'pressEnter') actions.push(msg);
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
  await assert.rejects(
    runGoal('save the form', 1, new AbortController().signal),
    /evidence was not found/,
  );
  assert.equal(prompts.length, 3);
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
    const controls = JSON.parse(prompt.split('Controls (best first):\n')[1]);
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

test('extension routes every OpenAI-compatible provider to its selected endpoint', async () => {
  for (const [provider, baseUrl, modelName] of [
    ['openrouter', 'https://openrouter.ai/api/v1', 'google/gemini-2.0-flash-exp:free'],
    ['deepseek', 'https://api.deepseek.com', 'deepseek-chat'],
    ['openai', 'https://api.openai.com/v1', 'gpt-4o-mini'],
    ['unbiased', 'https://api.unbiased.ai/v1', 'pareto'],
    ['generic', 'https://compat.handsfree.test/v1', 'gpt-4o-mini'],
  ]) {
    globalThis.chrome = {
      storage: {
        local: {
          get: async () => ({
            provider,
            apiKey: 'stale-generic-key',
            [`${provider}Key`]: 'fixture-provider-key',
            aistudioKey: 'fixture-voice-key',
            ...(provider === 'generic' ? { baseUrl } : {}),
          }),
        },
      },
    };
    const config = await getConfig();
    assert.equal(config.provider, provider);
    globalThis.fetch = async (url, init) => {
      assert.equal(url, `${baseUrl}/chat/completions`);
      assert.equal(init.headers.Authorization, 'Bearer fixture-provider-key');
      assert.equal(JSON.parse(init.body).model, modelName);
      return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    };
    assert.equal(await callLLM('system', 'user'), '{"ok":true}');
  }
});

test('Pareto streaming decodes OpenAI deltas and key validation never probes /models', async () => {
  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({
          provider: 'unbiased',
          apiKey: 'fixture-pareto-key',
          model: 'wrong-model',
        }),
      },
    },
  };
  const updates = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.unbiased.ai/v1/chat/completions');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'pareto');
    if (body.stream) {
      const chunks = ['{"ok":', 'true}'].map(
        (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
      );
      return new Response(chunks.join('') + 'data: [DONE]\n\n');
    }
    assert.equal(body.max_tokens, 32);
    return Response.json({ choices: [{ message: { content: 'OK' } }] });
  };
  assert.equal(await streamLLM('system', 'user', (text) => updates.push(text)), '{"ok":true}');
  assert.deepEqual(updates, ['{"ok":', '{"ok":true}']);
  await validateKey();
});

test('Pareto voice uses only the separately saved Gemini credential', async () => {
  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({
          provider: 'unbiased',
          apiKey: 'fixture-pareto-key',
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
    assert.ok(!url.includes('fixture-pareto-key'));
    assert.ok(!JSON.stringify(init).includes('fixture-pareto-key'));
    return Response.json({ candidates: [{ content: { parts: [{ text: 'open wikipedia' }] } }] });
  };
  assert.equal(await transcribeAudio('AA==', 'audio/webm'), 'open wikipedia');
  globalThis.chrome.storage.local.get = async () => ({
    provider: 'unbiased',
    apiKey: 'fixture-pareto-key',
  });
  globalThis.fetch = async () => assert.fail('Pareto must not be called for unsupported audio');
  await assert.rejects(transcribeAudio('AA==', 'audio/webm'), /separate Gemini key/);
});

test('the popup tests and saves Pareto without overwriting the existing Gemini voice key', async (t) => {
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
  await page.route('https://api.unbiased.ai/**', (route) => {
    assert.equal(route.request().url(), 'https://api.unbiased.ai/v1/chat/completions');
    assert.equal(route.request().postDataJSON().model, 'pareto');
    return route.fulfill({ json: { choices: [{ message: { content: 'OK' } }] } });
  });
  await page.goto('https://handsfree.test/src/popup.html');
  await page.waitForFunction(() => document.getElementById('model').value.length > 0);
  await page.locator('#provider').selectOption('unbiased');
  assert.equal(await page.locator('#model').inputValue(), 'pareto');
  assert.equal(await page.locator('#model').getAttribute('readonly'), '');
  await page.locator('#key').fill('fixture-pareto-key');
  await page.locator('#test').click();
  await page.waitForFunction(() =>
    document.getElementById('status').textContent.includes('Key works'),
  );
  await page.locator('#save').click();
  const saved = await page.evaluate(() => window.hfSavedConfig);
  assert.equal(saved.provider, 'unbiased');
  assert.equal(saved.model, 'pareto');
  assert.equal(saved.unbiasedKey, 'fixture-pareto-key');
  assert.equal(saved.aistudioKey, 'fixture-voice-key');
  assert.equal(saved.AISTUDIO_API_KEY, 'fixture-voice-key');
});

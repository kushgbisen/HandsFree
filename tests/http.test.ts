import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { listenAvailable } from '../src/startup.js';

test(
  'the real HTTP server finishes compound tasks, publishes timing, and interrupts pending AI',
  { timeout: 45000 },
  async (t) => {
    const modelGoals: string[] = [];
    const submittedQueries: string[] = [];
    let slowNavigation = false;
    const fixture = createServer(async (req, res) => {
      const url = new URL(req.url!, 'http://fixture');
      if (url.pathname === '/slow-page') {
        slowNavigation = true;
        const timer = setTimeout(() => res.end('<main>Slow page</main>'), 10000);
        res.on('close', () => clearTimeout(timer));
        return;
      }
      if (url.pathname === '/v1/chat/completions') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const data = JSON.parse(JSON.parse(raw).messages[1].content);
        modelGoals.push(data.goal);
        const field = data.controls.find((c: { name: string }) => c.name === 'Search');
        assert.ok(field);
        assert.ok(!data.controls.some((c: { name: string }) => c.name === 'HandsFree command'));
        const value = data.goal.replace(/^search for /, '');
        const send = () => {
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      action: { tool: 'fill', id: field.id, value, submit: true },
                    }),
                  },
                },
              ],
            }),
          );
        };
        if (value === 'slow') {
          const timer = setTimeout(send, 10000);
          res.on('close', () => clearTimeout(timer));
        } else send();
        return;
      }
      const query = url.searchParams.get('q');
      if (url.pathname === '/results' && query) submittedQueries.push(query);
      res.setHeader('Content-Type', 'text/html');
      res.end(
        `<title>${query ? 'Search results' : 'Search fixture'}</title><main><h1>${query ? 'Results for ' + query : 'Search'}</h1><form action="/results"><input name="q" type="search" aria-label="Search"><button>Search</button></form></main>`,
      );
    });
    const fixturePort = await listenAvailable(fixture, 0);
    let clientBrowser: Browser | undefined;
    t.after(async () => {
      await clientBrowser?.close();
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        await exited;
      }
      fixture.closeAllConnections();
      await new Promise<void>((resolve) => fixture.close(() => resolve()));
    });
    const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      env: {
        ...process.env,
        HANDSFREE_PORT: '0',
        HEADLESS: 'true',
        TEST_URL: `http://localhost:${fixturePort}/search`,
        LLM_PROVIDER: 'generic',
        LLM_API_KEY: 'fixture-key',
        LLM_MODEL: 'fixture-model',
        LLM_BASE_URL: `http://localhost:${fixturePort}/v1`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout!.on('data', (data) => {
      logs += data;
    });
    child.stderr!.on('data', (data) => {
      logs += data;
    });
    const deadline = Date.now() + 20000;
    let address: string | undefined;
    while (!address) {
      address = logs.match(/listening on (http:\/\/localhost:\d+)/)?.[1];
      if (Date.now() > deadline || child.exitCode !== null)
        throw new Error(logs || 'server startup timed out');
      if (!address) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    while ((await fetch(address + '/state').then((r) => r.json())).status !== 'Idle') {
      if (Date.now() > deadline) throw new Error(logs);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const command = (text: string) =>
      fetch(address + '/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      }).then((r) => r.json());
    const result = await command(
      `open http://localhost:${fixturePort}/search, then search for cats`,
    );
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(result.tasks.length, 2);
    assert.equal(result.timings.modelCalls, 1);
    assert.deepEqual(submittedQueries, ['cats']);
    assert.equal(new URL(result.url).searchParams.get('q'), 'cats');
    const state = await fetch(address + '/state').then((r) => r.json());
    assert.equal(state.status, 'Verified');
    assert.equal(state.timings.modelCalls, 1);
    try {
      clientBrowser = await chromium.launch({ headless: true });
    } catch {
      clientBrowser = await chromium.launch({ headless: true, channel: 'chrome' });
    }
    const client = await clientBrowser.newPage();
    await client.goto(address);
    await client.locator('#cmd').fill('search for cats');
    await client.locator('#go').click();
    await client.waitForFunction(
      () => document.getElementById('status')?.textContent === 'Verified',
      undefined,
      { timeout: 10000 },
    );
    assert.match((await client.locator('#result').textContent()) ?? '', /Results loaded/);
    assert.match((await client.locator('#timings').textContent()) ?? '', /1 calls/);
    const malformed = await fetch(address + '/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"text":42}',
    });
    assert.equal(malformed.status, 400);
    const slow = command('search for slow');
    while (!modelGoals.includes('search for slow')) {
      if (Date.now() > deadline) throw new Error('slow request did not start');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const stoppedAt = Date.now();
    assert.equal((await command('stop')).interrupted, true);
    assert.equal((await slow).interrupted, true);
    assert.ok(Date.now() - stoppedAt < 1000, 'interrupt should not wait for the model response');
    assert.deepEqual(submittedQueries, ['cats', 'cats']);
    const navigating = command(`open http://localhost:${fixturePort}/slow-page`);
    while (!slowNavigation) await new Promise((resolve) => setTimeout(resolve, 20));
    const navStoppedAt = Date.now();
    assert.equal((await command('stop')).interrupted, true);
    assert.equal((await navigating).interrupted, true);
    assert.ok(
      Date.now() - navStoppedAt < 1000,
      'navigation should abort without waiting for the server',
    );
    const next = await command('search for dogs');
    assert.equal(next.success, true);
    assert.deepEqual(submittedQueries, ['cats', 'cats', 'dogs']);
  },
);

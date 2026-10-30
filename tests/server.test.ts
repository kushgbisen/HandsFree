import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { test } from 'node:test';
import { listenAvailable, selectPort, startupTarget } from '../src/startup.js';

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!server.listening) return resolve();
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

test('project PORT wins over an unrelated inherited shell PORT', () => {
  assert.equal(selectPort({ PORT: '3033' }, { PORT: '3000' }), 3000);
});

test('HANDSFREE_PORT overrides project settings explicitly', () => {
  assert.equal(selectPort({ HANDSFREE_PORT: '4000', PORT: '3033' }, { PORT: '3000' }), 4000);
  assert.equal(selectPort({ HANDSFREE_PORT: '0' }, { PORT: '3000' }), 0);
});

test('standard PORT and defaults work when there is no project setting', () => {
  assert.equal(selectPort({ PORT: '4000' }), 4000);
  assert.equal(selectPort({}), 3000);
  assert.throws(() => selectPort({ HANDSFREE_PORT: 'invalid' }), /integer/);
});

test('occupied ports retry and serve requests on the actual bound port', async (t) => {
  const occupied = createServer();
  const server = createServer((_req, res) => res.end('HandsFree ready'));
  t.after(async () => {
    await close(server);
    await close(occupied);
  });
  const busyPort = await listenAvailable(occupied, 0);
  const actualPort = await listenAvailable(server, busyPort);
  assert.ok(actualPort > busyPort);
  const response = await fetch(`http://localhost:${actualPort}/health`);
  assert.equal(await response.text(), 'HandsFree ready');
});

test('exhausted retries return a useful error without an unhandled event', async (t) => {
  const occupied = createServer();
  const server = createServer();
  t.after(async () => {
    await close(server);
    await close(occupied);
  });
  const port = await listenAvailable(occupied, 0);
  await assert.rejects(listenAvailable(server, port, 1), /HANDSFREE_PORT/);
});

test('the local HUD follows fallback ports while remote targets are preserved', () => {
  assert.equal(startupTarget('http://localhost:3000/', 3000, 3001), 'http://localhost:3001/');
  assert.equal(startupTarget(undefined, 3000, 3001), 'http://localhost:3001/');
  assert.equal(startupTarget('https://example.com/login', 3000, 3001), 'https://example.com/login');
});

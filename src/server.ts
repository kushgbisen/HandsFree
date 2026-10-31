import dotenv from 'dotenv';
import express, { type Response } from 'express';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initBrowser, getPage, closeBrowser } from './browser/launch.js';
import { runChain, queue } from './agent/loop.js';
import { getLLMInfo } from './agent/llm.js';
import { injectHud, updateHud, setHudSink, type HudUpdate } from './browser/hud.js';
import { listenAvailable, selectPort, startupTarget } from './startup.js';

const projectEnv = dotenv.config().parsed;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
let port = 3000;
let testUrl = process.env.TEST_URL ?? 'http://localhost:3000/';
let currentAbort: AbortController | undefined;
let initialization: Promise<void> | undefined;
const clients = new Set<Response>();
let latest: HudUpdate = { status: 'Starting' };

app.use(express.json());
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});
const hudDir = path.join(__dirname, 'hud');
app.use(express.static(hudDir));
app.get('/', (_req, res) => res.sendFile(path.join(hudDir, 'index.html')));
app.get('/health', (_req, res) => res.json({ status: 'ok', model: getLLMInfo() }));
app.get('/state', (_req, res) => res.json(latest));
setHudSink((update) => {
  latest = { ...latest, ...update };
  for (const client of clients) client.write(`data: ${JSON.stringify(latest)}\n\n`);
});
app.get('/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  clients.add(res);
  res.write(`data: ${JSON.stringify(latest)}\n\n`);
  const keepalive = setInterval(() => res.write(': keepalive\n\n'), 15000);
  req.on('close', () => {
    clearInterval(keepalive);
    clients.delete(res);
  });
});

async function ensureBrowser(): Promise<void> {
  if (initialization) return initialization;
  try {
    getPage();
    return;
  } catch {
    /* recover a closed browser */
  }
  initialization = (async () => {
    await initBrowser(testUrl);
    await getPage()
      .context()
      .exposeBinding('__hfCommand', (_source, text: unknown) => {
        if (typeof text !== 'string' || !text.trim() || text.length > 2000)
          return { success: false, message: 'Provide a command of up to 2000 characters' };
        return dispatchCommand(text.trim());
      });
    await injectHud(`http://localhost:${port}`);
  })();
  try {
    await initialization;
  } finally {
    initialization = undefined;
  }
}

async function dispatchCommand(text: string) {
  const stop = text.match(
    /^(?:please\s+)?(?:stop|cancel|abort|wait|hold on|never ?mind)\b[\s—,:-]*(.*)$/i,
  );
  // New intent owns a controller; abort also rejects queued requests instead of orphaning them.
  currentAbort?.abort();
  if (stop) {
    text = stop[1].replace(/^actually[,:]?\s*/i, '').trim();
    await updateHud({ status: 'Interrupted', verification: 'Stopped', showStop: false }).catch(
      () => {},
    );
    if (!text) return { message: 'interrupted', interrupted: true };
  }
  const controller = (currentAbort = new AbortController());
  try {
    const result = await queue.add(
      async () => {
        controller.signal.throwIfAborted();
        await ensureBrowser();
        controller.signal.throwIfAborted();
        return runChain(text, controller.signal, { onUpdate: updateHud });
      },
      { signal: controller.signal },
    );
    if (!result) throw new Error('No command result');
    return {
      ...result,
      message: result.reason,
      verification: { success: result.success, reason: result.reason },
    };
  } catch (error) {
    if (controller.signal.aborted || (error as Error).name === 'AbortError')
      return { message: 'interrupted', interrupted: true };
    const message = error instanceof Error ? error.message : String(error);
    await updateHud({
      status: 'Failed',
      verification: `Failed: ${message}`,
      showStop: false,
    }).catch(() => {});
    return { success: false, message };
  }
}

app.post('/command', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) return res.status(400).json({ message: 'missing text' });
  if (text.length > 2000) return res.status(400).json({ message: 'command is too long' });
  res.json(await dispatchCommand(text));
});

const server = createServer(app);
async function start(): Promise<void> {
  const requestedPort = selectPort(process.env, projectEnv);
  port = await listenAvailable(server, requestedPort);
  testUrl = startupTarget(process.env.TEST_URL, requestedPort, port);
  console.log(`[server] listening on http://localhost:${port}`);
  console.log(
    `[server] model ${getLLMInfo()} | local DOM → decision → action → local verification`,
  );
  try {
    await ensureBrowser();
    await updateHud({ status: 'Idle', verification: '', showStop: false });
    console.log('[server] browser ready');
  } catch (error) {
    console.warn(
      '[server] browser init failed; will retry on command:',
      error instanceof Error ? error.message : error,
    );
  }
}
start().catch((error: unknown) => {
  console.error(
    `[server] startup failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});

async function shutdown(): Promise<void> {
  currentAbort?.abort();
  for (const client of clients) client.end();
  server.closeAllConnections();
  server.close();
  await closeBrowser();
}
process.once('SIGTERM', () => {
  void shutdown();
});
process.once('SIGINT', () => {
  void shutdown();
});

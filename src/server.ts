import dotenv from 'dotenv';
import express, { type Response } from 'express';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initBrowser, getPage, closeBrowser } from './browser/launch.js';
import { runChain, queue, type TraceEntry } from './agent/loop.js';
import { getLLMInfo, hasLLM, validateLLM } from './agent/llm.js';
import {
  hasSTT,
  getSTTInfo,
  setSTTProvider,
  availableSTT,
  transcribeAudio,
} from './agent/transcribe.js';
import {
  remember,
  forget,
  clearMemory,
  listMemory,
  recordTurn,
  getMemory,
} from './agent/memory.js';
import { addSiteAlias, removeSiteAlias, listSiteAliases } from './agent/sites.js';
import { saveCredential, removeCredential, listCredentials } from './agent/credentials.js';
import { attachWebSocket } from './ws.js';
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

type TraceRecord = { id: number; at: number; entry: TraceEntry; shotId?: string };
const traceClients = new Set<Response>();
const trace: TraceRecord[] = [];
const shots = new Map<string, Buffer>();
let traceSeq = 0;
let runStartedAt = 0;
let lastShotAt = 0;

app.use(express.json());
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});
// Only the static form fixture is served now; the old localhost landing page is gone.
const hudDir = path.join(__dirname, 'hud');
app.use(express.static(hudDir));
app.get('/health', (_req, res) =>
  res.json({ status: 'ok', model: getLLMInfo(), stt: getSTTInfo(), planner: getLLMInfo() }),
);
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

/** Observations are heavy; the wire only needs a control count, not every candidate. */
function wireRecord(record: TraceRecord): unknown {
  if (record.entry.kind !== 'observe') return record;
  const { candidates, ...entry } = record.entry;
  return { ...record, entry: { ...entry, candidateCount: candidates.length } };
}

function broadcastTrace(record: TraceRecord): void {
  const payload = JSON.stringify({ type: 'entry', entry: wireRecord(record) });
  for (const client of traceClients) client.write(`data: ${payload}\n\n`);
}

function pushTrace(entry: TraceEntry): void {
  const now = Date.now();
  if (!runStartedAt) runStartedAt = now;
  const record: TraceRecord = { id: traceSeq++, at: now - runStartedAt, entry };
  trace.push(record);
  if (trace.length > 240) {
    const removed = trace.splice(0, trace.length - 240);
    for (const old of removed) if (old.shotId) shots.delete(old.shotId);
  }
  broadcastTrace(record);
  if (now - lastShotAt > 600) {
    lastShotAt = now;
    void captureShot(record.id);
  }
}

async function captureShot(entryId: number): Promise<void> {
  try {
    const buffer = await getPage().screenshot({ type: 'jpeg', quality: 55, scale: 'css' });
    const shotId = `shot-${entryId}`;
    shots.set(shotId, buffer);
    const entry = trace.find((item) => item.id === entryId);
    if (entry) {
      entry.shotId = shotId;
      broadcastTrace(entry);
    }
  } catch {
    /* the browser may be between pages or shutting down */
  }
}

function beginRun(): void {
  trace.length = 0;
  shots.clear();
  traceSeq = 0;
  runStartedAt = Date.now();
  lastShotAt = 0;
  latest = {};
}

app.get('/trace', (_req, res) => res.json({ entries: trace }));
app.get('/trace/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  traceClients.add(res);
  res.write(`data: ${JSON.stringify({ type: 'snapshot', entries: trace.map(wireRecord) })}\n\n`);
  const keepalive = setInterval(() => res.write(': keepalive\n\n'), 15000);
  req.on('close', () => {
    clearInterval(keepalive);
    traceClients.delete(res);
  });
});
app.get('/trace/shot/:id', (req, res) => {
  const buffer = shots.get(req.params.id);
  if (!buffer) return res.status(404).end();
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
  res.end(buffer);
});
app.get('/memory', (_req, res) => res.json(getMemory()));
app.get('/stt', (_req, res) =>
  res.json({
    ...availableSTT(),
    options: ['auto', 'aistudio', 'openai', 'generic', 'windows', 'local', 'none'],
  }),
);
app.post('/stt', (req, res) => {
  const provider = typeof req.body?.provider === 'string' ? req.body.provider : '';
  if (!provider) return res.status(400).json({ message: 'missing provider' });
  res.json({ message: setSTTProvider(provider), ...availableSTT() });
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
  // Deterministic memory commands run instantly and never touch the browser/queue.
  const trimmed = text.trim();

  // User-teachable site shortcuts: "add site LMS https://...", "remove site LMS", "list sites".
  const addSite = trimmed.match(/^(?:add|remember)\s+site\s+(.+)$/i);
  if (addSite) {
    const parts = addSite[1].split(/\s+/).filter(Boolean);
    if (parts.length < 2) return { success: false, message: 'Usage: add site <name> <url>' };
    const url = parts[parts.length - 1].replace(/[=,;]+$/, '');
    const name = parts.slice(0, -1).join(' ');
    return { success: true, message: addSiteAlias(name, url) };
  }
  const removeSite = trimmed.match(/^(?:remove|delete)\s+site\s+(.+)$/i);
  if (removeSite) return { success: true, message: removeSiteAlias(removeSite[1].trim()) };
  if (/^(?:list|show)\s+sites$/i.test(trimmed))
    return { success: true, message: listSiteAliases() };

  // Credential vault: "save login <site> <username> <password>", "remove login <site>", "list logins".
  const saveLogin = trimmed.match(/^(?:save|set)\s+login\s+(.+)$/i);
  if (saveLogin) {
    const parts = saveLogin[1].split(/\s+/).filter(Boolean);
    if (parts.length < 3)
      return { success: false, message: 'Usage: save login <site> <username> <password>' };
    const site = parts[0];
    const username = parts[1];
    const password = parts.slice(2).join(' ');
    return { success: true, message: saveCredential(site, username, password) };
  }
  const removeLogin = trimmed.match(/^(?:remove|delete)\s+login\s+(.+)$/i);
  if (removeLogin) return { success: true, message: removeCredential(removeLogin[1].trim()) };
  if (/^(?:list|show)\s+logins?$/i.test(trimmed))
    return { success: true, message: listCredentials() };

  const rememberMatch = trimmed.match(/^(?:please\s+)?remember\s+(?:that\s+)?(.+)$/i);
  if (rememberMatch) return { success: true, message: remember(rememberMatch[1]) };
  const forgetMatch = trimmed.match(/^(?:please\s+)?forget\s+(.+)$/i);
  if (forgetMatch) return { success: true, message: forget(forgetMatch[1]) };
  if (/^(?:please\s+)?(?:clear|wipe)\s+memory$/i.test(trimmed))
    return { success: true, message: clearMemory() };
  if (/^(?:what\s+do\s+you\s+remember|show\s+(?:me\s+)?memory|list\s+memory)\??$/i.test(trimmed))
    return { success: true, message: listMemory() };

  // Live speech-engine switching: "set speech to windows" / "use local speech".
  const sttMatch = trimmed.match(
    /^(?:set|switch|use)\s+(?:speech|stt|speech-to-text|transcription)\s+(?:engine\s+)?to\s+(.+)$/i,
  );
  if (sttMatch) return { success: true, message: setSTTProvider(sttMatch[1].trim()) };

  const stopMatch = text.match(
    /^(?:please\s+)?(?:stop|cancel|abort|wait|hold on|never ?mind)\b[\s—,:-]*(.*)$/i,
  );
  const followUp = stopMatch?.[1].trim() ?? '';
  const filler = /^(?:that|it|this|now|please)\b[.!]*$/i.test(followUp);
  // "wait times" is a command, not a stop; only a bare stop or an action-led
  // follow-up ("stop, actually open Wikipedia") interrupts the current run.
  const isStop =
    !!stopMatch &&
    (!followUp ||
      filler ||
      /^(?:actually[,:]?\s*)?(?:open|go to|goto|visit|navigate|search|look up|google|find|play|watch|click|press|tap|fill|type|enter|write|set|scroll|log\s?in|sign\s?in|remember|forget|clear|list|show|add|remove|save|delete|switch|use)\b/i.test(
        followUp,
      ));
  // New intent owns a controller; abort also rejects queued requests instead of orphaning them.
  currentAbort?.abort();
  if (isStop) {
    text = !followUp || filler ? '' : followUp.replace(/^actually[,:]?\s*/i, '').trim();
    await updateHud({ status: 'Interrupted', verification: 'Stopped', showStop: false }).catch(
      () => {},
    );
    if (!text) return { message: 'interrupted', interrupted: true };
  }
  const controller = (currentAbort = new AbortController());
  beginRun();
  try {
    const result = await queue.add(
      async () => {
        controller.signal.throwIfAborted();
        await ensureBrowser();
        controller.signal.throwIfAborted();
        return runChain(text, controller.signal, { onUpdate: updateHud, onTrace: pushTrace });
      },
      { signal: controller.signal },
    );
    if (!result) throw new Error('No command result');
    recordTurn({
      goal: text,
      outcome: result.outcome,
      reason: result.reason,
      url: result.url,
      at: Date.now(),
    });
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
attachWebSocket(server, {
  async onAudio(request, reply) {
    if (typeof request.data !== 'string' || !request.data)
      throw new Error('missing base64 audio data');
    const transcript = await transcribeAudio({
      data: Buffer.from(request.data, 'base64'),
      mimeType: request.mimeType ?? 'audio/wav',
      lang: request.lang,
    });
    reply({ type: 'transcript', text: transcript, isFinal: true });
  },
});
async function start(): Promise<void> {
  const requestedPort = selectPort(process.env, projectEnv);
  port = await listenAvailable(server, requestedPort);
  testUrl = startupTarget(process.env.TEST_URL, requestedPort, port);
  console.log(`[server] listening on http://localhost:${port}`);
  console.log(
    `[server] model ${getLLMInfo()} | stt ${hasSTT() ? getSTTInfo() : 'browser Web Speech'} | local DOM → decision → action → local verification`,
  );
  if (hasLLM())
    void validateLLM()
      .then((state) => {
        if (state === 'ok') console.log('[server] model key verified');
      })
      .catch((error: unknown) =>
        console.warn(
          '[server] model key check failed:',
          error instanceof Error ? error.message : error,
        ),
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
  for (const client of traceClients) client.end();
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

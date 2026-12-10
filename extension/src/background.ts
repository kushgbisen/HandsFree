/**
 * HandsFree — MV3 background service worker.
 * Owns the serial queue, interrupts, and message routing.
 * Thinking lives in loop.ts (ReAct); hands live in tools.ts.
 */
import { runChain } from './loop.js';
import { lastHudFor, updateHud } from './hud.js';
import { hasLLM, transcribeAudio, validateKey } from './llm.js';

const queue: Array<{ run: () => Promise<void>; controller: AbortController }> = [];
/** One command may not run forever: a demo must never stare at "Planning…". */
const COMMAND_DEADLINE_MS = 75000; // chains on heavy pages legitimately need this
/** Controllers we aborted ourselves at the deadline — not the user's Stop. */
const deadlineAborts = new WeakSet<AbortController>();
let running = false;
let currentAbort = new AbortController();
// the controller of the command actually executing — "stop" aborts THIS,
// not whatever controller was created last
let runningController: AbortController | null = null;

// keepalive
const ports = new Set<chrome.runtime.Port>();
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'keepalive') return;
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
});

async function getActiveTabId(): Promise<number | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id ?? null;
}

/** Drain the serial queue. Fire-and-forget — callers never block on it. */
function pumpQueue(): void {
  if (running) return;
  running = true;
  (async () => {
    try {
      while (queue.length) {
        const item = queue.shift()!;
        runningController = item.controller;
        const deadline = setTimeout(() => {
          deadlineAborts.add(item.controller);
          item.controller.abort();
        }, COMMAND_DEADLINE_MS);
        try {
          await item.run();
        } finally {
          clearTimeout(deadline);
          runningController = null;
        }
      }
    } finally {
      running = false;
    }
  })();
}

/** Thin boundary: failures surface on the pill, aborts stay silent. */
async function runCommand(
  transcript: string,
  controller: AbortController,
  tabHint: number | null,
): Promise<void> {
  const signal = controller.signal;
  try {
    const tabId = tabHint ?? (await getActiveTabId());
    if (!tabId) throw new Error('no active tab');
    await runChain(transcript, tabId, signal);
  } catch (e) {
    if ((e as Error).name === 'AbortError' || signal.aborted) {
      // deadline abort: end the run politely instead of throwing a red error
      if (deadlineAborts.has(controller)) {
        const tabId = tabHint ?? (await getActiveTabId());
        if (tabId)
          await updateHud(tabId, {
            status: 'Stopped',
            verification:
              'That took longer than expected, so I stopped. Ask again — smaller steps work best.',
            thinking: false,
            showStop: false,
            working: false,
          });
        return;
      }
      throw e;
    }
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[command] failed:', msg);
    const tabId = tabHint ?? (await getActiveTabId());
    if (tabId) {
      await updateHud(tabId, {
        status: 'Failed',
        verification: `Failed: ${msg} — try rephrasing`,
        thought: String(msg).slice(0, 160),
        thinking: false,
        showStop: false,
        working: false,
      });
    }
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (msg.type === 'hudState') {
      // a fresh content script (after a navigation) asks what the run is doing
      const tabId = typeof msg.tabId === 'number' ? msg.tabId : (sender?.tab?.id ?? null);
      sendResponse({ update: tabId == null ? null : (lastHudFor(tabId) ?? null) });
      return;
    }
    if (msg.type === 'hud') {
      const tabId = await getActiveTabId();
      if (tabId) await updateHud(tabId, msg.update);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'hello') {
      // one source of truth with getConfig: per-provider keys count too
      const hasKey = await hasLLM().catch(() => false);
      // first contact with a saved-but-unverified key: probe once, cache it.
      // a dead key is the classic cause of "always planning, never doing".
      let keyOk: boolean | undefined;
      if (hasKey) {
        const cached = (await chrome.storage.local.get('hfKeyOk').catch(() => ({}))) as Record<
          string,
          unknown
        >;
        keyOk = cached.hfKeyOk === true ? true : undefined;
        if (keyOk !== true) {
          try {
            await validateKey();
            await chrome.storage.local.set({ hfKeyOk: true });
            keyOk = true;
          } catch {
            keyOk = false;
          }
        }
      }
      sendResponse({ hasKey, keyOk });
      return;
    }
    if (msg.type === 'configSaved') {
      // popup saved → tell every open tab so its pill re-checks the key live
      const tabs = await chrome.tabs.query({}).catch(() => []);
      await Promise.all(
        tabs.map((t) =>
          t.id == null
            ? Promise.resolve()
            : chrome.tabs.sendMessage(t.id, { type: 'configSaved' }).catch(() => {}),
        ),
      );
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'speech' && msg.isFinal && msg.text) {
      const text: string = msg.text.trim();
      if (!text) {
        sendResponse({ ok: true });
        return;
      }
      // the tab that issued the command keeps it — switching tabs while the
      // agent thinks must never redirect the action to a different page
      const fromTab: number | null = sender?.tab?.id ?? null;
      // interrupt ONLY when the command is a bare stop or an action-led
      // follow-up — "search for wait times" / "cancel that comment later" are
      // real commands, not stops.
      const stopMatch = text.match(
        /^\s*(?:please\s+)?(?:stop|cancel|abort|wait|hold on|never ?mind)\b/i,
      );
      const followUp = stopMatch
        ? text
            .slice(stopMatch[0].length)
            .replace(/^[—\-:,]+/, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        : '';
      const filler = /^(?:that|it|this|now|please)\b[.!]*$/i.test(followUp);
      const newIntentMatch = followUp.match(/^actually[,:]?\s*(.+)/i);
      const newIntent = (newIntentMatch ? newIntentMatch[1] : followUp).trim();
      const isStop =
        !!stopMatch &&
        (!followUp ||
          filler ||
          /^(?:actually[,:]?\s*)?(?:open|go to|goto|visit|navigate|search|look up|google|find|play|watch|click|press|tap|fill|type|enter|write|set|change|scroll|pause|mute|comment|like|subscribe|remember|forget|clear|list|show|add|remove|save|delete|switch|use)\b/i.test(
            followUp,
          ));
      if (isStop) {
        (runningController ?? currentAbort).abort();
        queue.length = 0;
        // fresh controller — the old signal stays aborted forever
        currentAbort = new AbortController();
        const tabId = fromTab ?? (await getActiveTabId());
        if (tabId)
          await updateHud(tabId, {
            status: 'Interrupted',
            verification: 'Stopped',
            showStop: false,
            working: false,
          });
        if (!newIntent || filler || newIntent.length < 3) {
          sendResponse({ interrupted: true });
          return;
        }
        // enqueue new intent on the fresh signal, not the aborted one
        queue.push({
          run: () => runCommand(newIntent, currentAbort, fromTab).catch(() => {}),
          controller: currentAbort,
        });
      } else {
        currentAbort = new AbortController();
        const signal = currentAbort.signal;
        const controller = currentAbort;
        // errors already surface on the pill via runCommand's boundary — stay silent here
        queue.push({
          run: () => runCommand(text, controller, fromTab).catch(() => {}),
          controller,
        });
      }
      pumpQueue();
      sendResponse({ ok: true });
    }
    if (msg.type === 'speechAudio' && typeof msg.audio === 'string') {
      // second half of our own audio pipeline: transcribe, then run it as a
      // normal command on the tab that recorded it
      const fromTab: number | null = sender?.tab?.id ?? null;
      const audio = msg.audio as string;
      const mime = (msg.mime as string) || 'audio/webm';
      sendResponse({ ok: true });
      (async () => {
        const tabId = fromTab ?? (await getActiveTabId());
        const fail = (m: string) =>
          tabId
            ? updateHud(tabId, {
                status: 'Failed',
                verification: `Failed: ${m} — try again or type`,
                thought: m.slice(0, 160),
                thinking: false,
                showStop: false,
                working: false,
              })
            : Promise.resolve();
        try {
          if (tabId)
            await updateHud(tabId, {
              status: 'Transcribing…',
              thought: 'turning speech into text',
              thinking: true,
            });
          const text = (await transcribeAudio(audio, mime)).trim();
          if (text.length < 2) {
            await fail("didn't catch that — speak closer");
            return;
          }
          currentAbort = new AbortController();
          const signal = currentAbort.signal;
          const controller = currentAbort;
          queue.push({
            run: () => runCommand(text, controller, fromTab).catch(() => {}),
            controller,
          });
          pumpQueue();
        } catch (e) {
          console.error('[speechAudio] failed:', e);
          await fail(e instanceof Error ? e.message : String(e));
        }
      })();
      return;
    }
  })();
  return true;
});

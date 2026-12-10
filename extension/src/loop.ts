/**
 * ReAct goal loop. One model decision per step: {thought, action} or {done}.
 * The executor guarantees: validated actions only, abort checks everywhere,
 * bounded steps, and every outcome fed back as the next observation.
 */

import {
  actOn,
  getTabMeta,
  highlightTab,
  navigateTab,
  observePage,
  pressEnterKey,
  scrollOnce,
  setPlayerQuality,
  type Candidate,
  type PageContext,
  type ToolReceipt,
} from './tools.js';
import { updateHud } from './hud.js';
import { ACTOR_SYSTEM, extractJson, validateStep, type NormStep } from './prompts.js';
import { callLLM, hasLLM, streamLLM } from './llm.js';
import { matchOpenGoal, resolveSite } from './sites.js';
import { splitGoal } from './tasks.js';

const MAX_STEPS = 12; // was 5 — replies/forms need open→act→confirm, not 5 clicks
const NO_PROGRESS_LIMIT = 2; // fires on the 3rd identical action, DOM unchanged
const SHORTLIST = 15;
const MODEL_TIMEOUT = 12000; // generous: a slow model must still finish a decision
const FALLBACK_TIMEOUT = 10000;
const MAX_ACT_FAILURES = 2;

const fmt = (ms: number): string => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);

/** Per-task verdict: the chain stops at the first task that is not ok. */
export type TaskResult = {
  ok: boolean;
  outcome: 'success' | 'blocked' | 'failed';
  note: string;
};

/** A timeout that really aborts the request — no orphan streams, plus user abort. */
function stepSignal(user: AbortSignal, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  const anyOf = (AbortSignal as unknown as { any?: (sigs: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyOf === 'function') return anyOf.call(AbortSignal, [user, timeout]);
  return timeout;
}

// --- ranking: prompt-size compression only, never a decision ---
const STOPWORDS = new Set([
  'click',
  'press',
  'tap',
  'hit',
  'fill',
  'type',
  'enter',
  'put',
  'set',
  'the',
  'a',
  'an',
  'and',
  'for',
  'with',
  'into',
  'in',
  'on',
  'to',
  'please',
  'this',
  'that',
  'it',
  'my',
  'me',
  'go',
  'open',
  'website',
  'site',
  'page',
  'official',
]);

function wordsOf(t: string): string[] {
  return t
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

function rankForGoal(goal: string, candidates: Candidate[]): { ranked: Candidate[]; best: number } {
  const words = wordsOf(goal);
  const fillIntent =
    !/omit value|no text to type/i.test(goal) &&
    /comment|fill|type|search|write|say|enter|post|publish/i.test(goal);
  const scored = candidates.map((c) => {
    const desc = c.description.toLowerCase();
    let s = 0;
    if (fillIntent && c.method === 'fill') s += 3;
    for (const w of words) {
      if (desc.includes(`"${w}`)) s += 3;
      else if (desc.includes(w)) s += 2;
    }
    if (words.length > 0 && desc.includes(words.join(' '))) s += 2;
    return { c, s };
  });
  scored.sort((a, b) => b.s - a.s);
  return { ranked: scored.map((x) => x.c), best: scored.length ? scored[0].s : 0 };
}

/**
 * Relevant controls AND the head of the page, presented in page order.
 * Pure relevance ranking hid the first rows on list pages (inbox, results),
 * so "reply to the first email" could not resolve: the row was never shown.
 */
function pickShortlist(goal: string, candidates: Candidate[], limit: number): Candidate[] {
  const { ranked } = rankForGoal(goal, candidates);
  const picked = new Map<number, Candidate>();
  for (const c of ranked.slice(0, limit)) picked.set(c.id, c);
  const byOrder = (a: Candidate, b: Candidate): number => (a.order ?? 0) - (b.order ?? 0);
  const head = [...candidates].sort(byOrder).slice(0, Math.ceil(limit / 2));
  for (const c of head) picked.set(c.id, c);
  return [...picked.values()].sort(byOrder).slice(0, limit + Math.ceil(limit / 2));
}

/** Long pages keep the useful content at the tail (thread body, results), so sample both ends. */
function headTail(text: string, head = 2600, tail = 1400): string {
  // a typical page fits whole (books: 1.8k, HN: 3.8k) — only long pages are cut
  if (text.length <= head + tail) return text;
  return `${text.slice(0, head)} … ${text.slice(-tail)}`;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
}

function normalizeNavigateTarget(target: string): string {
  const t = target.trim();
  if (/^https?:\/\//i.test(t)) return t;
  if (!/\s/.test(t)) return `https://${t}`;
  // a name, not a URL — model was told to send URLs; search it
  return `https://www.google.com/search?q=${encodeURIComponent(t)}`;
}

function searchQueryOf(url: string): string | null {
  try {
    const u = new URL(url);
    return (
      u.searchParams.get('q') ??
      u.searchParams.get('query') ??
      u.searchParams.get('s') ??
      u.searchParams.get('search_query') ?? // YouTube
      u.searchParams.get('search') // some engines
    );
  } catch {
    return null;
  }
}

/**
 * Local verification: URL evidence we can check without a model call.
 * Fires only for results this session produced (acted=true), so a
 * stale or unrelated query string can never fake a success.
 */
function localVerify(goal: string, url: string, startUrl: string, acted: boolean): string | null {
  if (!url || !acted || url === startUrl) return null;
  // A URL/click proves NAVIGATION, not an ANSWER. Goals that ask for a report
  // must keep running so the agent actually reads the page and answers.
  if (
    /\b(tell|report|say|what|which|who|whom|whose|summari[sz]e|explain|how many|how much)\b/i.test(
      goal,
    )
  )
    return null;
  const q = searchQueryOf(url);
  if (q && /search|look up|google/i.test(goal)) {
    const query = goal
      .trim()
      .replace(/^(?:please\s+)?(?:search(?:\s+for)?|look\s+up|google)\s+/i, '');
    if (query !== goal.trim() && normalizeEvidence(q) === normalizeEvidence(query)) {
      return `results for "${q}" — verified by the results URL`;
    }
    return null;
  }
  if (/^(open|go to|visit|take me to)\b/i.test(goal.trim()) && url !== startUrl && !q) {
    const host = (() => {
      try {
        return new URL(url).hostname.replace(/^www\./, '');
      } catch {
        return '';
      }
    })();
    if (wordsOf(goal).some((w) => host.includes(w))) {
      return `opened ${host} — verified by the address bar`;
    }
  }
  return null;
}

async function modelStep(
  goal: string,
  url: string,
  title: string,
  history: string[],
  evidence: string[],
  context: PageContext,
  lastError: string,
  shown: Candidate[],
  tabId: number,
  signal: AbortSignal,
): Promise<unknown | null> {
  const user =
    `Goal: "${goal}"\nPage: ${title} <${url}>\n` +
    `History:\n${history.length ? history.map((h) => `- ${h}`).join('\n') : '(none yet)'}\n` +
    `Confirmed values/page changes: ${JSON.stringify(evidence)}\n` +
    `Page headings/messages: ${JSON.stringify({ headings: context.headings, messages: context.messages })}\n` +
    `Page text (main region): ${context.text ? headTail(context.text) : '(none)'}\n` +
    (lastError ? `Last error: ${lastError}\n` : '') +
    `Controls (page order):\n${JSON.stringify(
      shown.map((c) => ({
        id: c.id,
        role: c.role,
        name: c.name ?? c.description,
        order: c.order,
        value: c.value,
        href: c.href,
        checked: c.checked,
        selected: c.selected,
        options: c.options,
      })),
    )}`;
  let last = 0;
  const onDelta = (delta: string) => {
    const now = Date.now();
    if (now - last > 300) {
      last = now;
      updateHud(tabId, { thought: delta.slice(0, 140), thinking: true }).catch(() => {});
    }
  };
  let text: string;
  try {
    text = await streamLLM(ACTOR_SYSTEM, user, onDelta, stepSignal(signal, MODEL_TIMEOUT));
  } catch (e) {
    // user abort → propagate. HTTP status (auth/quota/model) → fail fast:
    // a non-stream retry hits the same wall and only doubles the wait.
    if (signal.aborted || (e as { status?: number }).status) throw e;
    // transport trouble (timeout, dropped stream) → one non-stream retry
    await updateHud(tabId, { thinking: false }).catch(() => {});
    if ((e as Error)?.message?.includes('signal timed out'))
      throw new Error(
        'the model took longer than 12s to decide — pick a faster model in the popup (gemini-3.x-flash-lite or glm-5.3-flash)',
      );
    text = await callLLM(ACTOR_SYSTEM, user, stepSignal(signal, FALLBACK_TIMEOUT));
  }
  await updateHud(tabId, { thinking: false }).catch(() => {});
  // null = unparseable → the caller feeds the model a precise correction
  return extractJson(text);
}

/**
 * Deterministic site opener. Pure "open X" goals never reach the model:
 * known site → navigate + verified. Unknown → navigate to a Google search
 * for it and return false so the loop clicks the result.
 */
async function tryDirectOpen(
  goal: string,
  tabId: number,
  signal: AbortSignal,
): Promise<string | null> {
  const name = matchOpenGoal(goal);
  if (!name) return null;
  const { url, direct } = await resolveSite(name);
  await updateHud(tabId, {
    transcript: goal,
    isFinal: true,
    status: `Opening ${url}…`,
    thought: direct ? 'known site — going straight there' : `resolving "${name}" via search`,
    thinking: true,
    working: true,
  });
  throwIfAborted(signal);
  const finalUrl = await navigateTab(tabId, url, signal);
  if (!direct) return null;
  await updateHud(tabId, {
    verification: `✓ opened ${finalUrl}`,
    status: 'Verified',
    thought: `opened ${finalUrl} without guessing`,
    thinking: false,
    showStop: false,
    working: false,
  });
  return finalUrl;
}

/** "set quality to max / 720p / 4k" → deterministic player-API route. */
function matchQualityGoal(goal: string): { matched: boolean; pixels: number | null } {
  if (!/\b(quality|resolution|full\s*hd|\bhd\b|[24]k\b|8k\b|\d{3,4}\s*p?\b)/i.test(goal))
    return { matched: false, pixels: null };
  const m = goal.match(/(2160|1440|1080|720|480|360|240|144)/);
  return { matched: true, pixels: m ? parseInt(m[1], 10) : null };
}

/** No-key degraded mode: a few deterministic commands. A rule, not intelligence. */
async function fallbackStep(
  goal: string,
  tabId: number,
  shortlist: Candidate[],
  signal: AbortSignal,
): Promise<void> {
  const search = goal.match(/^(?:search(?: for)?|look up|google)\s+(.+)$/i);
  const fill = goal.match(/^(?:fill|type(?: into)?)\s+(.+?)\s+with\s+(.+)$/i);
  const click = goal.match(/^(?:click|tap|press)(?: on)?\s+(.+)$/i);

  if (search) {
    const query = search[1].replace(/^"|"$/g, '').trim();
    const field =
      shortlist.find(
        (c) => c.role === 'searchbox' || (c.method === 'fill' && /search/i.test(c.name ?? '')),
      ) ?? shortlist.find((c) => c.method === 'fill');
    if (!field) throw new Error('Basic mode: no search box found on this page');
    await highlightTab(tabId, field.selector, field.id).catch(() => {});
    throwIfAborted(signal);
    await actOn(tabId, field, 'fill', query);
    await pressEnterKey(tabId, field.selector, field.id);
    await updateHud(tabId, {
      verification: `searched for "${query}" — set a key for smart mode`,
      status: 'Unverified',
      thinking: false,
      showStop: false,
      working: false,
    });
    return;
  }

  const name = fill?.[1] ?? click?.[1];
  const target = name
    ? shortlist.find((c) =>
        (c.name ?? c.description ?? '').toLowerCase().includes(name.toLowerCase()),
      )
    : shortlist[0];
  if (!target) throw new Error('Basic mode: no matching control found');
  await highlightTab(tabId, target.selector, target.id).catch(() => {});
  throwIfAborted(signal);

  if (fill) {
    if (target.method !== 'fill') throw new Error('Basic mode: that control is not a text field');
    await actOn(tabId, target, 'fill', fill[2].replace(/^"|"$/g, '').trim());
    await updateHud(tabId, {
      verification: `filled ${target.description} — set a key for smart mode`,
      status: 'Unverified',
      thinking: false,
      showStop: false,
      working: false,
    });
    return;
  }

  if (click || target.method === 'click') {
    await actOn(tabId, target, 'click');
    await updateHud(tabId, {
      verification: `clicked ${target.description} — set a key for smart mode`,
      status: 'Unverified',
      thinking: false,
      showStop: false,
      working: false,
    });
    return;
  }

  throw new Error(
    'Basic mode needs an explicit "fill <field> with <value>" or "click <name>" command',
  );
}

function normalizeEvidence(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function completionEvidenceMatches(
  quote: string,
  meta: { url: string; title: string },
  candidates: Candidate[],
  context: PageContext,
  evidence: string[],
): boolean {
  const sources = [
    meta.url,
    meta.title,
    ...context.headings,
    ...context.messages,
    // the model can now see page text — quoting it must count as real evidence
    context.text ?? '',
    ...evidence,
    ...candidates
      .filter((c) => !c.sensitive)
      .map((c) =>
        JSON.stringify({
          name: c.name ?? c.description,
          value: c.value,
          checked: c.checked,
          selected: c.selected,
        }),
      ),
  ];
  const wanted = normalizeEvidence(quote);
  return !!wanted && sources.some((s) => normalizeEvidence(s).includes(wanted));
}

async function execAction(
  tabId: number,
  step: NormStep,
  shortlist: Candidate[],
  signal: AbortSignal,
  history: string[],
  evidence: string[],
  tag: string,
): Promise<void> {
  throwIfAborted(signal);
  const action = step.action!;
  if (action.tool === 'scroll') {
    const result = await scrollOnce(tabId);
    history.push(`scroll: ${JSON.stringify(result)}`);
    await updateHud(tabId, {
      status: `${tag}Observing...`,
      thought: 'looking further…',
      thinking: true,
    });
    return;
  }
  if (action.tool === 'navigate') {
    const url = normalizeNavigateTarget(action.target);
    await updateHud(tabId, {
      status: `${tag}Opening ${url}…`,
      thought: step.thought,
      thinking: false,
      working: true,
    });
    const finalUrl = await navigateTab(tabId, url, signal);
    history.push(`opened ${finalUrl}`);
    return;
  }
  const target = shortlist[action.index];
  // one visible act sequence for click/fill/pressEnter: say it, show it, do it
  await updateHud(tabId, {
    plan: `→ ${target.description} — ${step.thought}`,
    status: `${tag}Acting...`,
    thought: step.thought,
    thinking: false,
  });
  void highlightTab(tabId, target.selector, target.id).catch(() => {}); // cosmetic — never on the critical path
  throwIfAborted(signal);
  if (action.tool === 'click') {
    const result = await actOn(tabId, target, 'click');
    history.push(
      `click ${target.description}: ${JSON.stringify({ ...result, targetId: action.index })} (interaction dispatched, check page outcome)`,
    );
    return;
  }
  if (action.tool === 'fill') {
    const result = await actOn(tabId, target, 'fill', action.value);
    if (!result.valueMatches) throw new Error('Fill was not confirmed by the page');
    history.push(
      `fill ${target.description}: ${JSON.stringify({ ...result, targetId: action.index })}`,
    );
    evidence.push(
      target.sensitive
        ? `${target.description}: value confirmed (redacted)`
        : `${target.description}: requested value "${action.value}" confirmed`,
    );
    if (action.submit) {
      // submit here, while we still hold the exact element: a re-observed index
      // can point at an autocomplete suggestion and miss the box entirely
      const pressed = await pressEnterKey(tabId, target.selector, target.id);
      history.push(`submitted ${target.description}: ${JSON.stringify(pressed)}`);
    }
    return;
  }
  // pressEnter — same highlight+status-first treatment as every other act
  const result: ToolReceipt = await pressEnterKey(tabId, target.selector, target.id);
  history.push(
    `pressEnter ${target.description}: ${JSON.stringify({ ...result, targetId: action.index })} (check page outcome)`,
  );
}

export async function runGoal(
  goal: string,
  tabId: number,
  signal: AbortSignal,
): Promise<TaskResult> {
  throwIfAborted(signal);
  const smart = await hasLLM().catch(() => false);
  const startMeta = await getTabMeta(tabId).catch(() => ({ url: '', title: '' }));
  const startUrl = startMeta.url;
  const history: string[] = [];
  const evidence: string[] = [];
  // pure "open X" goals skip the model entirely — deterministic, instant
  const opened = await tryDirectOpen(goal, tabId, signal);
  if (opened) return { ok: true, outcome: 'success', note: `opened ${opened}` };
  // "set quality…" talks to the video player directly — no menu maze
  const q = matchQualityGoal(goal);
  if (q.matched) {
    await updateHud(tabId, {
      transcript: goal,
      isFinal: true,
      status: 'Setting quality…',
      thought: 'talking to the video player directly',
      thinking: true,
      working: true,
    });
    try {
      const level = await setPlayerQuality(tabId, q.pixels);
      const note = `quality set to ${level}`;
      await updateHud(tabId, {
        verification: `✓ ${note}`,
        status: 'Verified',
        thought: `${note} — confirmed by the player`,
        thinking: false,
        showStop: false,
        working: false,
      });
      return { ok: true, outcome: 'success', note };
    } catch {
      // no player here (yet) — fall through to the loop's menu route
    }
  }
  let lastError = '';
  let phase = '';
  let actFailures = 0;
  let prevMeta = startMeta;

  let lastSignature = '';
  let noProgress = 0;
  for (let step = 0; step < MAX_STEPS; step++) {
    throwIfAborted(signal);
    const tag = step > 0 ? `Step ${step + 1} — ` : '';

    // fresh meta every step: after a navigate, yesterday's URL/title would lie
    const meta = await getTabMeta(tabId).catch(() => ({ url: '', title: '' }));
    // observed page moves are evidence — recorded for the final receipt
    if (history.length > 0 && (meta.url !== prevMeta.url || meta.title !== prevMeta.title)) {
      evidence.push(`page is now ${(meta.title || meta.url).slice(0, 100)}`);
    }
    prevMeta = meta;

    // URL evidence beats another model round-trip when it exists
    const verified = localVerify(goal, meta.url, startUrl, history.length > 0);
    if (verified) {
      await updateHud(tabId, {
        verification: `✓ ${verified}`,
        status: step > 0 ? `${tag}Verified` : 'Verified',
        thought: history.join(' → ') || verified,
        thinking: false,
        showStop: false,
        working: false,
      });
      return { ok: true, outcome: 'success', note: verified };
    }

    await updateHud(tabId, {
      transcript: step === 0 ? goal : undefined,
      isFinal: true,
      status: `${tag}Observing...`,
      thought: 'scanning controls…',
      thinking: true,
    });

    const tScan = Date.now();
    const { candidates, context } = await observePage(tabId);
    const scanMs = Date.now() - tScan;
    const shortlist = pickShortlist(goal, candidates, SHORTLIST);
    // ids follow PAGE ORDER so "first"/"second"/"next" mean what the user means
    const shown = shortlist.map((c, i) => ({ ...c, id: i }));

    await updateHud(tabId, {
      status: `${tag}Planning...`,
      thought: `${candidates.length} controls${phase ? ` · ${phase}` : ''}`,
      thinking: true,
    });

    if (!smart) {
      if (!shortlist.length) throw new Error('no candidates observed');
      await fallbackStep(goal, tabId, shortlist, signal);
      return {
        ok: false,
        outcome: 'failed',
        note: `basic action dispatched on ${shortlist[0]?.description ?? 'top control'}; goal not verified`,
      };
    }

    // "open/click/search/fill ..." is an action goal: answering it before doing
    // anything is a false completion, whatever evidence it quotes.
    const actionGoal =
      /^(?:please\s+)?(?:open|go to|visit|navigate|search|look up|google|find|play|watch|click|press|tap|fill|type|enter|scroll|comment|like|submit)\b/i.test(
        goal,
      );
    // one validated decision (up to 2 invalid retries, then the step fails)
    let invalid = 0;
    let badEvidence = 0;
    let decided: NormStep | null = null;
    let thinkMs = 0;
    for (;;) {
      throwIfAborted(signal);
      const tThink = Date.now();
      const raw = await modelStep(
        goal,
        meta.url,
        meta.title,
        history,
        evidence,
        context,
        lastError,
        shown,
        tabId,
        signal,
      );
      thinkMs = Date.now() - tThink;
      let v =
        raw === null
          ? { ok: false as const, error: 'reply was not valid JSON — output only the JSON object' }
          : validateStep(raw, shown.length);
      if (
        v.ok &&
        v.step.done &&
        v.step.outcome === 'success' &&
        actionGoal &&
        history.length === 0
      ) {
        v = {
          ok: false as const,
          error:
            'nothing has been done yet: this goal starts with an action, so take it (click / fill / navigate) before answering',
        };
      }
      if (
        v.ok &&
        v.step.done &&
        v.step.outcome === 'success' &&
        !completionEvidenceMatches(v.step.evidence ?? '', meta, candidates, context, evidence)
      ) {
        // A bad quote is a grounding problem, not a malformed action: give it
        // its own budget and let the model keep working, with a hint it can copy.
        if (++badEvidence > 3) {
          await updateHud(tabId, {
            status: 'Failed',
            verification: 'could not ground the answer in the page it read',
            thought: history.join(' → ') || 'no page evidence matched the answer',
            thinking: false,
            showStop: false,
            working: false,
          }).catch(() => {});
          return {
            ok: false,
            outcome: 'failed',
            note: `the model answered but could not quote that answer from the page (${badEvidence} quotes rejected) — the page text it saw did not contain it`,
          };
        }
        const hint = [context.headings[0], context.text?.slice(0, 120), candidates[0]?.name]
          .filter(Boolean)
          .join(' | ');
        lastError =
          `Your last ${badEvidence} answers quoted text that is NOT on the page, so they were rejected. ` +
          `STOP answering. Take the next ACTION now (click / fill / navigate / scroll) toward the goal. ` +
          `Only answer when you can copy an exact quote from what you were shown` +
          `${hint ? `, for example: "${hint}"` : ''}.`;
        await updateHud(tabId, { thought: `correcting: ${lastError}`, thinking: true });
        // keep working: a rejected quote must not consume the malformed-JSON budget
        continue;
      } else if (v.ok) {
        decided = v.step;
        break;
      } else {
        lastError = v.error;
      }
      if (++invalid > 2) throw new Error(`model gave invalid actions (${lastError})`);
      await updateHud(tabId, { thought: `correcting: ${lastError}`, thinking: true });
    }

    if (decided.done) {
      const outcome = decided.outcome!;
      const success = outcome === 'success';
      const receipt = `${history.join(' → ')}${evidence.length ? ` · proven: ${evidence.join('; ')}` : ''} · ${fmt(thinkMs)} to decide`;
      await updateHud(tabId, {
        verification: `${success ? '✓' : outcome === 'blocked' ? 'Blocked:' : 'Failed:'} ${decided.reason}`,
        status: success ? 'Verified' : outcome === 'blocked' ? 'Blocked' : 'Failed',
        thought: history.length || evidence.length ? receipt : (decided.reason ?? 'done'),
        thinking: false,
        showStop: false,
        working: false,
      });
      return { ok: success, outcome, note: decided.reason! };
    }

    lastError = '';
    badEvidence = 0;
    const domPrint = [
      candidates.length,
      candidates
        .slice(0, 10)
        .map((c) => `${c.name}=${c.value ?? ''}=${c.checked ?? ''}=${c.selected ?? ''}`)
        .join('|'),
      (context.text ?? '').length,
      context.messages.length,
    ].join('~');
    const signature = JSON.stringify([decided.action, meta.url, meta.title, domPrint]);
    if (signature === lastSignature) noProgress++;
    else {
      lastSignature = signature;
      noProgress = 0;
    }
    if (noProgress >= NO_PROGRESS_LIMIT) {
      await updateHud(tabId, {
        status: 'Failed',
        verification: 'no progress — the page did not change after repeating that action',
        thought: history.join(' → '),
        thinking: false,
        showStop: false,
        working: false,
      }).catch(() => {});
      return {
        ok: false,
        outcome: 'failed',
        note: `no progress: repeated the same action ${noProgress + 1}x and the page never changed`,
      };
    }
    const tAct = Date.now();
    try {
      await execAction(tabId, decided, shortlist, signal, history, evidence, tag);
      phase = `scan ${fmt(scanMs)} · think ${fmt(thinkMs)} · act ${fmt(Date.now() - tAct)}`;
    } catch (e) {
      // a stale target or transient miss must NOT kill the command —
      // re-observe and decide again (bounded), feeding the model the reason
      if ((e as Error).name === 'AbortError' || signal.aborted) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      if (++actFailures > MAX_ACT_FAILURES) throw new Error(`action kept failing: ${msg}`);
      lastError = `action failed: ${msg}`;
      phase = `scan ${fmt(scanMs)} · think ${fmt(thinkMs)} · act failed`;
      await updateHud(tabId, {
        thought: `page changed while acting (${msg}) — re-checking…`,
        thinking: true,
      });
    }
    // loop: fresh observation becomes the verdict on what just happened
  }

  await updateHud(tabId, {
    status: 'Failed',
    verification: `stopped after ${MAX_STEPS} steps`,
    thought: history.join(' → '),
    thinking: false,
    showStop: false,
    working: false,
  });
  return {
    ok: false,
    outcome: 'failed',
    note: `stopped after ${MAX_STEPS} steps: ${history.join(' → ') || 'no action taken'}`,
  };
}

/**
 * Compound-task chain. Splits "open youtube, search Interstellar, play the
 * first vid" into sequential runGoal calls on the same tab — each with its
 * own verdict. Stops at the first failure and names it; later tasks never
 * run on a broken earlier one.
 */
export async function runChain(goal: string, tabId: number, signal: AbortSignal): Promise<void> {
  const tasks = splitGoal(goal);
  if (tasks.length < 2) {
    await runGoal(goal, tabId, signal);
    return;
  }
  const notes: string[] = [];
  for (let i = 0; i < tasks.length; i++) {
    throwIfAborted(signal);
    const sub = tasks[i];
    await updateHud(tabId, {
      transcript: i === 0 ? goal : undefined,
      isFinal: true,
      status: `Task ${i + 1}/${tasks.length} — ${sub.slice(0, 60)}`,
      thought: i === 0 ? 'breaking the job into steps…' : `previous: ${notes[i - 1]}`,
      thinking: true,
    });
    let r: TaskResult;
    try {
      r = await runGoal(sub, tabId, signal);
    } catch (e) {
      if ((e as Error).name === 'AbortError' || signal.aborted) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      await updateHud(tabId, {
        status: 'Failed',
        verification: `Failed at task ${i + 1}/${tasks.length} ("${sub}"): ${msg}`,
        thought: `stopped — ${msg}`.slice(0, 160),
        thinking: false,
        showStop: false,
        working: false,
      });
      return;
    }
    if (!r.ok) {
      const status = r.outcome === 'blocked' ? 'Blocked' : 'Failed';
      await updateHud(tabId, {
        status,
        verification: `${status} at task ${i + 1}/${tasks.length} ("${sub}"): ${r.note}`,
        thought: 'stopped — later tasks skipped',
        thinking: false,
        showStop: false,
        working: false,
      });
      return;
    }
    notes.push(r.note);
  }
  const receipt = notes.join(' · ');
  await updateHud(tabId, {
    verification: `✓ ${tasks.length}/${tasks.length} — ${receipt}`,
    status: 'Verified',
    thought: receipt,
    thinking: false,
    showStop: false,
    working: false,
  });
}

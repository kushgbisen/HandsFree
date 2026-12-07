import PQueue from 'p-queue';
import type { Page } from 'playwright';
import { getPage } from '../browser/launch.js';
import { observePage, type Observation, type Candidate } from '../browser/observe.js';
import { executeAction, type Receipt } from '../browser/actions.js';
import type { HudUpdate } from '../browser/hud.js';
import { plan, ModelOutputError, basicDecision, type Decision, type Action } from './planner.js';
import { hasLLM } from './llm.js';
import { blocker, evidenceExists, verifyLocal } from './verifier.js';
import { directTarget, splitGoal, loginGoal, resolveUrl } from './tasks.js';
import { getCredential } from './credentials.js';
import { loginFlow } from '../browser/login.js';

export const queue: PQueue = new PQueue({ concurrency: 1 });
export type Timings = {
  observeMs: number;
  modelMs: number;
  actMs: number;
  settleMs: number;
  totalMs: number;
  modelCalls: number;
};
export type GoalResult = {
  success: boolean;
  outcome: 'success' | 'blocked' | 'failed';
  reason: string;
  url: string;
  receipts: Receipt[];
  evidence: string[];
  timings: Timings;
  tasks?: Array<{ goal: string; outcome: GoalResult['outcome']; reason: string }>;
};
export type Decider = typeof plan;
export type TraceEntry =
  | { kind: 'goal'; goal: string; tasks: string[] }
  | {
      kind: 'observe';
      step: number;
      url: string;
      title: string;
      text: string;
      alerts: string[];
      candidates: Candidate[];
    }
  | { kind: 'plan'; step: number; decision: Decision }
  | { kind: 'act'; step: number; action: Action; receipt: Receipt }
  | { kind: 'finish'; outcome: GoalResult['outcome']; reason: string; evidence: string[] };
type Options = {
  page?: Page;
  decide?: Decider;
  onUpdate?: (update: HudUpdate) => Promise<void> | void;
  onTrace?: (entry: TraceEntry) => void;
  context?: string[];
};

function fingerprint(observation: Observation): string {
  return JSON.stringify([
    observation.url,
    observation.title,
    observation.text,
    observation.candidates.map(({ name, value, checked, selected }) => [
      name,
      value,
      checked,
      selected,
    ]),
  ]);
}

/** One small decision per useful step. Tools and local finish checks do the mechanics. */
export async function runGoal(
  goal: string,
  userSignal: AbortSignal,
  options: Options = {},
): Promise<GoalResult> {
  const started = performance.now();
  const signal = AbortSignal.any([userSignal, AbortSignal.timeout(60000)]);
  const timings: Timings = {
    observeMs: 0,
    modelMs: 0,
    actMs: 0,
    settleMs: 0,
    totalMs: 0,
    modelCalls: 0,
  };
  const receipts: Receipt[] = [];
  const history: string[] = [...(options.context ?? [])];
  const emit = async (update: HudUpdate) => {
    await options.onUpdate?.({
      ...update,
      timings: { ...timings, totalMs: Math.round(performance.now() - started) },
    });
  };
  const pageNow = () => options.page ?? getPage();
  const scan = async (step = 0): Promise<Observation> => {
    signal.throwIfAborted();
    const start = performance.now();
    const observation = await observePage(pageNow(), signal);
    timings.observeMs += Math.round(performance.now() - start);
    options.onTrace?.({
      kind: 'observe',
      step,
      url: observation.url,
      title: observation.title,
      text: observation.text,
      alerts: observation.alerts,
      candidates: observation.candidates,
    });
    return observation;
  };
  const execute = async (action: Action, observation: Observation): Promise<Receipt> => {
    const start = performance.now();
    try {
      const receipt = await executeAction(pageNow(), action, observation, signal);
      timings.actMs += receipt.actMs;
      timings.settleMs += receipt.settleMs;
      return receipt;
    } catch (error) {
      timings.actMs += Math.round(performance.now() - start);
      throw error;
    }
  };
  const trace = (entry: TraceEntry) => options.onTrace?.(entry);
  const finish = async (
    outcome: GoalResult['outcome'],
    reason: string,
    evidence: string[] = [],
  ): Promise<GoalResult> => {
    timings.totalMs = Math.round(performance.now() - started);
    await emit({
      status: outcome === 'success' ? 'Verified' : outcome === 'blocked' ? 'Blocked' : 'Failed',
      verification: `${outcome === 'success' ? '✓' : outcome === 'blocked' ? 'Blocked:' : 'Failed:'} ${reason}`,
      showStop: false,
    });
    trace({ kind: 'finish', outcome, reason, evidence });
    console.log(`[goal] ${outcome}: ${reason} | ${JSON.stringify(timings)}`);
    return {
      success: outcome === 'success',
      outcome,
      reason,
      url: pageNow().url(),
      receipts,
      evidence,
      timings,
    };
  };
  try {
    signal.throwIfAborted();
    await emit({
      transcript: goal,
      status: 'Observing',
      plan: '',
      verification: '',
      showStop: true,
    });
    const target = directTarget(goal);
    if (target) {
      await emit({ status: 'Opening website', plan: target });
      const before: Observation = {
        url: pageNow().url(),
        title: '',
        text: '',
        alerts: [],
        candidates: [],
        revision: 0,
      };
      const receipt = await execute({ tool: 'navigate', target }, before);
      receipts.push(receipt);
      const after = await scan(0);
      const blocked = blocker(after);
      if (blocked) return finish('blocked', blocked);
      if (
        new URL(after.url).hostname.replace(/^www\./, '') ===
        new URL(target).hostname.replace(/^www\./, '')
      )
        return finish('success', `Opened ${after.url}`, [after.url]);
      history.push(`Requested ${target}; landed on ${after.url}. Check the redirect.`);
    }
    const loginSite = loginGoal(goal);
    if (loginSite) {
      const credential = getCredential(loginSite);
      if (!credential)
        return finish(
          'blocked',
          `No saved login for "${loginSite}". Say: save login <site> <username> <password>`,
        );
      const loginUrl = resolveUrl(loginSite);
      if (!loginUrl)
        return finish('blocked', `Unknown site "${loginSite}" — add site ${loginSite} <url> first`);
      await emit({ status: 'Logging in', plan: loginUrl });
      const loginResult = await loginFlow(
        pageNow(),
        { url: loginUrl, username: credential.username, password: credential.password },
        signal,
      );
      return finish(
        loginResult.success ? 'success' : 'blocked',
        loginResult.reason,
        loginResult.success ? ['Logged in'] : [],
      );
    }
    let observation = await scan(0);
    let lastError = '';
    let previousNoChange = '';
    let failures = 0;
    let badCompletions = 0;
    for (let step = 0; step < 8; step++) {
      signal.throwIfAborted();
      const blocked = blocker(observation);
      if (blocked) return finish('blocked', blocked);
      await emit({
        status: `Planning step ${step + 1}`,
        plan: `${observation.candidates.length} observed controls`,
      });
      let decision: Decision | undefined;
      for (let correction = 0; correction < 2; correction++) {
        const modelStart = performance.now();
        if (options.decide || hasLLM()) timings.modelCalls++;
        try {
          decision = await (options.decide ?? plan)(goal, observation, history, signal, lastError);
          break;
        } catch (error) {
          if (!(error instanceof ModelOutputError) || correction === 1) throw error;
          lastError = error.message;
        } finally {
          timings.modelMs += Math.round(performance.now() - modelStart);
        }
      }
      signal.throwIfAborted();
      if (!decision && !options.decide) {
        decision = basicDecision(goal, observation.candidates);
        lastError = 'Model kept returning invalid JSON; used the deterministic fallback.';
      }
      if (!decision) throw new Error('No executable decision');
      trace({ kind: 'plan', step: step + 1, decision });
      if ('done' in decision) {
        if (decision.outcome !== 'success') return finish(decision.outcome, decision.reason);
        observation = await scan(step + 1);
        if (evidenceExists(decision.evidence ?? '', observation, receipts))
          return finish('success', decision.reason, [decision.evidence!]);
        if (++badCompletions > 1)
          return finish('failed', 'Model repeatedly claimed completion without observed evidence');
        lastError =
          'Completion evidence was not found. Continue toward the goal or report blocked/failed.';
        history.push(lastError);
        continue;
      }
      const actions = 'action' in decision ? [decision.action] : decision.actions;
      const targets = actions.map((action) =>
        'id' in action ? observation.candidates.find((c) => c.id === action.id) : undefined,
      );
      const key = JSON.stringify([
        actions.map((action, index) => ({
          ...action,
          ...('id' in action ? { id: targets[index]?.name } : {}),
        })),
        fingerprint(observation),
      ]);
      if (key === previousNoChange)
        return finish('failed', 'Repeated action made no progress; try rephrasing or take over');
      try {
        let receipt: Receipt | undefined;
        for (let index = 0; index < actions.length; index++) {
          signal.throwIfAborted();
          const action = actions[index];
          await emit({
            status: 'Acting',
            plan: `${action.tool} ${targets[index]?.name ?? ('target' in action ? action.target : '')}`,
          });
          receipt = await execute(action, observation);
          receipts.push(receipt);
          history.push(JSON.stringify(receipt));
          trace({ kind: 'act', step: step + 1, action, receipt });
          // Only stable fills share a snapshot; page-changing interactions end the batch.
          if (action.tool !== 'fill' || action.submit) break;
        }
        if (!receipt) throw new Error('Empty action batch');
        failures = 0;
        badCompletions = 0;
        const after = await scan(step + 1);
        const blockedAfter = blocker(after);
        if (blockedAfter) return finish('blocked', blockedAfter);
        const verified = verifyLocal(goal, after, receipt);
        if (verified) return finish('success', verified, [verified]);
        previousNoChange =
          receipt.changed === false && fingerprint(after) === fingerprint(observation) ? key : '';
        lastError =
          receipt.submitAttempted && !receipt.changed
            ? 'Submit had no observed effect. Check validation or use the submit button.'
            : '';
        observation = after;
      } catch (error) {
        signal.throwIfAborted();
        lastError = error instanceof Error ? error.message : String(error);
        history.push(`Action failed: ${lastError}`);
        if (++failures > 2) return finish('failed', `Action kept failing: ${lastError}`);
        await emit({ status: 'Recovering', plan: lastError });
        observation = await scan(step + 1);
      }
    }
    return finish('failed', 'Stopped after eight steps without verified completion');
  } catch (error) {
    if (userSignal.aborted) throw new DOMException('Aborted', 'AbortError');
    return finish(
      'failed',
      signal.aborted
        ? 'Task exceeded its time budget'
        : error instanceof Error
          ? error.message
          : String(error),
    );
  }
}

export async function runChain(
  goal: string,
  signal: AbortSignal,
  options: Options = {},
): Promise<GoalResult> {
  const tasks = splitGoal(goal);
  options.onTrace?.({ kind: 'goal', goal, tasks });
  const results: GoalResult[] = [];
  for (let index = 0; index < tasks.length; index++) {
    signal.throwIfAborted();
    await options.onUpdate?.({
      taskIndex: index + 1,
      taskCount: tasks.length,
      status: `Task ${index + 1}/${tasks.length}`,
      transcript: goal,
    });
    const context = results.map(
      (r, previous) => `Previous task: ${tasks[previous]} → ${r.reason} at ${r.url}`,
    );
    const result = await runGoal(tasks[index], signal, { ...options, context });
    results.push(result);
    if (!result.success) break;
  }
  const last = results.at(-1)!;
  const summaries = results.map((r, index) => ({
    goal: tasks[index],
    outcome: r.outcome,
    reason: r.reason,
  }));
  const timings = results.reduce(
    (sum, r) => ({
      observeMs: sum.observeMs + r.timings.observeMs,
      modelMs: sum.modelMs + r.timings.modelMs,
      actMs: sum.actMs + r.timings.actMs,
      settleMs: sum.settleMs + r.timings.settleMs,
      totalMs: sum.totalMs + r.timings.totalMs,
      modelCalls: sum.modelCalls + r.timings.modelCalls,
    }),
    { observeMs: 0, modelMs: 0, actMs: 0, settleMs: 0, totalMs: 0, modelCalls: 0 },
  );
  const reason = last.success
    ? summaries.map((t) => t.reason).join(' · ')
    : `Task ${results.length}/${tasks.length}: ${last.reason}`;
  await options.onUpdate?.({
    status: last.success ? 'Verified' : last.outcome === 'blocked' ? 'Blocked' : 'Failed',
    verification: `${last.success ? '✓' : last.outcome === 'blocked' ? 'Blocked:' : 'Failed:'} ${reason}`,
    timings,
    showStop: false,
  });
  return {
    ...last,
    reason,
    tasks: summaries,
    timings,
    receipts: results.flatMap((r) => r.receipts),
    evidence: results.flatMap((r) => r.evidence),
  };
}

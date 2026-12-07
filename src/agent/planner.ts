import { z } from 'zod';
import type { Candidate, Observation } from '../browser/observe.js';
import { callLLM, hasLLM } from './llm.js';
import { memoryBlock } from './memory.js';

const id = z.number().int().nonnegative();
export const ActionSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('click'), id }),
  z.object({
    tool: z.literal('fill'),
    id,
    value: z.string().max(1000),
    submit: z.boolean().optional(),
  }),
  z.object({ tool: z.literal('pressEnter'), id }),
  z.object({ tool: z.literal('navigate'), target: z.string().url() }),
  z.object({ tool: z.literal('scroll'), direction: z.enum(['up', 'down']).optional() }),
]);
export type Action = z.infer<typeof ActionSchema>;
const DecisionSchema = z.union([
  z.object({ action: ActionSchema }),
  z.object({ actions: z.array(ActionSchema).min(1).max(4) }),
  z.object({
    done: z.literal(true),
    outcome: z.enum(['success', 'blocked', 'failed']),
    reason: z.string().min(1).max(300),
    evidence: z.string().max(300).optional(),
  }),
]);
export type Decision = z.infer<typeof DecisionSchema>;
export class ModelOutputError extends Error {}

const SYSTEM = `You control a browser toward ONE goal. Choose the next useful action from the current page.
Reply ONLY short JSON. Action: {"action":{"tool":"click|fill|pressEnter|navigate|scroll","id":<observed id>,"value":"<fill text>","submit":true,"target":"<HTTP URL>","direction":"up|down"}}. Include only fields the chosen tool needs.
For several fields on the SAME current page, use {"actions":[<up to 4 actions>]}: fill each field, then click its submit button if requested. Fill already focuses the field. End the batch at a click, submit, scroll or navigation; new-page controls need a fresh observation.
Batch example: {"actions":[{"tool":"fill","id":1,"value":"Alice"},{"tool":"fill","id":2,"value":"alice@example.com"},{"tool":"click","id":3}]}. Each batch item is a tool object.
Use fill with submit:true for a search: the harness types, submits, waits, and checks the results. Use submit:false for fields that should only be filled. Selects accept listed option values or labels.
Use ONLY observed ids. Names, values, link destinations, and original page order are supplied. "First result" means the first relevant result link, not a navigation link. Never invent future-page controls.
Completion: {"done":true,"outcome":"success|blocked|failed","reason":"<brief>","evidence":"<exact completion quote from current page or confirmed receipts>"}. Success needs real evidence of the ORIGINAL goal; an interaction alone does not prove completion. Login/captcha preventing the goal is blocked.
Read the latest page and action receipts, recover from errors, and do not repeat an action that already worked. No explanations, markdown, or long reasoning.`;

/** Find the first balanced {...} object in the model reply (tolerates markdown and prose). */
function extractJsonObject(text: string): any {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < cleaned.length; j++) {
      const ch = cleaned[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(cleaned.slice(i, j + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

export function parseDecision(text: string, candidates: Candidate[]): Decision {
  try {
    const raw = extractJsonObject(text);
    if (raw === null || typeof raw !== 'object')
      throw new Error('reply does not contain a JSON object');
    // Small models often wrap each batch item in the single-action envelope.
    if (Array.isArray(raw.actions))
      raw.actions = raw.actions.map((entry: { action?: object }) => entry?.action ?? entry);
    const rawActions = raw.actions ?? (raw.action ? [raw.action] : []);
    if (Array.isArray(rawActions))
      for (const action of rawActions) {
        if (action.id === undefined && action.index !== undefined) action.id = action.index;
      }
    const decision = DecisionSchema.parse(raw);
    const actions =
      'action' in decision ? [decision.action] : 'actions' in decision ? decision.actions : [];
    for (const action of actions) {
      if ('id' in action && !candidates.some((c) => c.id === action.id))
        throw new Error('id is not in the current observation');
    }
    if ('done' in decision && decision.outcome === 'success' && !decision.evidence?.trim())
      throw new Error('success requires an exact evidence quote');
    return decision;
  } catch (error) {
    throw new ModelOutputError(
      `Invalid decision: ${error instanceof Error ? error.message.slice(0, 180) : 'reply with the required JSON'}`,
    );
  }
}

export function shortlist(goal: string, candidates: Candidate[], context = ''): Candidate[] {
  const words = (goal + ' ' + context)
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 2 && !['the', 'for', 'with', 'click', 'open', 'please'].includes(w));
  return candidates
    .map((c) => ({
      c,
      score:
        (c.main ? 2 : 0) +
        (/(search|fill|type|write)/i.test(goal) && c.method === 'fill' ? 4 : 0) +
        (/^(?:open|visit|go to|click|play|watch|read)\b/i.test(goal) && c.href
          ? 4 + (c.name.length > 18 ? 2 : 0)
          : 0) +
        words.reduce((n, w) => n + (c.name.toLowerCase().includes(w) ? 3 : 0), 0),
    }))
    .sort((a, b) => b.score - a.score || a.c.order - b.c.order)
    .slice(0, 24)
    .map(({ c }) => c);
}

export async function plan(
  goal: string,
  observation: Observation,
  history: string[],
  signal: AbortSignal,
  lastError = '',
): Promise<Decision> {
  const candidates = shortlist(goal, observation.candidates, history.slice(-2).join(' '));
  if (!hasLLM()) return basicDecision(goal, candidates);
  const memory = memoryBlock();
  const user = JSON.stringify({
    goal,
    page: {
      url: observation.url,
      title: observation.title,
      text: observation.text,
      alerts: observation.alerts,
    },
    ...(memory ? { memory } : {}),
    history: history.slice(-8),
    error: lastError || undefined,
    controls: candidates.map(
      ({ id, role, name, value, href, order, checked, selected, options }) => ({
        id,
        role,
        name,
        value,
        href,
        order,
        checked,
        selected,
        options,
      }),
    ),
  });
  return parseDecision(await callLLM(SYSTEM, user, signal), candidates);
}

export function basicDecision(goal: string, candidates: Candidate[]): Decision {
  const search = goal.match(/^(?:search(?: for)?|look up|google)\s+(.+)$/i);
  if (search) {
    const target = candidates.find(
      (c) => c.role === 'searchbox' || (c.method === 'fill' && /search/i.test(c.name)),
    );
    if (target)
      return {
        action: {
          tool: 'fill',
          id: target.id,
          value: search[1].replace(/^"|"$/g, ''),
          submit: true,
        },
      };
  }
  const fill = goal.match(/^(?:fill|type(?: into)?)\s+(.+?)\s+with\s+(.+)$/i);
  const click = goal.match(/^(?:click|tap|press)(?: on)?\s+(.+)$/i);
  const name = fill?.[1] ?? click?.[1];
  const target = name
    ? candidates.find((c) => c.name.toLowerCase().includes(name.toLowerCase()))
    : undefined;
  if (target && fill)
    return { action: { tool: 'fill', id: target.id, value: fill[2].replace(/^"|"$/g, '') } };
  if (target && click) return { action: { tool: 'click', id: target.id } };
  if (/^scroll\b/i.test(goal))
    return { action: { tool: 'scroll', direction: /\bup\b/i.test(goal) ? 'up' : 'down' } };
  return {
    done: true,
    outcome: 'blocked',
    reason: 'Set a Gemini key for this goal, or use an explicit click/fill/search command',
  };
}

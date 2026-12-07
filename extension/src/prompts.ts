/**
 * The model's contract. One system prompt, one validated step shape.
 * Everything the model may do is enumerated here — anything else is rejected
 * by validateStep before it can execute.
 */

export const ACTOR_SYSTEM = `You are HandsFree, a browser-control agent. You get ONE goal and act step by step on the live page.
Each turn you receive the page controls (pre-ranked, best first) plus what you already did.
For a next action reply ONLY JSON: {"thought":"<brief>","action":{"tool":"click|fill|navigate|pressEnter|scroll","index":<id>,"value":"<for fill>","target":"<full https URL for navigate>"}}
To finish reply: {"thought":"<brief>","done":true,"outcome":"success|blocked|failed","reason":"<brief>","evidence":"<exact quote from the current page or confirmed values; required for success>"}
Rules:
- Controls are listed in PAGE ORDER and the index IS that order. "first"/"top"/"1st" means the smallest index that plausibly matches the goal (e.g. "the first email" = the first row-like control in the inbox list); "last" means the largest. Never pick a later row when the user asked for the first.
- Choose ONLY listed indices. Never invent targets.
- click and pressEnter need index. fill needs index plus the exact value text.
- Controls have stable names plus separate values/states. For a select, fill with a listed option value or label. order is the original page order, not the ranked order.
- navigate needs a full https URL — use one you know, else a Google search URL (https://www.google.com/search?q=...).
- SEARCH: fill the search box with {"submit":true} — the harness presses Enter for you, in the SAME step. Do not spend a separate pressEnter step on a search.
- Reply/comment boxes: fill the box, then click its Send/Reply/Comment button in a later step.
- For "tell me / what is / who sent" goals there is nothing to click: finish with done+success and quote the exact words from the page text you were shown (copy them, never paraphrase).
- If nothing relevant is visible, use scroll to see more.
- You may be given the page's readable text and headings. Use them to answer questions about content and to choose a row by what it says; still act only on listed indices.
- A login wall or captcha preventing the goal means outcome=blocked, never success. Fix field validation with fill when possible.
- success means the ORIGINAL goal is achieved, supported by an exact evidence quote. A click or keyboard event being dispatched is not proof of goal completion.
- If an action failed, use the error and fresh observation to recover, or finish with outcome=failed.
- Keep thought and reason to one sentence each.
- For a question goal ("which/what/who/how much…"), reason MUST BE the answer itself, containing the concrete value (title, price, name, number). Never write "the answer was identified" or describe what you did — state the answer.
- History shows what you already did — never repeat an action that already worked.`;

export type NormAction =
  | { tool: 'click'; index: number }
  | { tool: 'pressEnter'; index: number }
  | { tool: 'fill'; index: number; value: string; submit?: boolean }
  | { tool: 'navigate'; target: string }
  | { tool: 'scroll' };

export type NormStep = {
  thought: string;
  done: boolean;
  outcome?: 'success' | 'blocked' | 'failed';
  reason?: string;
  evidence?: string;
  action?: NormAction;
};

const TOOLS = ['click', 'fill', 'navigate', 'pressEnter', 'scroll'];

/**
 * Tolerant parse: raw JSON → fenced ```json blocks → first{…} slice.
 * Returns null when nothing parseable exists, so the loop can feed the model
 * a precise correction instead of burning a second blind request.
 */
export function extractJson(text: string): unknown {
  let t = (text ?? '').trim();
  if (!t) return null;
  if (t.startsWith('```'))
    t = t
      .replace(/^```[a-zA-Z]*\s*/, '')
      .replace(/```\s*$/, '')
      .trim();
  try {
    return JSON.parse(t);
  } catch {
    /* fall through to slice */
  }
  const s = t.indexOf('{');
  const e = t.lastIndexOf('}');
  if (s >= 0 && e > s) {
    try {
      return JSON.parse(t.slice(s, e + 1));
    } catch {
      return null;
    }
  }
  return null;
}

function bad(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

/** Executor-side guarantee: unexecutable model output never runs. */
export function validateStep(
  raw: any,
  count: number,
): { ok: true; step: NormStep } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return bad('not an object');
  const thought = typeof raw.thought === 'string' ? raw.thought.slice(0, 200) : '';
  if (raw.done === true) {
    if (!['success', 'blocked', 'failed'].includes(raw.outcome))
      return bad('done needs outcome: success, blocked, or failed');
    if (typeof raw.reason !== 'string' || !raw.reason.trim()) return bad('done needs a reason');
    if (raw.outcome === 'success' && (typeof raw.evidence !== 'string' || !raw.evidence.trim()))
      return bad('success needs an exact evidence quote from the current observation');
    return {
      ok: true,
      step: {
        thought,
        done: true,
        outcome: raw.outcome,
        reason: raw.reason.slice(0, 200),
        evidence: typeof raw.evidence === 'string' ? raw.evidence.slice(0, 200) : undefined,
      },
    };
  }
  const a = raw.action;
  if (!a || typeof a !== 'object') return bad('missing action (and done is not true)');
  if (!TOOLS.includes(a.tool)) return bad(`unknown tool ${JSON.stringify(a.tool)}`);
  if (a.tool === 'click' || a.tool === 'pressEnter') {
    if (!Number.isInteger(a.index) || a.index < 0 || a.index >= count)
      return bad(`index ${JSON.stringify(a.index)} out of range 0-${count - 1}`);
    return { ok: true, step: { thought, done: false, action: { tool: a.tool, index: a.index } } };
  }
  if (a.tool === 'fill') {
    if (!Number.isInteger(a.index) || a.index < 0 || a.index >= count)
      return bad(`index ${JSON.stringify(a.index)} out of range 0-${count - 1}`);
    if (typeof a.value !== 'string' || !a.value.trim()) return bad('fill needs a non-empty value');
    return {
      ok: true,
      step: {
        thought,
        done: false,
        action: {
          tool: 'fill',
          index: a.index,
          value: a.value.slice(0, 500),
          ...(a.submit === true ? { submit: true } : {}),
        },
      },
    };
  }
  if (a.tool === 'navigate') {
    if (typeof a.target !== 'string' || !a.target.trim()) return bad('navigate needs a target');
    return {
      ok: true,
      step: {
        thought,
        done: false,
        action: { tool: 'navigate', target: a.target.trim().slice(0, 300) },
      },
    };
  }
  return { ok: true, step: { thought, done: false, action: { tool: 'scroll' } } };
}

import type { Page } from 'playwright';
import { observePage, type Observation, type Candidate } from './observe.js';
import { executeAction } from './actions.js';
import { blocker } from '../agent/verifier.js';

/**
 * Deterministic login flow — no LLM sees the password. Navigates, fills the
 * username + password fields, clicks the login/submit button, and verifies the
 * result. Handles the common cases; 2FA/captcha are reported as blocked.
 */

export type LoginInput = { url: string; username: string; password: string };
export type LoginResult = { success: boolean; reason: string };

const USER_RE = /user|email|login|account|id|name/i;
const SUBMIT_RE = /log\s?in|sign\s?in|submit|continue|enter|next|access/i;
const SUCCESS_RE = /logged\s?in|log\s?out|secure area|welcome|dashboard|signed\s?in|account/i;

export async function loginFlow(
  page: Page,
  input: LoginInput,
  signal: AbortSignal,
): Promise<LoginResult> {
  const blank: Observation = {
    url: page.url(),
    title: '',
    text: '',
    alerts: [],
    candidates: [],
    revision: 0,
  };
  await executeAction(page, { tool: 'navigate', target: input.url }, blank, signal);
  let obs = await observePage(page, signal);
  // Site roots often link to the form — try the common /login path once.
  if (!obs.candidates.some((c) => c.sensitive && c.method === 'fill')) {
    const origin = new URL(input.url).origin;
    await executeAction(page, { tool: 'navigate', target: `${origin}/login` }, obs, signal);
    obs = await observePage(page, signal);
  }
  const wall = blocker(obs);
  if (wall) return { success: false, reason: `Login blocked: ${wall}` };

  const textbox = (c: Candidate) => c.method === 'fill' && !c.sensitive;
  const username =
    obs.candidates.find((c) => textbox(c) && USER_RE.test(c.name)) ?? obs.candidates.find(textbox);
  const password = obs.candidates.find((c) => c.sensitive && c.method === 'fill');
  if (!username) return { success: false, reason: 'Could not find a username/email field' };
  if (!password) return { success: false, reason: 'Could not find a password field' };

  await executeAction(page, { tool: 'fill', id: username.id, value: input.username }, obs, signal);
  obs = await observePage(page, signal);

  const passwordNow = obs.candidates.find((c) => c.sensitive && c.method === 'fill');
  if (!passwordNow) return { success: false, reason: 'Password field disappeared after username' };
  await executeAction(
    page,
    { tool: 'fill', id: passwordNow.id, value: input.password },
    obs,
    signal,
  );
  obs = await observePage(page, signal);

  const submit =
    obs.candidates.find((c) => c.method === 'click' && SUBMIT_RE.test(c.name)) ??
    obs.candidates.find((c) => c.method === 'click');
  if (!submit) return { success: false, reason: 'Could not find a login/submit button' };
  await executeAction(page, { tool: 'click', id: submit.id }, obs, signal);

  const after = await observePage(page, signal);
  const wallAfter = blocker(after);
  if (wallAfter) return { success: false, reason: `Login blocked: ${wallAfter}` };

  const successText = SUCCESS_RE.test(after.text) || SUCCESS_RE.test(after.title);
  const stillLoginForm = after.candidates.some((c) => c.sensitive && c.method === 'fill');
  const urlChanged = after.url !== input.url;
  if (successText || (urlChanged && !stillLoginForm)) return { success: true, reason: 'Logged in' };
  return {
    success: false,
    reason: 'Submitted, but login did not succeed — check credentials or 2FA',
  };
}

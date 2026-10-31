import type { Page } from 'playwright';
import type { Action } from '../agent/planner.js';
import { waitForUsablePage, type Observation } from './observe.js';

export type Receipt = {
  tool: Action['tool'];
  target?: string;
  value?: string;
  valueMatches?: boolean;
  submitAttempted?: boolean;
  href?: string;
  url?: string;
  fromUrl?: string;
  changed?: boolean;
  observeMs?: number;
  actMs: number;
  settleMs: number;
};

function check(signal: AbortSignal): void {
  signal.throwIfAborted();
}

/** Wait for a real page/state change rather than sleeping after every action. */
async function settle(page: Page, before: Observation, signal: AbortSignal): Promise<boolean> {
  check(signal);
  const deadline = Date.now() + 1200;
  while (Date.now() < deadline) {
    try {
      await page.waitForFunction(
        ({ url, title, revision }) => {
          const state = window as unknown as { __hfRevision?: number };
          return (
            !!document.body &&
            (location.href !== url ||
              document.title !== title ||
              (state.__hfRevision ?? 0) > revision)
          );
        },
        before,
        { timeout: 250, polling: 50 },
      );
      check(signal);
      await waitForUsablePage(page, signal);
      return true;
    } catch (error) {
      check(signal);
      if ((error as Error).name !== 'TimeoutError') throw error;
    }
  }
  return false;
}

export async function executeAction(
  page: Page,
  action: Action,
  observation: Observation,
  signal: AbortSignal,
): Promise<Receipt> {
  check(signal);
  const started = performance.now();
  const receipt: Receipt = { tool: action.tool, fromUrl: observation.url, actMs: 0, settleMs: 0 };
  let wait = false;
  let before = observation;
  if (action.tool === 'navigate') {
    const url = new URL(action.target);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Navigate needs an HTTP URL');
    const session = await page.context().newCDPSession(page);
    const stop = () => {
      void session.send('Page.stopLoading').catch(() => {});
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      check(signal);
      await page.goto(url.href, { waitUntil: 'commit', timeout: 15000 });
      await waitForUsablePage(page, signal);
    } catch (error) {
      check(signal);
      throw error;
    } finally {
      signal.removeEventListener('abort', stop);
      await session.detach().catch(() => {});
    }
    receipt.url = page.url();
    receipt.changed = receipt.url !== observation.url;
  } else if (action.tool === 'scroll') {
    receipt.changed = await page.evaluate((direction) => {
      const beforeY = scrollY;
      scrollBy({
        top: innerHeight * (direction === 'up' ? -0.8 : 0.8),
        behavior: 'instant' as ScrollBehavior,
      });
      return scrollY !== beforeY;
    }, action.direction ?? 'down');
  } else {
    const candidate = observation.candidates.find((c) => c.id === action.id);
    if (!candidate) throw new Error('Target was not observed; observe again');
    const locator = page.locator(candidate.selector);
    if ((await locator.count()) !== 1) throw new Error('Target disappeared; observe again');
    if (
      !(await locator.evaluate(
        (el, id) =>
          (window as unknown as { __hfTargets?: Map<number, Element> }).__hfTargets?.get(id) === el,
        candidate.id,
      ))
    )
      throw new Error('Target was replaced; observe again');
    if (!(await locator.isVisible()) || !(await locator.isEnabled()))
      throw new Error('Target is hidden or disabled');
    receipt.target = candidate.name;
    receipt.href = candidate.href;
    // Highlight alongside execution; no artificial thinking pause.
    await locator.evaluate((el) => {
      if (!document.getElementById('hf-highlight-style')) {
        const style = document.createElement('style');
        style.id = 'hf-highlight-style';
        style.textContent = '.hf-highlight{outline:3px solid #facc15!important;outline-offset:2px}';
        document.head.appendChild(style);
      }
      el.classList.add('hf-highlight');
      setTimeout(() => el.classList.remove('hf-highlight'), 500);
    });
    check(signal);
    if (action.tool === 'click') {
      await locator.click({ timeout: 1500, noWaitAfter: true });
      wait = true;
    } else if (action.tool === 'fill') {
      if (candidate.method !== 'fill') throw new Error('Fill requires a textbox or select');
      let expected = action.value;
      if (candidate.options) {
        const option =
          candidate.options.find((o) => o.value === expected) ??
          candidate.options.find((o) => o.label.toLowerCase() === expected.toLowerCase());
        if (!option) throw new Error('Select option not found; use a listed value or label');
        expected = option.value;
        await locator.selectOption(expected, { timeout: 1500 });
      } else await locator.fill(expected, { timeout: 1500 });
      check(signal);
      const actual = await locator.evaluate((el) =>
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement
          ? el.value
          : (el.textContent ?? ''),
      );
      if (actual !== expected) throw new Error('Requested value did not stick');
      receipt.valueMatches = true;
      receipt.value = candidate.sensitive ? '[redacted]' : expected;
      if (action.submit) {
        before = {
          ...observation,
          revision: await page.evaluate(
            () => (window as unknown as { __hfRevision?: number }).__hfRevision ?? 0,
          ),
        };
        await locator.press('Enter', { timeout: 1500, noWaitAfter: true });
        receipt.submitAttempted = true;
        wait = true;
      }
    } else {
      await locator.press('Enter', { timeout: 1500, noWaitAfter: true });
      receipt.submitAttempted = true;
      wait = true;
    }
  }
  check(signal);
  receipt.actMs = Math.round(performance.now() - started);
  if (wait) {
    const settling = performance.now();
    receipt.changed = await settle(page, before, signal);
    receipt.settleMs = Math.round(performance.now() - settling);
  }
  receipt.url = page.url();
  return receipt;
}

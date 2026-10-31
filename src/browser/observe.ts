import type { Page } from 'playwright';
import { getPage } from './launch.js';

export type Candidate = {
  id: number;
  selector: string;
  description: string;
  name: string;
  role: string;
  method: 'click' | 'fill';
  order: number;
  value?: string;
  href?: string;
  checked?: boolean;
  selected?: boolean;
  sensitive?: boolean;
  main?: boolean;
  options?: Array<{ label: string; value: string }>;
};

export type Observation = {
  url: string;
  title: string;
  text: string;
  alerts: string[];
  candidates: Candidate[];
  revision: number;
};

/** Wait for usable content, not every script/resource; short polls remain interruptible. */
export async function waitForUsablePage(page: Page, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try {
      await page.waitForFunction(
        () => {
          if (!document.body) return false;
          const hud = document.getElementById('hf-hud');
          const controls = document.getElementById('hf-controls');
          const text = document.body.innerText
            .replace(hud?.innerText ?? '', '')
            .replace(controls?.innerText ?? '', '')
            .trim();
          return (
            (document.readyState !== 'loading' && text.length > 0) ||
            text.length > 80 ||
            Array.from(
              document.querySelectorAll(
                'input,button,a[href],[role="button"],[role="textbox"],[contenteditable]',
              ),
            ).some((el) => {
              if (el.closest('#hf-hud, #hf-controls, #bar')) return false;
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            })
          );
        },
        undefined,
        { timeout: 250, polling: 50 },
      );
      signal?.throwIfAborted();
      return;
    } catch (error) {
      signal?.throwIfAborted();
      if ((error as Error).name !== 'TimeoutError') throw error;
    }
  }
  throw new Error('Page did not become usable within 15 seconds');
}

/** A local semantic DOM snapshot; never calls an AI provider. */
export async function observePage(
  page: Page = getPage(),
  signal?: AbortSignal,
): Promise<Observation> {
  await waitForUsablePage(page, signal);
  return page.evaluate(() => {
    const state = window as unknown as {
      __hfNextId?: number;
      __hfRevision?: number;
      __hfWatching?: boolean;
      __hfTargets?: Map<number, Element>;
    };
    // Object methods remain self-contained when tsx serializes this callback.
    const dom = {
      ownUi(el: Element): boolean {
        return !!el.closest('#hf-hud, #hf-controls, #bar');
      },
      visible(el: Element): boolean {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          style.opacity !== '0'
        );
      },
      roleOf(el: Element): string {
        const explicit = el.getAttribute('role')?.split(' ')[0];
        if (explicit) return explicit;
        if (el instanceof HTMLAnchorElement) return 'link';
        if (el instanceof HTMLSelectElement) return 'combobox';
        if (el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable)
          return 'textbox';
        if (el instanceof HTMLInputElement) {
          if (el.type === 'checkbox' || el.type === 'radio') return el.type;
          if (['submit', 'button', 'image'].includes(el.type)) return 'button';
          if (el.type === 'search') return 'searchbox';
          if (['text', 'email', 'password', 'tel', 'url', 'number'].includes(el.type))
            return 'textbox';
          return '';
        }
        return 'button';
      },
      nameOf(el: Element): string {
        const root = el.getRootNode() as Document | ShadowRoot;
        const by = el
          .getAttribute('aria-labelledby')
          ?.split(/\s+/)
          .map((id) => root.getElementById(id)?.textContent ?? '')
          .join(' ');
        const labels = (el as HTMLInputElement).labels;
        const label = labels?.length
          ? Array.from(labels)
              .map((l) => l.textContent)
              .join(' ')
          : '';
        const field = ['textbox', 'searchbox', 'combobox'].includes(dom.roleOf(el));
        return (
          by ||
          el.getAttribute('aria-label') ||
          label ||
          el.getAttribute('placeholder') ||
          el.getAttribute('data-placeholder') ||
          el.getAttribute('title') ||
          (!field ? el.textContent : '') ||
          (!field ? el.getAttribute('value') : '') ||
          dom.roleOf(el)
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 100);
      },
    };
    if (!state.__hfWatching && document.body) {
      state.__hfWatching = true;
      state.__hfRevision = 0;
      new MutationObserver((records) => {
        if (
          records.some((r) => {
            const el = r.target instanceof Element ? r.target : r.target.parentElement;
            return (
              el &&
              !dom.ownUi(el) &&
              r.attributeName !== 'data-hf-id' &&
              r.attributeName !== 'class'
            );
          })
        )
          state.__hfRevision = (state.__hfRevision ?? 0) + 1;
      }).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    }
    const all: Element[] = [];
    const tree = {
      walk(root: Document | ShadowRoot, depth: number): void {
        if (depth > 6 || all.length >= 600) return;
        for (const el of Array.from(root.querySelectorAll('*'))) {
          el.removeAttribute('data-hf-id');
          if (
            el.matches(
              'button, a[href], input, textarea, select, summary, [contenteditable], [role], [onclick]',
            )
          )
            all.push(el);
          if (all.length >= 600) break;
          if (el.shadowRoot) tree.walk(el.shadowRoot, depth + 1);
        }
      },
    };
    tree.walk(document, 0);
    state.__hfTargets = new Map();
    const roles = new Set([
      'button',
      'link',
      'textbox',
      'searchbox',
      'combobox',
      'checkbox',
      'radio',
      'switch',
      'tab',
      'option',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
    ]);
    const candidates: Candidate[] = all
      .filter(
        (el) =>
          !dom.ownUi(el) &&
          dom.visible(el) &&
          !el.matches(':disabled') &&
          el.getAttribute('aria-disabled') !== 'true' &&
          roles.has(dom.roleOf(el)),
      )
      .slice(0, 180)
      .map((el, order) => {
        const id = (state.__hfNextId = (state.__hfNextId ?? 0) + 1);
        el.setAttribute('data-hf-id', String(id));
        state.__hfTargets!.set(id, el);
        const role = dom.roleOf(el);
        const name = dom.nameOf(el);
        const fill = ['textbox', 'searchbox', 'combobox'].includes(role);
        const sensitive = el instanceof HTMLInputElement && el.type === 'password';
        const value =
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLSelectElement
            ? el.value
            : (el as HTMLElement).isContentEditable
              ? (el.textContent ?? '')
              : '';
        return {
          id,
          order,
          role,
          name,
          description: `${role} "${name}"`,
          selector: `[data-hf-id="${id}"]`,
          method: fill ? 'fill' : 'click',
          value: fill ? (sensitive ? '[redacted]' : value.slice(0, 160)) : undefined,
          sensitive: sensitive || undefined,
          href: el instanceof HTMLAnchorElement ? el.href : undefined,
          checked:
            el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)
              ? el.checked
              : el.hasAttribute('aria-checked')
                ? el.getAttribute('aria-checked') === 'true'
                : undefined,
          selected: el.hasAttribute('aria-selected')
            ? el.getAttribute('aria-selected') === 'true'
            : undefined,
          main: !!el.closest('main, [role="main"]'),
          options:
            el instanceof HTMLSelectElement
              ? Array.from(el.options)
                  .filter((o) => !o.matches(':disabled'))
                  .slice(0, 20)
                  .map((o) => ({ label: o.label, value: o.value }))
              : undefined,
        };
      });
    const root = (document.querySelector('main, [role="main"]') ?? document.body) as HTMLElement;
    let text = root?.innerText ?? '';
    for (const ui of Array.from(document.querySelectorAll('#hf-hud, #hf-controls')))
      text = text.replace((ui as HTMLElement).innerText, '');
    const alerts = Array.from(
      document.querySelectorAll('[role="alert"], [role="status"], [aria-live="assertive"]'),
    )
      .filter((el) => !dom.ownUi(el) && dom.visible(el))
      .map((el) => (el.textContent ?? '').trim().slice(0, 160))
      .filter(Boolean)
      .slice(0, 6);
    for (const el of all) {
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement
      ) {
        if (
          !dom.ownUi(el) &&
          dom.visible(el) &&
          el.willValidate &&
          !el.validity.valid &&
          alerts.length < 8
        )
          alerts.push(`${dom.nameOf(el)}: ${el.validationMessage}`);
      }
    }
    return {
      url: location.href,
      title: document.title,
      text: text.replace(/\s+/g, ' ').trim().slice(0, 2400),
      alerts,
      candidates,
      revision: state.__hfRevision ?? 0,
    };
  });
}

export async function observe(): Promise<Candidate[]> {
  return (await observePage()).candidates;
}

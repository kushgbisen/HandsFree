/**
 * Mechanical browser tools. Total functions: each succeeds or throws with a
 * clear error. No intent logic, no scoring, no guessing — the loop decides,
 * tools only execute.
 */

export type Candidate = {
  id: number;
  selector: string;
  description: string;
  method?: string;
  role?: string;
  name?: string;
  value?: string;
  href?: string;
  order?: number;
  checked?: boolean;
  selected?: boolean;
  sensitive?: boolean;
  options?: Array<{ label: string; value: string }>;
};

export type PageContext = { headings: string[]; messages: string[]; text?: string };
export type Observation = { candidates: Candidate[]; context: PageContext };
export type ToolReceipt = {
  ok: true;
  tool: 'click' | 'fill' | 'pressEnter' | 'scroll';
  targetId?: number;
  valueMatches?: boolean;
  changed?: boolean;
  checked?: boolean;
  selected?: boolean;
  submission?: 'form' | 'keyboard';
};

async function requestTool(tabId: number, message: object): Promise<ToolReceipt> {
  const res = await chrome.tabs.sendMessage(tabId, message);
  const expected =
    (message as { type: string; tool?: string }).tool ?? (message as { type: string }).type;
  if (!res || res.ok !== true || res.tool !== expected) {
    throw new Error(res?.error || 'page did not acknowledge the action; observe again');
  }
  return res as ToolReceipt;
}

export async function getTabMeta(tabId: number): Promise<{ url: string; title: string }> {
  const tab = await chrome.tabs.get(tabId);
  return { url: tab.url ?? '', title: (tab.title ?? '').slice(0, 80) };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Observe with retries: right after a navigation the content script may not
 * be injected yet, and a transient miss must not kill the whole command.
 */
export async function observeTab(tabId: number, retries = 2): Promise<Candidate[]> {
  return (await observePage(tabId, retries)).candidates;
}

export async function observePage(tabId: number, retries = 2): Promise<Observation> {
  let lastErr: unknown = new Error('observe failed');
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, { type: 'observe' });
      if (!res) throw new Error('page did not respond to observe');
      if (res.error) throw new Error(res.error);
      if (!Array.isArray(res.candidates)) throw new Error('invalid observation from page');
      return {
        candidates: res.candidates as Candidate[],
        context: res.context ?? { headings: [], messages: [] },
      };
    } catch (e) {
      lastErr = e;
      if (i < retries) await sleep(200);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('observe failed');
}

export async function highlightTab(tabId: number, selector: string, id?: number): Promise<void> {
  await chrome.tabs.sendMessage(tabId, { type: 'highlight', selector, id });
}

export async function actOn(
  tabId: number,
  candidate: Candidate,
  tool: 'click' | 'fill',
  value?: string,
): Promise<ToolReceipt> {
  return requestTool(tabId, {
    type: 'act',
    candidate,
    tool,
    value,
  });
}

export async function pressEnterKey(
  tabId: number,
  selector: string,
  id?: number,
): Promise<ToolReceipt> {
  return requestTool(tabId, { type: 'pressEnter', selector, id });
}

/** Read back what a fill actually left in the field — the fill-stick check. */
export async function readLiveValue(tabId: number, id: number, selector: string): Promise<string> {
  const res = await chrome.tabs.sendMessage(tabId, { type: 'readValue', id, selector });
  if (!res?.ok) throw new Error(res?.error || 'could not read field value');
  return res.value ?? '';
}

/** Deterministic quality via the page's own video player API (no menu maze). */
export async function setPlayerQuality(tabId: number, want: number | null): Promise<string> {
  const res = (await chrome.tabs
    .sendMessage(tabId, { type: 'playerQuality', want })
    .catch(() => null)) as { ok?: boolean; level?: string; error?: string } | null;
  if (!res?.ok) throw new Error(res?.error || 'quality change failed');
  return res.level || 'max';
}

export async function scrollOnce(tabId: number): Promise<ToolReceipt> {
  return requestTool(tabId, { type: 'scroll' });
}

/** Navigate and wait until loaded (abort-aware). Returns the live URL. */
export async function navigateTab(
  tabId: number,
  url: string,
  signal: AbortSignal,
  timeoutMs = 12000,
): Promise<string> {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const target = new URL(url);
  if (!['https:', 'http:'].includes(target.protocol))
    throw new Error('navigation needs an HTTP URL');
  await chrome.tabs.update(tabId, { url });
  const start = Date.now();
  for (;;) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('tab went away');
    if (tab.status === 'complete' && tab.url && !tab.pendingUrl) {
      if (/^(chrome-error:|about:neterror)/i.test(tab.url)) throw new Error('navigation failed');
      return tab.url;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error('page took too long to load');
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

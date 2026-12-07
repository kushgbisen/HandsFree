/** Pill updates. Fire-and-forget — a dead tab must never break the loop. */
const lastByTab = new Map();
/**
 * The last pill state for a tab — replayed when a navigation recreates the page.
 * A result that landed while the page was reloading is still worth showing, so
 * anything from the last few seconds counts as current.
 */
export function lastHudFor(tabId, maxAgeMs = 8000) {
  const entry = lastByTab.get(tabId);
  if (!entry) return undefined;
  if (entry.at && Date.now() - entry.at > maxAgeMs) {
    const { at, ...rest } = entry;
    return rest.working || rest.showStop || rest.thinking ? rest : undefined;
  }
  const { at, ...rest } = entry;
  return rest;
}
export async function updateHud(tabId, update) {
  lastByTab.set(tabId, { ...(lastByTab.get(tabId) ?? {}), ...update, at: Date.now() });
  const send = () => chrome.tabs.sendMessage(tabId, { type: 'hud', update });
  // A navigation replaces the content script, and the gap can be seconds on a
  // heavy page (YouTube). Retry with backoff instead of dropping the update and
  // leaving the pill silent right when the user expects a result.
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      await send();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
}

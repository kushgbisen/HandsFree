# HandsFree — Extension (MV3 fixes applied)

**Service worker lifecycle:** `background.ts` runs commands through a serial in-memory queue (one at a time, each with its own `AbortController`). The content script holds an open `chrome.runtime.Port` (`keepalive`) so Chrome keeps the worker alive mid-task. Voice input runs in the page itself (real click gesture + site mic permission) — no offscreen document. Known limit: a worker killed mid-task loses the in-memory queue.

**Fix #2 — Persistent orb:** `manifest.json` uses `host_permissions: ["<all_urls>"]` + `content_scripts: [{matches: ["<all_urls>"], js: ["src/content.js"]}]`, not `activeTab` alone. Orb is there on load, no toolbar click needed.

**Run mode:** Load unpacked in `chrome://extensions` to use this extension in your normal tab. The localhost server (`npm run dev`) provides a separate Playwright goal runner with local DOM observation, combined fill-and-submit, and live execution timings.

## Setup — toolbar popup

After rebuilding, reload HandsFree in `chrome://extensions` and refresh your tabs.
Open the toolbar popup: pick a provider, paste its key, click **Test**, then
**Save**. The header pill switches from `BASIC` to `SMART`, and every open tab's
on-page pill flips with it (no reload needed) — until a key is saved, commands
run in deterministic basic mode.

Only two providers are supported:

- **Google AI Studio — Gemini** (free key, also handles voice transcription)
- **OpenCode Go** — one key for its model lineup (text-only)

Keys persist **per provider** in `chrome.storage.local`: switching providers in
the popup loads that provider's own saved key, and saving one provider never
overwrites the other's. Installs still saved under a removed provider fall back
to Gemini and ask you to re-save.

**Voice key (Gemini):** AI Studio transcribes speech with its own key. OpenCode
Go is text-only, so the popup shows a third card where you save a _separate_
Gemini key for the mic. Saving your model key never touches that voice key, and
vice versa.

## Reliable tool contract

- The selected tool is authoritative: clicking a textbox never turns into an empty fill.
- Fill uses native setters/input events and confirms the exact resulting value. Selects accept option values or labels.
- Enter supports native form submission and application keyboard handlers. Validation errors are returned to the planner; a dispatched event is not a goal-completion verdict.
- Observations keep names separate from values, include link destinations and control states, and redact password values. IDs refer to exact observed handles, including controls in open shadow roots; stale IDs fail instead of targeting replacements.
- Each action returns a compact receipt. Completion requires `success`, `blocked`, or `failed`; success must quote evidence present in the observation. Blocked tasks stop a chain.

## Build and checks

```bash
npm run build:extension
npm run typecheck:extension
npm test
```

Reload the extension in `chrome://extensions`, then refresh the target tabs after rebuilding. Tests exercise the emitted JavaScript in browser fixtures with mocked Chrome messaging and model responses, including a complete search workflow. They use Playwright Chromium, or installed Google Chrome when the Playwright executable is absent. Install Chromium with `npx playwright install chromium` if needed. Live provider/site rehearsals are separate from these deterministic checks.

# HandsFree — Demo-Proofing Context (for an outside reasoning model)

**Ask:** I have ~2 hours to make this demo-proof. Read the state below and give me the
shortest path to a demo that cannot embarrass me on stage. Be concrete: file, change,
expected effect, risk. Assume I can only do ~3–4 changes total.

---

## 1. What the project is

Voice-controlled browser automation. **Two independent stacks in one repo** — they do not
share code:

| Stack                      | Path         | What it is                                                                                                                                                                                                                                                                           | Do I demo it?                |
| -------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| **Chrome extension (MV3)** | `extension/` | Service worker + content script. Own ReAct loop, own DOM observer, own LLM client, popup for provider/key/model. Everything runs in the user's own browser profile, with their logins.                                                                                               | **YES — this is the demo**   |
| Node/Playwright agent      | `src/`       | Localhost service (`npm run dev`) that drives its own Chromium. Has extra features: memory, site aliases, credential vault, multi-provider STT, batch actions. No UI anymore (the localhost landing page was deleted on request; only `/form.html` fixture + JSON endpoints remain). | No (maybe as a fallback CLI) |

Unless stated otherwise, **everything below is about the extension**.

### Extension runtime shape

```
popup.html/ts ──(chrome.storage.local: provider, model, keys)──┐
                                                               ▼
content.ts (in every tab)                    background.ts (service worker)
 - injects the on-page pill (mic + text)      - serial command queue, 1 AbortController/command
 - records mic audio                          - routes messages, calls loop.ts
 - observe(): DOM → Candidate[] (≤200)        - hud.ts: pill updates
 - act(): click/fill/pressEnter/scroll         - llm.ts: provider client (streaming)
 - scrollPage(), highlight()
```

One command = `runChain` → split on "then"/","/"and" (only if every clause starts with a verb)
→ up to 5 tasks → each `runGoal` = observe → 1 model decision → 1 action → re-observe.

**Tool surface (hard limit):** `click`, `fill` (+`submit:true` now), `pressEnter`,
`navigate`, `scroll`. That's it. No hover, no Escape/Tab, no back, no upload, no tabs, no iframes
(`all_frames: false`).

---

## 2. Current state — what is verified working (measured today)

Model: `gemini-3.5-flash-lite` in the Playwright agent; extension can use Gemini or OpenCode.

| Prompt (run on the Playwright agent, same model family)                                                        | Result                                                         | Time  |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----- |
| `open https://books.toscrape.com/, then which book on this page is the cheapest and what does it cost?`        | ✅ `Starving Hearts … £13.99` (independently verified correct) | 2.4 s |
| `open https://news.ycombinator.com/, then what is the title of the top story on this page?`                    | ✅ correct live title                                          | 2.5 s |
| `open https://books.toscrape.com/, then open the cheapest book on the page and tell me whether it is in stock` | ✅ read→click→read, `in stock`                                 | 4.2 s |
| `open Wikipedia, then search for red panda, then open the first result`                                        | ✅ compound chain                                              | 5.4 s |
| `httpbin.org/forms/post` multi-field fill + submit → JSON echo                                                 | ✅ (user-confirmed "flawless")                                 | ~6 s  |

Tests: **30 extension + 36 server, all passing.** (`npm test`)

### Measured model latency (same ~4 k-char decision prompt)

| Model                               | ms/decision           | Notes                                             |
| ----------------------------------- | --------------------- | ------------------------------------------------- |
| `minimax-m3.1-flash` (OpenCode)     | **960**               | fast, but returned invalid JSON on a batch prompt |
| `gpt-6-luna` (OpenCode)             | 1037                  | gave up (`blocked`) on a batch prompt             |
| `gemini-3.1-flash-lite` (AI Studio) | 1057                  | reliable                                          |
| `gemini-3.5-flash-lite` (AI Studio) | 1015 cold / 1221 warm | **current pick**, also does STT                   |
| `claude-haiku-5-5` (OpenCode)       | 1245                  | reliable                                          |
| `deepseek-v4.1-flash` (OpenCode)    | 1748                  | empty reply on batch prompt                       |
| `glm-5.3-flash` (OpenCode)          | 2233                  | reliable                                          |
| `deepseek-v4-pro` (OpenCode)        | **8200**              | reasoning model; the old default; _danger_        |
| `observe()` DOM scan                | **48 ms** median      | measured on a 400-node page; not a bottleneck     |

---

## 3. Known failure classes (all diagnosed, with root causes)

### F1. `Failed: signal timed out` — the current panic

`MODEL_TIMEOUT` was 6 s while the _saved_ model was `deepseek-v4-pro` (8.2 s/decision), so every
decision aborted. `AbortSignal.timeout()` throws a `DOMException` whose message is literally
`signal timed out`.

- Fixed just now: `MODEL_TIMEOUT = 12000`, `FALLBACK_TIMEOUT = 10000`, plus an actionable error
  message (`extension/src/loop.ts:29-30, 248`). Rebuilt.
- **Trap:** `resolveModel()` (`extension/src/llm.ts`) prefers the **stored** model over the new
  default, so changing `DEFAULT_MODEL` does not migrate existing installs. The user must pick a
  model from the popup dropdown, or storage must be migrated.

### F2. Positional goals ("the first email") were unreliable

Root causes: shortlist was pure keyword-relevance and re-indexed per step, so the first row was
often not even in the 15-item prompt; `first` was just a keyword.

- Fixed: `pickShortlist()` = relevant picks **plus** the head of the page, presented in **page
  order**, ids = page order; prompt label is now `Controls (page order)` and `ACTOR_SYSTEM`
  defines first/top/last (`extension/src/loop.ts:114-128`, `prompts.ts`).
- Still weak on huge SPAs (Gmail): 200-candidate cap, list stays mounted behind the thread.

### F3. Fake success on "tell me …" goals

`localVerify()` returned success on a URL/click match, so `open X and tell me Y` reported
"done" without answering (observed on DuckDuckGo and books).

- Fixed: report-style goals (`tell|what|which|who|summarise|how many|how much…`) skip URL
  verification and must finish with an on-page evidence quote
  (`extension/src/loop.ts:localVerify`, mirrored in `src/agent/verifier.ts`).
- Also fixed: a rejected evidence quote no longer surfaces as `model gave invalid actions`
  (it has its own budget of 3 + a copyable hint; `extension/src/loop.ts:600-625`).
- Prompt rule added: answers must be phrased as content, and questions ("which…?", "what…?")
  produce better answers than "tell me about".

### F4. Searches that filled the box but never submitted

`fill` had no way to submit; the follow-up `pressEnter` used a re-indexed target and could land
on an autocomplete suggestion.

- Fixed: `fill` accepts `{"submit":true}` → Enter is pressed on the same element handle in the
  same step (`prompts.ts` schema + `loop.ts` fill branch). Search = 1 decision.

### F5. Scroll was a no-op on inner-scroll pages

`scrollPage()` used `window.scrollY`; Gmail/SPA panes scroll an inner container → `changed:false`.

- Fixed: walks to the nearest scrollable ancestor (`extension/src/content.ts`).

### F6. Not fixed / known limits

- **No batching**: 1 action per decision. Reply = open→Reply→fill→Send = 4–5 decisions.
  Budget is now 12 steps with a no-progress guard, so it _can_ finish, but slowly.
- **No page text on the server agent? No — reversed:** the _extension_ only gained page text
  today (1600 → head+tail of 6000 sampled chars). Long pages are truncated.
- `reason` field in the **server** planner is `max(300)` (`src/agent/planner.ts:26`) → an
  over-long reason hard-fails the task ("String must contain at most 300 characters"),
  observed on the httpbin prompt. Extension has no such cap.
- No iframes, no hover/keys/back, no multi-tab, no vision, no credential vault (extension).
- `npm run lint` has 3 `prefer-const` errors and 20 files fail `prettier --check`, so CI is red
  (irrelevant to the demo).

### F7. Environment hazards (verified today)

| Site                                                                         | Status                                                                      |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `google.com` search                                                          | **bot-blocked** on this network (`/sorry/index`) — headed and headless      |
| Gmail                                                                        | hostile SPA, thread body frequently not in the sampled text, plus send risk |
| Instagram / LinkedIn / Amazon                                                | login/cookie walls → correctly `blocked` (looks like failure on stage)      |
| Wikipedia, DuckDuckGo, news.ycombinator.com, books.toscrape.com, httpbin.org | reliable                                                                    |

---

## 4. The actual problem to solve

Not "the tool is broken". It is: **a live demo must never show a red `Failed:` line, a 20-second
stare, or a wrong answer that the audience can check.**

Three ways a run can still fail live:

1. **Timeout / slowness** — model choice is wrong in the user's saved storage (F1).
2. **Ambiguity** — a goal whose success cannot be verified locally (no URL change, no quota
   evidence) drifts into many model calls and then a 12-step stop.
3. **Target hostility** — SPA/login/bot-wall pages (F7).

---

## 5. What I want from you

Rank these options for the next 2 hours, and tell me which 3 to do (and which to refuse):

- **A. Freeze the demo script** to commands already verified (books/HN/Wikipedia/httpbin), rehearse
  3×, and spend zero time on code. (Safest, least impressive.)
- **B. Storage migration**: if a saved model is a known-slow reasoning model, switch it to the
  fast default on popup open, with a one-line notice. Kills F1 permanently.
- **C. Batch actions** (port `actions[]` from `src/agent/planner.ts`): reply/post/edit flows
  become 1 decision instead of 4–5. ~80 lines, touches the loop + prompts + schema.
- **D. Deterministic fast paths** (like the existing `tryDirectOpen`): recognise `search for X`
  and `open <known site>` without a model call at all, so the first 1–2 beats are instant and
  cannot fail.
- **E. Hard per-run deadline + graceful message** (e.g. 20 s, then "taking too long — stopping")
  instead of a timeout exception in the pill.
- **F. Demo mode flag** that hides failure details and always ends with a friendly status.
- **G. Leave a second machine/Chrome profile ready** with the extension already installed and
  warmed, so nothing is installed on stage.

Constraints: 2 hours wall clock, one developer, no network access to Google search, keys already
present (Gemini AI Studio + OpenCode Go). Assume I can rebuild (`npm run build:extension`) and
reload the unpacked extension in seconds.

Give me: (1) the single highest-risk thing to eliminate, (2) the ordered 3 changes with time
estimates, (3) a 4-command demo script you'd stake the presentation on, (4) what to say if a
command still fails live.

---

## 6. Repo facts you may need

```
extension/src/popup.ts     provider/key/model UI, model discovery (listModels)
extension/src/llm.ts        Gemini + OpenCode clients, streaming, transcribeAudio (Gemini only)
extension/src/loop.ts       ReAct loop: pickShortlist, modelStep, execAction, localVerify, runChain
extension/src/prompts.ts    ACTOR_SYSTEM + validateStep (tool schema, index bounds)
extension/src/content.ts    DOM observe (ARIA roles, shadow DOM, ≤200), act, scroll, mic, pill
extension/src/tools.ts      message wrappers: observePage, actOn, pressEnterKey, navigateTab
extension/src/background.ts serial queue, stop/interrupt, transcript routing
src/                        Node/Playwright twin of the same agent (memory, sites, credentials, STT)
setup/preflight.mts         key/browser/target reachability checklist (`npm run preflight`)
tests/extension.test.js     30 tests: harness loads compiled content.js + a stubbed fetch
tests/*.test.ts             36 tests for the Node agent
```

Commands: `npm run build:extension` (tsc + prettier; the extension loads the emitted `.js`),
`npm run typecheck:extension`, `npm test`, `npm run preflight`, `npm run dev` (Playwright agent).

**Gotcha that has bitten twice:** the tests and the extension load the **compiled `.js`**, so a
`.ts` edit without `npm run build:extension` silently does nothing.

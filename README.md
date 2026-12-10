# HandsFree

**Voice-controlled browser automation.** Speak or type a goal; the agent observes
the page, decides one step at a time, acts with real browser input, and verifies
the result locally before claiming success.

Built as a Chrome extension (Manifest V3) that runs in your own browser profile,
with your own sessions, plus an optional Node/Playwright runtime of the same
agent for headless/automated use.

```
"open news.ycombinator.com, then what is the title of the top story on this page?"
   → The title of the top story is 'Pelican Ride – a 3D ASCII pelican on a bicycle…'   (6.6 s)

"open https://books.toscrape.com/, then which book on this page is the cheapest and what does it cost?"
   → The cheapest book on the page is Starving Hearts (Triangular Trade Trilogy, #1) at £13.99.   (10.4 s)
```

---

## Contents

- [What it does](#what-it-does)
- [See it work](#see-it-work)
- [Architecture](#architecture)
- [How a command executes](#how-a-command-executes)
- [Design decisions](#design-decisions)
- [Verified behaviour](#verified-behaviour)
- [Features](#features)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Testing](#testing)
- [Scope and limitations](#scope-and-limitations)
- [Tech stack](#tech-stack)
- [Team](#team)

---

## What it does

One goal in, one verified outcome out. The agent handles goals that decompose
into observation, a decision, and an action: navigating, searching, reading a
page, filling forms, clicking through lists, and chaining several of those.

It is **not** a general "do anything" agent, and it is designed to say so rather
than guess (see [limitations](#scope-and-limitations)).

Example goals:

| Goal                                                                                                    | What the agent does                                                             |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `open Wikipedia, then search for red panda, then open the first result`                                 | Splits into three tasks, verifies each by URL/title, stops on the first failure |
| `which book on this page is the cheapest and what does it cost?`                                        | Reads the page text, compares 20 prices, answers with the title and price       |
| `open http://localhost:3000/form.html, then fill name with Alice, tick the cheese topping, then submit` | Fills several widgets, submits, and confirms the resulting page                 |
| `open YouTube, then open the first video`                                                               | Chooses the first row _by page order_, clicks it, confirms the watch page       |

---

## See it work

Recorded from the live extension in a normal Chrome profile. Each clip is the
real run, trimmed to the browser window — no terminal, no cuts inside the action.

### Fill and submit a real form

<a href="docs/img/demo-httpbin-form.gif"><img src="docs/img/demo-httpbin-form.gif" alt="Filling and submitting httpbin's form" width="820"></a>

```
open https://httpbin.org/forms/post, then fill customer name with Ada Lovelace,
fill telephone with 555-0100, choose size large, tick the cheese topping,
then submit the form
```

Four different widget types in one task — text, telephone, a radio group and a
checkbox — each value set through the page's own input path, then submitted. The
`/post` page echoes back exactly what was entered:

```json
{ "custname": "Ada Lovelace", "custtel": "555-0100", "size": "large", "topping": "cheese" }
```

### Log in and reach a protected page

<a href="docs/img/demo-saucedemo-login.gif"><img src="docs/img/demo-saucedemo-login.gif" alt="Logging in to saucedemo" width="820"></a>

```
open https://www.saucedemo.com/, then log in with standard_user and secret_sauce
```

A public demo account (the credentials are printed on the page). The agent reads
the two fields from the prompt, types them, submits, and the session lands on the
inventory grid — the page itself is the proof, not the status line.

> Never put a real password in a prompt: prompt text is sent to the model provider.
> This account is intentionally public.

### Compound command: open, search, open the result

<a href="docs/img/demo-wikipedia-search.gif"><img src="docs/img/demo-wikipedia-search.gif" alt="Searching Wikipedia and opening the first result" width="820"></a>

```
open https://www.wikipedia.org, then search for red panda and open the first result
```

Three tasks in one command, each verified before the next starts: the site loads
(address bar), the search submits (results URL), the first result opens (the
article is on screen). If any task fails, the run names it and stops.

## Architecture

Two runtimes share one design; the extension is the product.

```
┌──────────────────────── Chrome extension (Manifest V3) ────────────────────────┐
│                                                                               │
│  content script (every tab)              service worker                       │
│  ┌────────────────────────────┐          ┌──────────────────────────────────┐ │
│  │ pill UI: mic, text, status │          │ serial command queue (1 at a time)│ │
│  │ observe() → controls[]     │◀────────▶│ loop.ts: observe→decide→act      │ │
│  │ act(): click/fill/enter    │  messages│ prompts.ts: schema + validation  │ │
│  │ scroll, highlight, mic     │          │ llm.ts: Gemini / OpenCode client │ │
│  └────────────────────────────┘          └──────────────────────────────────┘ │
│         popup: provider, key, model (discovered from the provider)             │
└───────────────────────────────────────────────────────────────────────────────┘

┌──────────────────────── Node agent (optional, localhost) ─────────────────────┐
│  server.ts  Express + WebSocket + Playwright lifecycle                        │
│  agent/     planner (zod schema), verifier, loop, memory, sites, credentials  │
│  browser/   launch, observe, actions, login, HUD injection                    │
└───────────────────────────────────────────────────────────────────────────────┘
```

The extension never asks a model what is on the page: **observation is local
code**. The model only chooses the next action from a compact list of controls
plus the page's text.

---

## How a command executes

```
goal ──split──▶ tasks (max 5) ──▶ per task: bounded loop (max 12 steps)

  step:
    1. observe   DOM → candidates[] (ARIA role, accessible name, value, href,
                 page order, visibility, shadow DOM) + readable page text
    2. decide    ONE model call → validated JSON:
                 {"tool":"click|fill|pressEnter|navigate|scroll", …} | {"done":…}
    3. act       real input: Playwright locator (server) or native events (extension)
    4. settle    wait for an actual page change, never a fixed sleep
    5. verify    local: result URL/query, fill value stuck, destination opened,
                 or an evidence quote that must actually appear on the page
```

Every step is abortable (`AbortSignal`), every run is bounded (steps, time,
command deadline), and a repeated action against an unchanged DOM is treated as
a dead end rather than looped.

---

## Design decisions

These are the choices that make the agent behave rather than merely respond.

**Observation is deterministic, not vision.** Controls are extracted from the
live DOM — ARIA roles, accessible names, labels, values, link destinations, page
order, plus shadow-DOM traversal and a visibility/disabled filter. No screenshot,
no AI call, ~50 ms on a dense page. The model sees a compact, pre-ranked list.

**One decision per step, validated before execution.** Replies must be short
JSON and are checked against the current observation: an `index` that was not
observed is rejected, and the model gets a precise correction. Actions are a
closed set, so the agent cannot invent a capability it does not have.

**Verification is local and honest.** A click is not success. Success requires
either machine-checkable evidence (the results URL contains the query; the
destination of the clicked link is the current page) or an exact quote that is
present on the page it claims to have read. Fabricated evidence is rejected, and
a login wall or CAPTCHA is reported as `blocked` — never as success.

**Failure is a result, not a crash.** Timeouts end with a readable message, an
unchanged page stops the run instead of burning steps, and every bounded loop
reports what it did in order.

**Task splitting is explicit.** `A, then B, then C` becomes three tasks with
their own budgets, so a failure names the task that failed instead of a vague
"could not complete".

---

## Verified behaviour

Measured end-to-end in the extension with a live model (Gemini flash-lite class),
on a clean Chrome profile. Times include page loads.

| Command                                                                                                        | Result                                              | Time   |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------ |
| `open news.ycombinator.com, then what is the title of the top story on this page?`                             | Correct live headline                               | 6.6 s  |
| `open https://books.toscrape.com/, then which book on this page is the cheapest and what does it cost?`        | `Starving Hearts … £13.99` (verified independently) | 10.4 s |
| `open Wikipedia, then search for red panda, then open the first result`                                        | 3/3 tasks, ends on the Red panda article            | 13.2 s |
| `open https://books.toscrape.com/, then open the cheapest book on the page and tell me whether it is in stock` | Reads prices → clicks that book → reports stock     | 17.8 s |
| `open YouTube, then open the first video`                                                                      | Lands on a real `/watch?v=…` page                   | 24.3 s |

---

## Features

**Agent**

- ReAct-style loop: one model decision per step, bounded steps and time, abortable
- Local semantic DOM observation (ARIA, labels, values, hrefs, shadow DOM, ≤200 controls)
- Readable page text sampled from the richest content region (head + tail)
- Tools: `click`, `fill` (with `submit`), `pressEnter`, `navigate`, `scroll`
- Native input path: framework-safe value setters, contenteditable support, select by label, checkbox/radio state
- Fill verification ("the value stuck") and post-action settle detection
- Local verification: search/navigation evidence, destination confirmation, evidence-quote grounding
- Blocked-page detection (login walls, CAPTCHA) reported honestly
- Compound commands (`A, then B, then C`), page-order targets ("first", "top")
- No-progress guard keyed on action _and_ DOM state

**Interface**

- In-page pill: status, live step, timings, stop, mic, text input, follows navigation
- Popup: provider, key, and a model list discovered from the provider
- Full keyboard use — the agent works without a microphone

**Voice**

- Extension: in-page recording → backend transcription (Gemini)
- Server: Windows `System.Speech` (offline, no model download), local Whisper
  (Transformers.js), OpenAI-compatible endpoints, browser Web Speech fallback
- Speech engine switchable at runtime by voice or dropdown

**Reliability**

- Serial command queue with per-command abort; `stop` interrupts in under a second
- Per-command deadline with a polite stop instead of a hung UI
- Slow saved models are migrated away from on read
- Every step timed (`observe`, `decide`, `act`, `settle`) and surfaced in the UI

---

## Project structure

```
extension/            Chrome extension (the product)
  manifest.json       MV3, content script on all URLs
  src/
    background.ts     service worker: queue, interrupts, routing
    content.ts        DOM observation, actions, mic, pill
    loop.ts           the agent loop
    prompts.ts        system prompt + action schema/validation
    llm.ts            Gemini + OpenCode clients, model discovery, transcription
    popup.html/.ts    provider, key, model UI
src/                  optional Node/Playwright agent
  server.ts           Express + WebSocket + browser lifecycle
  agent/              planner, verifier, loop, memory, sites, credentials, transcribe
  browser/            launch, observe, actions, login, HUD
tests/                69 automated tests (see below)
setup/                preflight check, post-build asset copy
setup.bat             one-command Windows setup
docs/SRS.md           software requirements specification
```

---

## Getting started

```bat
setup.bat
```

Then load the extension: `chrome://extensions` → Developer mode → **Load
unpacked** → `extension/` → open the popup, add a key, Save, reload your tabs:

<p><img src="docs/img/popup.png" alt="Extension popup: provider, discovered model list, API key" width="360"></p>

The Model list is discovered from the provider, so no model names are typed.
Full detail, flags and troubleshooting: **[SETUP.md](SETUP.md)**.

---

## Testing

```bash
npm test           # 33 extension + 36 server tests
npm run typecheck          # strict TypeScript, server
npm run typecheck:extension
npm run lint               # ESLint
npm run preflight          # live readiness check: key, browser, target sites
```

The extension tests are not mocks-only: they load the real compiled content
script into a real Chromium page and drive it. Among the properties asserted:

- fabricated success evidence is rejected, and a bad quote is corrected rather than crashing the run
- a replaced DOM node cannot inherit an observed target id
- framework-tracked inputs update through the native setter; contenteditable accepts typed text
- a batch stops at a navigation boundary and never reuses previous-page ids
- one decision is enough to search (fill + submit), and the results URL is verified
- repeating an action against an unchanged page stops as "no progress", while the same action after a real page change continues
- compound phrasing (`A, then B, then C`) splits into tasks; a comma inside a value does not
- an invalid target id is rejected before anything is executed
- 429/quota errors fail fast instead of retrying; transient 5xx retries once
- `stop` aborts a pending run without waiting for the model

---

## Scope and limitations

Stated plainly, because a demo is judged by what it claims:

- **Five tools only.** No hover menus, no keyboard shortcuts beyond Enter, no
  back/forward, no file upload or download, no drag and drop.
- **No iframes** (`all_frames: false`), no cross-origin frames.
- **Single tab.** No tab or window orchestration.
- **12 steps per task, 5 tasks per command, 45 s per command.** Deliberate bounds.
- **No vision.** Canvas apps (Google Docs, Maps) and anything requiring trusted
  synthetic events are out of scope.
- **Login walls and CAPTCHAs are reported as `blocked`**, not worked around.
  The extension has no credential vault; the optional server agent keeps one
  locally for deterministic logins.
- **Very large SPAs are unreliable** (e.g. Gmail's thread view): the control
  budget is capped and the list is not fully traversed.
- **Requires a model API key** for planning. Without one the agent falls back to
  explicit `click` / `fill` / `search` commands only.
- Page text is sampled (head + tail) on long pages, so an answer that depends on
  content deep in the middle of a very long page may be missed.

---

## Tech stack

TypeScript (strict) · Chrome Manifest V3 · Playwright · Express · `ws` · Zod ·
P-queue · ESLint + Prettier · Husky + commitlint (Conventional Commits) ·
GitHub Actions (typecheck, lint, tests, format).

---

## Team

| Member           | SAP ID      | Contribution                                             |
| ---------------- | ----------- | -------------------------------------------------------- |
| **Kushagra**     | `590014177` | Agent architecture: ReAct loop, planner, LLM integration |
| **Vedant**       | `590011057` | DOM observation and ARIA extraction, action tools        |
| **Adarsh Rawat** | `590013963` | Pill UI/HUD, speech-to-text pipeline, message routing    |

---

## License

MIT

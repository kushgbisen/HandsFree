# HandsFree — Feature Set (final)

Voice-controlled browser automation, single server process. Everything runs from
`npm run dev`; Windows bootstrap is `setup\setup-all.ps1` (see SETUP.md).

## Voice input (auto + live-switchable)

- **Windows offline** — in-box System.Speech, zero install, sub-second (`set speech to windows`).
- **Local CPU** — Whisper tiny.en via Transformers.js, works Linux/Windows, ~40 MB, cached (`set speech to local`).
- **Cloud** — Gemini or any OpenAI-compatible `/audio/transcriptions` (`set speech to gemini` / `whisper`).
- **Browser fallback** — Web Speech API (`set speech to browser`).
- Mic records PCM→WAV in the page → `/ws/audio` WebSocket → server transcribes. Keys stay server-side.
- Switch by voice command, `/stt` endpoint, or the HUD dropdown.

## Agent core (ReAct)

- One LLM decision per useful step, 8-step bound, 60s budget, `stop` aborts in <500ms.
- Local semantic DOM observation (no AI call): ARIA roles, labels, visibility, shadow DOM, up to 180 controls.
- Zod-validated JSON decisions (`click` / `fill` / `pressEnter` / `navigate` / `scroll` / batch / `done`).
- Balanced-JSON extraction + **deterministic heuristic fallback** when the model returns garbage.
- Transient LLM retry (5xx/network) with abortable backoff; 4xx/429 fails fast.
- Local verification (no verifier model): search results, fills, clicks, redirects, scroll, evidence quotes.
- Blocked-page detection (captcha/login), no-progress detection, stale-target identity re-check.

## Multi-step & memory

- Compound commands: `open X, then search Y, then open the first result` (up to 5 tasks, sequential, stop on first failure).
- **Session memory** (offline, deterministic): `remember that …`, `forget …`, `clear memory`, `what do you remember`.
- **Teachable site shortcuts** (no hardcoded whitelist): `add site LMS https://lms.college.edu` → `open LMS`, `remove site LMS`, `list sites`. Arbitrary URLs/domains already work directly.
- **Deterministic login**: `save login <site> <username> <password>` → `login to <site>`. Fills + submits without sending the password to the LLM; 2FA/captcha reported as `blocked`.
- Facts + recent-task history injected into every planner decision; persists to `.handsfree/memory.json`.

## Browser tools

- Real Playwright clicks/fills/navigates/scrolls with settle detection (waits for actual change, not sleeps).
- Yellow highlight pulse on the target.
- Selects, checkboxes/radios, contenteditable; fill verifies the value "stuck".
- Navigation is abortable via CDP `Page.stopLoading`.

## UI

- Injected pill on every page (follows navigation): status dot, live step, timings, stop, minimize.
- Landing HUD (`/`): mic + text, live status, speech-engine dropdown, demo targets, timings, and the trace timeline.

## Tooling / trace

- Per-run trace with raw decisions, actions, receipts, observations + JPEG thumbnail per step.
- `/trace` (JSON), `/trace/events` (SSE), `/trace/shot/:id` (images), `/memory`, `/stt`, `/health`, `/state`.
- `npm run demo` — narrated no-mic rehearsal of the demo moments.

## Model providers

`opencode` (OpenCode Go), `unbiased:pareto`, Gemini (AI Studio), OpenRouter, DeepSeek, OpenAI, generic OpenAI-compatible. Config in `.env`.

## Tests

`npm test` → extension + server + agent + HTTP workflow + memory (32 tests).

## Explicitly out of scope (Phase 2)

Chrome extension rewrite, multi-tab orchestration, auth/Gmail/Notion targets, vision fallback, confidence threshold, session replay.

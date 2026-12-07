# HandsFree

Voice-controlled browser automation.

## Fast goal runner

The localhost agent uses a local semantic DOM snapshot, one short model decision
per useful step, reliable Playwright tools, and local completion checks. Searches
can fill and submit in one decision. Compound commands run sequentially and stop
on the first blocked or failed task. DOM scans, model calls, actions, page settling,
and total time are shown live.

Example commands:

- `open Google, then search for cats`
- `open YouTube, then search for Interstellar trailer, then open the first result`
- `fill Email with test@example.com`
- `stop` or `stop, actually open Wikipedia`

The floating controls follow navigation and can send commands directly through a
Playwright binding. Provider keys stay on the server; no provider key is injected
into a target page. A missing key enables basic explicit click/fill/search commands.

New machine? Double-click **`setup.bat`** (Windows one-command setup) — details in
[SETUP.md](./SETUP.md).

## Quick start

```bash
npm install
npm run dev
```

### OpenCode Go

One key drives every coding model on the Go plan (OpenAI-compatible chat completions):

```dotenv
LLM_PROVIDER=opencode
OPENCODE_API_KEY=your-key
# OPENCODE_MODEL=deepseek-v4-pro   # reliable default; deepseek-v4.1-flash is faster
```

HandsFree talks to `https://opencode.ai/inference/go/openai/v1/chat/completions`.
Model discovery is not used; set `OPENCODE_MODEL` to a model from your
[OpenCode console](https://opencode.ai/console/go).

### Unbiased AI / Pareto

Set these in your local, git-ignored `.env`, then restart the server:

```dotenv
LLM_PROVIDER=unbiased
UNBIASED_API_KEY=your-key
```

HandsFree sends OpenAI-format chat completions to `https://api.unbiased.ai/v1`
with model `pareto`. The active model appears as `unbiased:pareto` in `/health`.
The explicit provider overrides other saved provider keys. Model discovery is
not used because Unbiased does not implement `/v1/models`.

### Session memory

HandsFree keeps deterministic, offline memory so multi-turn needs survive:

- `remember that I need two tickets for Friday evening` — stores a fact
- `forget <text>` — removes matching facts
- `clear memory` — wipes everything
- `what do you remember` — lists facts + recent tasks

Facts and a rolling summary of recent tasks are injected into every planner
decision, and persist to `.handsfree/memory.json` (git-ignored) across restarts.
Raw state is also at `/memory`.

### Backend speech-to-text

The mic now records PCM in the page and sends it to the local server, which
transcribes it with an API so voice works on any site and any Chromium build —
with the browser Web Speech API kept as an automatic fallback.

```dotenv
# defaults to Gemini if a Gemini key exists, then OpenAI, then generic.
# On Windows with no cloud key, it auto-uses the in-box offline System.Speech
# recognizer — no key, no internet, no model download.
STT_PROVIDER=aistudio        # aistudio | openai | generic | windows | none
STT_MODEL=gemini-3.1-flash-lite   # audio model; Gemini default = GEMINI_MODEL
# STT_BASE_URL=https://api.openai.com/v1
# STT_API_KEY=
```

Audio travels over a `/ws/audio` WebSocket; keys stay on the server. The active
STT engine appears in `/health` and the server startup line. Windows offline
speech is configured automatically by the setup scripts (see SETUP.md).

### Live trace + replay

The server records a per-run timeline of every status, plan, act, and
verification with a JPEG thumbnail of the page. The localhost landing page was
removed, so read it from the feed directly: `/trace` (JSON), `/trace/events`
(SSE), and `/trace/shot/:id` (images).

The server uses the project's `.env` port (default `3000`). If that port is busy,
it tries nearby ports and prints the actual URL. To choose a port explicitly:

```bash
HANDSFREE_PORT=4000 npm run dev
```

## Scripts

- `npm run dev` — start server with watch
- `npm run demo` — rehearse the viva moments through `/command` (no mic/model needed)
- `npm run build` — compile TypeScript
- `npm start` — start the compiled server (run `npm run build` first)
- `npm test` — browser tool, goal-runner, startup, and HTTP workflow checks
- `npm run typecheck` — type check without emit
- `npm run lint` — run ESLint
- `npm run format` — check formatting
- `npm run format:fix` — fix formatting
- `npm run commit` — guided conventional commit

## Git discipline

This repo enforces Conventional Commits. See [CONTRIBUTING.md](./CONTRIBUTING.md).

- `feat(scope):` — new feature
- `fix(scope):` — bug fix
- Required scope: `agent, browser, hud, server, stt, planner, verifier, loop, highlight, ws, config, deps, docs, repo, ci, release`

Commit via `npm run commit` or `git commit` (template configured).

## Project structure

```
src/
  server.ts        — Express + WebSocket + Playwright lifecycle
  agent/           — planner, verifier, loop
  browser/         — launch, highlight, hud injection
  hud/             — overlay UI + speech
```

## License

MIT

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

New machine? Start at [SETUP.md](./SETUP.md) (Windows + Scoop one-command setup).

## Quick start

```bash
npm install
npm run dev
```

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

The server uses the project's `.env` port (default `3000`). If that port is busy,
it tries nearby ports and prints the actual URL. To choose a port explicitly:

```bash
HANDSFREE_PORT=4000 npm run dev
```

## Scripts

- `npm run dev` — start server with watch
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

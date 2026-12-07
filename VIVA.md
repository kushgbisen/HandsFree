# Viva Defense Cheat Sheet — HandsFree

> **Note for the team:** Keep answers short, confident, and direct. No buzzwords. The explanations below are technically exact and cite the exact files in the current server codebase (`src/`).

---

## 1. Team Role Split (Who Answers What)

| Member                | Focus Area                        | Files to Point To                                                                  | Key Topic to Defend                                                                  |
| :-------------------- | :-------------------------------- | :--------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| **KUSHAGRA** _(Lead)_ | Agent Reasoning & Architecture    | `src/agent/loop.ts`, `planner.ts`, `llm.ts`, `verifier.ts`, `memory.ts`            | ReAct Loop, Planning, Verification, Guard Conditions, Memory, Methodology            |
| **VEDANT**            | DOM Automation & Mechanical Tools | `src/browser/observe.ts`, `actions.ts`, `highlight.ts`, `launch.ts`                | Element Scanning, Highlighting, Action Execution, Function Declaration vs Definition |
| **ADARSH**            | User HUD, Speech & Server I/O     | `src/browser/hud.ts`, `src/hud/index.html`, `src/agent/transcribe.ts`, `src/ws.ts` | HUD, STT, WebSocket/SSE Messaging, Libraries & Modularity                            |

---

## 2. Direct Answers to Teacher's Rubric Questions

### Q1. "What is the difference between Declaration and Definition of a function? Show it in your code."

- **Simple 2-line answer:**  
  _"A **declaration** specifies the function's signature—its name, parameters, and return type—without any code. A **definition** provides the actual code block (body) that gets executed."_
- **Code Reference:**
  - **Declaration:** In `src/agent/loop.ts`: `type Decider = typeof plan;` — a type/signature only, no body.
  - **Definition:** In `src/agent/planner.ts`: `export async function plan(...) { ... }` — the actual body that calls the LLM and parses JSON.

### Q2. "Where and why did you use Looping conditions in your project?"

- **Simple 2-line answer:**  
  _"We use a **bounded `for` loop** in the agent so it can never run forever, and the **server processes commands one at a time** through a serial queue."_
- **Code Reference:**
  - `src/agent/loop.ts`: `for (let step = 0; step < 8; step++)` — the ReAct step boundary (max 8 decisions per task).
  - `src/agent/loop.ts`: `for (let index = 0; index < tasks.length; index++)` — sequential compound tasks.
  - `src/agent/llm.ts`: `for (let attempt = 0; attempt < 2; attempt++)` — transient retry loop.

### Q3. "What is a Guard Condition? Show one in your code."

- **Simple 2-line answer:**  
  _"A **guard condition** is an `if` check placed at the start of a function or loop that stops execution immediately if something is wrong, preventing crashes."_
- **Code Reference:**
  - `src/agent/loop.ts`: `signal.throwIfAborted();` before every step — if the user says 'stop', the loop halts immediately.
  - `src/server.ts`: `if (!text) return res.status(400).json({ message: 'missing text' });` — rejects empty commands.
  - `src/agent/planner.ts`: `if ('id' in action && !candidates.some((c) => c.id === action.id)) throw ...` — stops invented targets.

### Q4. "Explain your Language Understanding (JavaScript / TypeScript runtime)."

- **Simple 2-line answer:**  
  _"JavaScript is single-threaded and event-driven. Because API calls and DOM operations take time, we use `async/await` so the page and server never block while waiting."_
- **Extra point:** TypeScript gives static types at compile time, so we catch mistakes before running.

### Q5. "Explain Modularity, Coupling, and Cohesion in your project."

- **Modularity:** single-purpose files — `observe.ts` (scan DOM), `actions.ts` (execute clicks/fills), `planner.ts` (decide), `llm.ts` (API), `verifier.ts` (check), `memory.ts` (remember), `transcribe.ts` (speech).
- **High Cohesion:** each file does one job — `transcribe.ts` only turns audio into text and knows nothing about the DOM.
- **Low Coupling:** files share only plain data (`Observation`, `Decision`, `Receipt`, JSON messages) — not each other's internals.

### Q6. "Explain your Collaboration Diagram / IPC."

- **Simple 2-line answer:**  
  _"The page and server are separate processes that talk over two channels:_
  1. Browser → Server: the mic sends audio over a **WebSocket** (`/ws/audio`); typed commands POST to `/command`.
  2. Server → Browser: live status flows over **SSE** (`/events`), and the injected pill is updated via **Playwright**."
- **Diagram Pointer:** Point to the architecture section in `SRS.md`.

### Q7. "What Libraries are you using? How does it relate to `<iostream.h>` / `<stdio.h>`?"

- **Our Libraries/APIs:** Playwright (browser control), Express + `ws` (HTTP + WebSocket), Zod (JSON validation), `@huggingface/transformers` (local Whisper), Web Speech / MediaRecorder (browser audio), Windows System.Speech (offline STT), OpenCode Go (LLM).
- **Academic comparison:**  
  _"In C/C++, `<stdio.h>` and `<iostream.h>` handle input/output (`stdin`/`cin` → `stdout`/`cout`). In our project, speech is the input stream and the HUD pill is the output stream."_

### Q8. "Is at least 60% of your code complete and working?"

- **Simple 2-line answer:**  
  _"Yes — the full pipeline works live: voice input, local/cloud/offline STT, DOM scanning, candidate ranking, AI ReAct planning, highlighting, clicking/filling, local verification, interruption, session memory, and a live trace."_
- **Proof:** run `npm run dev`, then `open Google, then search for cats`.

### Q9. "Why did you choose Iterative Prototyping / ReAct instead of Waterfall?"

- **Simple 2-line answer:**  
  _"Waterfall assumes requirements and web pages are predictable; real sites have dynamic DOMs. Iterative Prototyping let us build and test the observe→decide→act loop immediately, and ReAct lets the agent adapt one step at a time to what actually happens on the page."_

---

## 3. Live Demo Runbook (server, ~2 min)

```bash
npm run dev      # opens Chrome + the HUD page
npm run demo     # optional: no-mic rehearsal of the exact moments below
```

1. **Direct opener:** type/speak `open Hacker News` → opens instantly, **0 model calls**.
2. **Compound chain:** `open Wikipedia, then search for artificial intelligence, then open the first result` → 3 tasks run sequentially, each verified.
3. **Memory:** `remember that I need two tickets for Friday evening` → then `what do you remember`.
4. **Interrupt:** start any search, click `■` (or say `stop`) → halts in <500ms.
5. **Live trace:** point at the HUD's **Run trace** timeline (raw decisions + page thumbnails).

If the mic acts up, type instead; if the model is slow, note `deepseek-v4.1-flash` in `.env` is faster.

# Viva Defense Cheat Sheet — HandsFree

> **Note for the team:** Keep answers short, confident, and direct. Do not use complicated buzzwords. The explanations below are technically exact, simple to understand, and cite exact files in our project.

---

## 1. Team Role Split (Who Answers What)

| Member                | Focus Area                        | Files to Point To                              | Key Topic to Defend                                                 |
| :-------------------- | :-------------------------------- | :--------------------------------------------- | :------------------------------------------------------------------ |
| **KUSHAGRA** _(Lead)_ | Agent Reasoning & Architecture    | `loop.ts`, `prompts.ts`, `sites.ts`            | ReAct Loop, Planning, Guard Conditions, Methodology Justification   |
| **VEDANT**            | DOM Automation & Mechanical Tools | `tools.ts`, `content.ts` (DOM parts)           | Element Scanning, Highlighting, Function Declaration vs. Definition |
| **ADARSH**            | User HUD, Speech & IPC Messaging  | `background.ts`, `hud.ts`, `content.ts` (Pill) | Chrome IPC Channels, Collaboration Diagram, Libraries & Modularity  |

---

## 2. Direct Answers to Teacher's Rubric Questions

### Q1. "What is the difference between Declaration and Definition of a function? Show it in your code."

- **Simple 2-line answer:**  
  _"A **declaration** specifies the function's signature—its name, parameters, and return type—without any code. A **definition** provides the actual code block (body) that gets executed."_
- **Code Reference:**
  - **Declaration:** In `tools.ts` or `prompts.ts`, type signatures like `type CandidateObserver = (tabId: number) => Promise<Candidate[]>;`
  - **Definition:** In `background.ts` (line 25), `async function getActiveTabId(): Promise<number | null> { const [tab] = await ... return tab?.id; }`

---

### Q2. "Where and why did you use Looping conditions in your project?"

- **Simple 2-line answer:**  
  *"We use two main types of loops:
  1. A **bounded `for` loop** in `loop.ts` that runs a maximum of 5 steps so the AI agent never runs infinitely.
  2. A **`while` loop** in `background.ts` to process incoming user commands sequentially from a queue."*
- **Code Reference:**
  - `loop.ts`: `for (let step = 0; step < MAX_STEPS; step++)` (Step boundary)
  - `background.ts`: `while (queue.length)` (Command queue drain)

---

### Q3. "What is a Guard Condition? Show one in your code."

- **Simple 2-line answer:**  
  _"A **guard condition** is an `if` check placed right at the beginning of a function or loop that stops execution immediately if something is wrong, preventing errors or crashes."_
- **Code Reference:**
  - In `loop.ts`: `if (signal.aborted) throw new DOMException('Aborted');` — if the user says 'stop', this guard halts execution immediately.
  - In `background.ts`: `if (running) return;` — prevents two queue workers from running at the same time.
  - In `prompts.ts`: `if (action.index < 0 || action.index >= candidates.length)` — stops invalid element clicks.

---

### Q4. "Explain your Language Understanding (JavaScript / TypeScript runtime)."

- **Simple 2-line answer:**  
  _"JavaScript is single-threaded and event-driven. Because API calls and DOM operations take time, we use `async/await` to handle asynchronous tasks non-blockingly without freezing the browser page."_
- **Extra point:** TypeScript gives us static types at compile time so we catch bugs before running the code.

---

### Q5. "Explain Modularity, Coupling, and Cohesion in your project (Minor Project IPC)."

- **Modularity:** _"We divided the project into separate single-purpose files: one for the UI (`hud.ts`), one for background coordination (`background.ts`), one for thinking (`loop.ts`), and one for tools (`tools.ts`)."_
- **High Cohesion:** _"Each file does only one job. For example, `llm.ts` only talks to the API and knows nothing about HTML or DOM elements."_
- **Low Coupling:** _"Files do not directly depend on each other's internal variables; they only share simple JSON message objects (`Candidate` array and step `{thought, action}`)."_

---

### Q6. "Explain your Collaboration Diagram / IPC (Major Project IPC)."

- **Simple 2-line answer:**  
  *"Because Chrome extensions separate the webpage and background into isolated processes, they communicate using Chrome message passing:
  1. User speaks -> Pill sends `runtime.sendMessage()` to Background Worker.
  2. Background Worker asks Page to scan controls using `tabs.sendMessage()`.
  3. Worker asks Gemini API for the next step.
  4. Worker commands Page to highlight and click the target element."*
- **Diagram Pointer:** Point to Section 4.1 in `SRS.md`.

---

### Q7. "What Libraries are you using? How does it relate to `<iostream.h>` and `<stdio.h>`?"

- **Our External Libraries / APIs:**  
  _"We use Chrome Extension Manifest V3 APIs (`chrome.tabs`, `chrome.runtime`), Google Gemini REST API (Server-Sent Events for streaming), and the Web Audio `MediaRecorder` API."_
- **Academic comparison to `<iostream.h>` / `<stdio.h>`:**  
  _"In C/C++, `<stdio.h>` and `<iostream.h>` handle basic input and output streams (`stdin`/`cin` and `stdout`/`cout`). In our project, user speech is our standard input stream, and our on-screen Pill HUD overlay is our standard output stream."_

---

### Q8. "Is at least 60% of your code complete and working?"

- **Simple 2-line answer:**  
  _"Yes, our project is over 80% complete. The complete core pipeline is already working live: voice input, DOM scanning, candidate ranking, AI ReAct planning, 400ms target highlighting, mechanical clicking, and user interruption."_
- **Proof:** Show Section 1 of `SRS.md` and trigger a live voice/type command on Google or YouTube.

---

### Q9. "Why did you choose Iterative Prototyping / ReAct methodology instead of Waterfall?"

- **Simple 2-line answer:**  
  _"Waterfall assumes all requirements and web pages are predictable. But real websites have dynamic DOMs and animations. Iterative Prototyping allowed us to build and test the perception-action loop immediately. ReAct ensures the agent decides one step at a time and adapts to what actually happens on the page."_

---

## 3. Quick 3-Step Live Demo Runbook

1. **Step 1 (Basic working):** Open Google -> Type or speak `"search for cats"` -> Watch pill show _Thinking_, highlight search box, type text, and press enter.
2. **Step 2 (Direct site opener):** Speak `"open youtube"` -> Direct opener bypasses LLM and opens YouTube instantly.
3. **Step 3 (Interrupt feature):** Start any search -> Click microphone or say `"stop"` -> Agent halts immediately in under 500ms without crashing.

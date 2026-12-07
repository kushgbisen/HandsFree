# Mid-Term Viva Preparation Guide — KUSHAGRA

**Role:** Team Lead · Core Agent Architecture · ReAct Loop · LLM Planning & Validation  
**Owned Files:** `loop.ts`, `prompts.ts`, `sites.ts`, `tasks.ts`  
**Shared Files:** `llm.ts`, `background.ts`

---

## 1. System Overview (How to Explain the Entire Project in 45 Seconds)

> _"HandsFree is an autonomous, voice-driven Chrome extension that lets users navigate and control any website hands-free. When a user speaks a command, our content script captures and transcribes the audio, scans interactive elements on the page, and hands them to our ReAct agent loop. The agent reasons about the page state, selects one validated action, highlights the element on the live DOM, executes it, and verifies the outcome—repeating up to 5 bounded steps. It requires no external server and operates safely with real-time user interruptibility."_

---

## 2. Your Technical Domain & Codebase Deep Dive

### A. The ReAct (Reason + Act) Loop (`loop.ts`)

- **What it does:** Rather than predicting 10 fragile steps upfront, the agent decides **one step at a time**.
- **The Cycle:**
  1. **Observe:** Calls `observeTab(tabId)` to retrieve the latest interactive DOM controls.
  2. **Rank:** `rankForGoal()` scores up to 200 elements against the goal text using keyword matching and input boosts, selecting the **top 15** (`SHORTLIST`).
  3. **Plan:** Sends the top 15 controls, previous history, and page title/URL to the LLM. The LLM streams its thinking to the HUD and returns `{ thought, action }`.
  4. **Validate:** `validateStep()` checks that the action uses an approved tool and points to a valid candidate index.
  5. **Act:** `highlightTab()` flashes a 400ms yellow pulse, then `actOn()` executes the click, fill, or scroll.
  6. **Verify:** Checks whether the goal was satisfied (URL change, title change, or `{ done: true }`).

### B. Guard Conditions & Loop Bounds (`loop.ts` & `prompts.ts`)

- **Bounded Steps:** `const MAX_STEPS = 5;` prevents infinite loops and runaway API costs.
- **Abort Signal Guard:** `throwIfAborted(signal);` checks `signal.aborted` before every asynchronous operation. If the user says "stop", execution halts within 500ms without memory leaks.
- **Bounds Checking Guard:** In `validateStep()`, checks `if (action.index < 0 || action.index >= candidates.length)` to guarantee the model cannot trigger out-of-range DOM errors.

### C. Heuristic Shortcuts (`sites.ts` & `tasks.ts`)

- **Direct Opener (`sites.ts`):** If a user says "open youtube", `matchOpenGoal()` recognizes direct navigation. It bypasses the LLM entirely, saving latency and tokens.
- **Task Splitting (`tasks.ts`):** `splitGoal()` parses compound commands ("open google and search for cats") into sequential tasks.

---

## 3. High-Priority Questions the Teacher Will Ask You

### Q1: "Why did you choose Iterative Prototyping and the ReAct pattern instead of Waterfall?"

- **Answer:**
  _"Waterfall assumes the requirements and environment are 100% predictable. But web pages are highly dynamic—elements load asynchronously, single-page apps change states, and layouts shift. With Iterative Prototyping and the ReAct pattern, the agent decides one step at a time, observes the live outcome on the page, and adapts. It also allowed us to test the perceive-act loop with a working prototype in the first week."_

### Q2: "Show me a Guard Condition in your code and explain why it is necessary."

- **Answer:**
  _"In `loop.ts`, right before calling the AI model and before tool execution, we check:  
  `throwIfAborted(signal);`  
  This is a guard condition. If the user clicks cancel or says 'stop', `signal.aborted` is true, so it throws an `AbortError` immediately. It stops wasted network calls and prevents the browser from clicking unwanted elements."_

### Q3: "Explain your Looping Conditions and how you ensure loop termination."

- **Answer:**
  _"In `loop.ts`, our main ReAct execution is governed by:  
  `for (let step = 0; step < MAX_STEPS; step++)`  
  The termination condition is `step >= 5` or an early exit when `localVerify()` or the model returns `{ done: true }`. This hard boundary strictly prevents infinite loops."_

### Q4: "What is your project's current completion percentage?"

- **Answer:**
  _"Our core functionality is approximately 82% complete. The complete voice-to-action pipeline—recording, DOM extraction, ranking, LLM planning, highlighting, native event execution, and verification—is fully functional and tested on live websites like Google and YouTube."_

---

## 4. Teammate Support Strategy (If Teammates Freeze)

- **If Vedant gets stuck on DOM scanning:**  
  Step in gently: _"As Vedant implemented in `content.ts`, we scan the page using semantic ARIA roles like 'button' and 'searchbox', assigning temporary index IDs so the model only has to choose a number."_
- **If Adarsh gets stuck on IPC:**  
  Step in gently: _"Adarsh designed the background service worker to act as the message hub, using `chrome.runtime.sendMessage` and `chrome.tabs.sendMessage` to pass JSON data across isolated processes."_

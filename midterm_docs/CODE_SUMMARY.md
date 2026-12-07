# Codebase Summary — HandsFree

This document provides a concise summary of every code file in the HandsFree project. It explains what each file does, its key functions, and its role in the system.

---

## Architecture Overview

HandsFree is a Chrome Extension built using **Manifest V3**. The browser environment is split into isolated execution worlds:

1. **Content Script (`content.ts`)**: Injected into the active web page. Senses the live DOM and directly manipulates web elements. Renders the on-screen Pill UI.
2. **Background Service Worker (`background.ts`, `loop.ts`, etc.)**: Runs in the background of the browser. Coordinates tasks, manages serial command queues, talks to the Gemini AI API, and maintains application state.
3. **Popup Interface (`popup.ts`, `popup.html`)**: The toolbar settings window where the user selects their AI provider and enters their API key.

---

## File-by-File Breakdown (`extension/src/`)

### 1. `loop.ts` — The ReAct Reasoning Engine

- **Primary Owner:** Kushagra
- **Purpose:** Implements the ReAct (Reason + Act) loop. It guides the AI agent through a cycle of observing the web page, picking an action, validating it, executing it, and verifying the result.
- **Key Functions:**
  - `runGoal(goal, tabId, signal)`: Main loop entry point. Runs up to 5 steps bounded by `MAX_STEPS`.
  - `rankForGoal(goal, candidates)`: Scores and ranks hundreds of DOM elements down to the top 15 most relevant elements so prompt size stays small.
  - `localVerify(...)`: Checks if the goal is already satisfied (e.g., URL change or expected page title) without calling the LLM.
  - `stepSignal(...)`: Sets request timeouts (12 seconds) combined with the user's abort signal.

### 2. `prompts.ts` — System Prompts & Validation

- **Primary Owner:** Kushagra
- **Purpose:** Defines the rules and schema for the LLM output and validates incoming decisions before execution.
- **Key Functions:**
  - `ACTOR_SYSTEM`: The system prompt instructing the AI to emit strictly formatted JSON: `{ thought: string, action: { tool, index?, value?, target? } }` or `{ done: true }`.
  - `validateStep(raw, candidates)`: Checks that the returned action is valid, the target element index exists within the candidate list, and values are non-empty.
  - `extractJson(text)`: Parses JSON cleanly even if wrapped inside markdown code fences.

### 3. `sites.ts` — Deterministic Site Launcher

- **Primary Owner:** Kushagra
- **Purpose:** Handles direct website navigation (e.g., "open youtube" or "open google") heuristically without making an expensive, slow LLM call.
- **Key Functions:**
  - `matchOpenGoal(goal)`: Extracts the site name if the user intent is purely navigational.
  - `resolveSite(name)`: Maps common site names to verified URLs (e.g., `"youtube"` -> `"https://www.youtube.com"`).

### 4. `tasks.ts` — Multi-Task Splitter

- **Primary Owner:** Kushagra
- **Purpose:** Deconstructs compound sentences into distinct sequential goals (e.g., `"open google and search for cats"` -> `["open google", "search for cats"]`).
- **Key Functions:**
  - `splitGoal(goal)`: Uses conjunction splitters (`and then`, `then`, `and`) while guarding against splitting quoted search queries.

---

### 5. `tools.ts` — Mechanical Browser Automation

- **Primary Owner:** Vedant
- **Purpose:** Provides the "hands" of the agent. Converts abstract action commands into real browser actions dispatched to the web page.
- **Key Functions:**
  - `observeTab(tabId)`: Asks the page content script to scan interactive elements and return candidates.
  - `actOn(tabId, action, candidate)`: Sends action commands (`click`, `fill`, `pressEnter`, `scroll`) to the content script.
  - `highlightTab(tabId, index)`: Commands the content script to display a yellow pulse glow on the target element for 400ms before acting.
  - `scrollOnce(tabId, direction)`: Dispatches smooth scrolling up or down on the page.

### 6. `content.ts` — Page Script (Observer & Executor)

- **Primary Owner:** Vedant (DOM Automation) & Adarsh (Pill UI & Audio)
- **Purpose:** The script injected directly into the user's active browser tab. Extracts interactive elements, manipulates the DOM, handles audio input, and displays the on-page overlay.
- **Key Functions:**
  - `observe()`: Scans the live DOM for visible, interactive elements (`<button>`, `<a>`, `<input>`, ARIA roles) up to 200 items.
  - `act(index, tool, value)`: Simulates realistic user clicks and keystrokes (focus, dispatch `keydown`, `input`, `keyup` events).
  - `highlight(index)`: Adds `.hf-highlight` CSS class to give the yellow outline.
  - `toggleMic()` / `startRecording()`: Captures user speech using `navigator.mediaDevices.getUserMedia` and `MediaRecorder`.
  - `injectHud()` / `setPillStatus()`: Creates and updates the floating UI card in the bottom-right corner.

---

### 7. `background.ts` — Service Worker Coordinator & IPC Router

- **Primary Owner:** Adarsh
- **Purpose:** The centralized coordinator running in the background. Manages task sequencing, handles user cancellations, and routes messages across processes.
- **Key Functions:**
  - `pumpQueue()`: Manages a serial task queue using a `while` loop so user commands never collide or execute out of order.
  - `currentAbort` / `runningController`: An `AbortController` that cancels the running task when the user speaks "stop" or clicks cancel.
  - `chrome.runtime.onConnect`: Listens for keepalive port connections from content scripts to ensure the service worker does not terminate mid-task.
  - `chrome.runtime.onMessage`: Central message router handling speech events, status updates, and commands.

### 8. `hud.ts` — HUD Message Dispatcher

- **Primary Owner:** Adarsh
- **Purpose:** A clean abstraction layer used by the background worker to dispatch visual updates to the floating UI card on the active tab.
- **Key Functions:**
  - `updateHud(tabId, patch)`: Sends a `tabs.sendMessage` call containing the latest status text, thinking step, mic state, or verification badge.

### 9. `llm.ts` — AI Provider & Network Client

- **Primary Owner:** Kushagra (API Client) & Adarsh (Speech Transcription)
- **Purpose:** Handles external HTTPS communication with Google Gemini or OpenAI-compatible endpoints using native `fetch`.
- **Key Functions:**
  - `streamLLM(...)`: Streams reasoning deltas from Gemini's `streamGenerateContent` API using Server-Sent Events (SSE).
  - `callLLM(...)`: Non-streaming fallback API call.
  - `transcribeAudio(blob, key)`: Sends recorded audio chunks from the microphone to the Gemini Multimodal Audio API to convert speech into text.
  - `validateKey(provider, key)`: Tests API key validity with a lightweight test prompt.

### 10. `popup.ts` / `popup.html` — Extension Configuration Window

- **Primary Owner:** Kushagra / Adarsh
- **Purpose:** Browser extension popup interface allowing users to configure their API key and choose their AI model provider.
- **Key Functions:**
  - Saves credentials into `chrome.storage.local`.
  - Performs live connectivity tests and renders a visual badge (Green: Connected, Red: Invalid Key).

# Mid-Term Viva Preparation Guide — ADARSH

**Role:** User Interface HUD · Speech Pipeline · Chrome IPC Message Routing · System Libraries  
**Owned Files:** `background.ts`, `hud.ts`, `content.ts` (Pill HUD & Audio Recording)  
**Shared Files:** `llm.ts` (Audio Transcription), `popup.ts`

---

## 1. System Overview (How to Explain Your Role in 30 Seconds)

> _"In HandsFree, I am responsible for the user interface, speech input, and the communication backbone. I built the floating on-page Pill HUD card that displays live thinking and mic states, the audio capture pipeline that records voice commands, and the background message routing system (IPC) that coordinates data flow between the webpage, the service worker, and external APIs."_

---

## 2. Your Technical Domain & Codebase Deep Dive

### A. The Floating Pill HUD (`hud.ts` & `content.ts`)

- **How it works:**
  1. `injectHud()` dynamically creates an overlay card (`#hf-hud`) in the bottom-right corner of the active tab with high CSS `z-index` so it floats above any website.
  2. Features: A status indicator dot (Green = ready, Yellow = busy), status line ("Observing...", "Planning...", "Verified"), streaming thought preview, live audio level bar, and an interactive mic button.
  3. `updateHud()` in `hud.ts` sends updates from the background worker to the HUD using `chrome.tabs.sendMessage`.

### B. Voice Input Pipeline (`content.ts` & `llm.ts`)

- **How it works:**
  1. `navigator.mediaDevices.getUserMedia({ audio: true })` captures raw audio from the user's microphone.
  2. An `AudioContext` and `ScriptProcessorNode` measure live audio levels (power) to display the animated volume bar and detect silence.
  3. A `MediaRecorder` collects audio data chunks into a lightweight WebM Blob.
  4. Once speech ends or silence is detected, `transcribeAudio()` in `llm.ts` streams the audio blob to Gemini's Multimodal Audio API to obtain the text transcript.

### C. Chrome Extension IPC Backbone (`background.ts`)

- **Isolated Worlds:** In Chrome extensions, the content script running on a webpage cannot access background extension APIs directly, and the background worker cannot touch the webpage DOM directly.
- **Message Channels:**
  - `chrome.runtime.sendMessage`: Sends user speech or typed text from the Pill UI to `background.ts`.
  - `chrome.tabs.sendMessage`: Dispatches observation and mechanical action requests from `background.ts` to `content.ts`.
  - `chrome.runtime.connect`: Opens a long-lived `'keepalive'` port so the background service worker is not killed by Chrome during multi-step tasks.
- **Serial Queue (`pumpQueue`):** Uses a `while` loop to process user commands one by one, preventing race conditions.

---

## 3. High-Priority Questions the Teacher Will Ask You

### Q1: "Explain Inter-Process Communication (IPC) and walk me through your Collaboration Diagram."

- **Answer:**  
  *"Chrome isolates the webpage and the background extension into separate processes for security. They communicate via asynchronous Chrome message passing:
  1. **Message 1 & 2:** The user speaks into the Pill HUD, which sends `runtime.sendMessage({ type: 'speech', text })` to the Background Service Worker.
  2. **Message 3:** The Worker queues the task and sends `tabs.sendMessage({ action: 'observe' })` to the page to scan interactive elements.
  3. **Message 4:** The Worker sends top candidates to the Gemini API and streams the AI's thoughts back to the Pill HUD.
  4. **Message 5 & 6:** The Worker sends `tabs.sendMessage({ action: 'act' })` to the page to highlight and click the target element.
  5. **Message 7 & 8:** The Worker verifies completion and sends a confirmation badge to the Pill HUD."*
- **Diagram Pointer:** Point to Section 4.1 in `SRS.md`.

### Q2: "Explain Modularity, Coupling, and Cohesion in your project (Minor Project IPC)."

- **Answer:**
  - _"**Modularity:** We divided the code into separate, single-purpose files (`content.ts`, `background.ts`, `loop.ts`, `hud.ts`, `tools.ts`)."_
  - _"**High Cohesion:** Each file does exactly one job. For instance, `hud.ts` only formats and sends UI updates; it doesn't know about DOM selectors or AI prompts."_
  - _"**Low Coupling:** Modules are loosely connected through clean JSON message contracts (`Candidate` array and `{thought, action}` objects). If we change how the UI looks, the AI planner doesn't break."_

### Q3: "What Libraries are you using? How does this relate to `<iostream.h>` and `<stdio.h>`?"

- **Answer:**
  - _"**Our External Libraries / APIs:** We use Chrome Manifest V3 APIs (`chrome.tabs`, `chrome.runtime`, `chrome.storage`), the Google Gemini REST API (SSE streaming), and the Web Audio `MediaRecorder` API."_
  - _"**Academic mapping to `<iostream.h>` and `<stdio.h>`:** In basic C/C++, `<stdio.h>` and `<iostream.h>` handle fundamental input and output streams (`stdin`/`cin` for keyboard input and `stdout`/`cout` for screen output). In HandsFree, our **standard input stream** is the microphone stream captured via `MediaRecorder`, and our **standard output stream** is the floating Pill HUD that renders visual feedback to the user."_

### Q4: "What is the `while` loop in `background.ts` doing?"

- **Answer:**  
  _"In `background.ts`, `pumpQueue()` uses:  
  `while (queue.length) { const item = queue.shift()!; await item.run(); }`  
  This is our serial execution queue. It ensures that if a user issues multiple commands, they are executed one after another in order, rather than conflicting simultaneously."_

---

## 4. Trap Questions & How to Avoid Getting Caught

- **Trap:** _"Why did you use `fetch` instead of the official Google AI npm SDK package?"_  
  **Safe Answer:** _"Official SDK packages bundle large dependencies that bloat the extension bundle and increase background startup latency. Using native `fetch` with standard Server-Sent Events (SSE) gives us direct control, zero extra bundle weight, and faster response times."_
- **Trap:** _"Doesn't Manifest V3 kill background scripts after 30 seconds?"_  
  **Safe Answer:** _"Yes, service workers go idle. That is why I implemented a `keepalive` Port connection in `content.ts` (`chrome.runtime.connect({ name: 'keepalive' })`). As long as an active task is running, the port maintains communication and prevents Chrome from terminating the service worker."_

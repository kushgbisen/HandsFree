# Mid-Term Viva Preparation Guide — VEDANT

**Role:** DOM Observation & Extraction · Mechanical Tools · Element Interaction & Highlighting  
**Owned Files:** `tools.ts`, `content.ts` (DOM Scanner, Highlighting, and Action Synthesizer)  
**Shared Files:** `prompts.ts` (Candidate Schema)

---

## 1. System Overview (How to Explain Your Role in 30 Seconds)

> _"In HandsFree, I am responsible for the agent's 'eyes' and 'hands'. My code scans the live webpage to extract all clickable buttons, input fields, and links using accessibility (ARIA) standards, without capturing unnecessary page clutter. Once the AI chooses an element, my tools highlight the target on screen with a yellow pulse and simulate real user clicks, typing, or scrolling."_

---

## 2. Your Technical Domain & Codebase Deep Dive

### A. The DOM Scanner ("The Eyes" — `content.ts`)

- **How it works:**  
  The function `observe()` scans elements on the active page:
  1. Searches for standard HTML elements (`<button>`, `<a>`, `<input>`, `<textarea>`, `<select>`) and ARIA interactive roles (`role="button"`, `role="link"`, `role="searchbox"`).
  2. Filters out elements that are invisible (`offsetParent === null`), disabled, hidden, or part of our own floating Pill overlay.
  3. Extracts a human-readable description using accessible names: `aria-label`, placeholder, title, button text, or associated `<label>`.
  4. Packs them into clean `Candidate` objects: `{ id, selector, description, role }`.

### B. Visual Highlighting ("The Feedback" — `content.ts`)

- **How it works:**  
  Before any element is clicked or filled, `highlight(index)` runs:
  1. Locates the DOM element matching the target index.
  2. Applies the CSS class `.hf-highlight` which injects a yellow outline (`outline: 3px solid #facc15`) and a pulsing animation.
  3. Holds the highlight for 400ms so the user can visually track what the AI is doing.

### C. Mechanical Tools ("The Hands" — `tools.ts` & `content.ts`)

- **Real Event Simulation:**  
  Many modern websites (like Google, YouTube, React apps) ignore simple `.value = text`. To make inputs actually work:
  1. `act()` focuses the input box.
  2. Sets the value using native prototype setters (`HTMLInputElement.prototype`).
  3. Dispatches realistic synthetic keyboard events: `keydown`, `input`, and `keyup`.
  4. For Enter key actions, `pressEnterKey()` dispatches a complete `KeyboardEvent('keydown', { key: 'Enter', keyCode: 13 })`.
  5. For scrolling, `scrollOnce()` smoothly scrolls the window by a fixed viewport ratio.

---

## 3. High-Priority Questions the Teacher Will Ask You

### Q1: "What is the difference between Function Declaration and Function Definition? Show both in your code."

- **Answer:**  
  _"A **declaration** specifies the function's signature—its name, parameters, and return type—establishing the contract. A **definition** contains the actual executable code block (the function body)."_
- **Code Pointers:**
  - **Declaration:** In `tools.ts`, the exported interface / type signature:  
    `export type CandidateObserver = (tabId: number) => Promise<Candidate[]>;`
  - **Definition:** In `tools.ts` (line 45):
    ```typescript
    export async function observeTab(tabId: number): Promise<Candidate[]> {
      const res = await chrome.tabs.sendMessage(tabId, { action: 'observe' });
      return res?.candidates ?? [];
    }
    ```

### Q2: "How does your system find elements on a webpage without knowing the HTML structure in advance?"

- **Answer:**  
  _"We do not rely on fragile hard-coded selectors (like XPath or specific class names). Instead, we query semantic HTML tags and W3C Accessible Rich Internet Applications (ARIA) roles. Every accessible website labels its interactive elements with roles like `button`, `link`, or `textbox`. We read these semantic roles and accessible names, which remain consistent even when website styles change."_

### Q3: "Why can't the AI model click the DOM elements directly? Why does it need `tools.ts`?"

- **Answer:**  
  _"Because of browser security and modularity. The AI model runs on an external server and only outputs text/JSON. Furthermore, the background extension script runs in an isolated process that cannot touch web page DOM nodes directly. `tools.ts` acts as the bridge that translates the AI's numerical decision into an IPC command sent to the content script, which executes the real synthetic click on the page."_

### Q4: "What happens if a webpage has 500 buttons? How do you prevent slowing down the AI?"

- **Answer:**  
  _"In `content.ts`, we cap the raw scan to a maximum of 200 visible, enabled elements. Then, Kushagra's ranking function (`rankForGoal`) scores and prunes them down to the top 15 most relevant candidates before sending them to the model. This keeps token usage and latency low."_

---

## 4. Trap Questions & How to Avoid Getting Caught

- **Trap:** _"Are you using Selenium or Puppeteer for browser automation?"_  
  **Safe Answer:** _"No, sir. Selenium and Puppeteer require an external server and open separate robot browser windows. Our project is a native Chrome Extension (Manifest V3) running directly in the user's active browser tabs using standard Chrome Web APIs."_
- **Trap:** _"What if an element is hidden or covered by a popup?"_  
  **Safe Answer:** _"Our `observe()` scanner filters out hidden elements by checking `offsetParent === null`, zero bounding rectangles, and computed visibility before candidates are generated."_

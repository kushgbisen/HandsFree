# Setup — Windows

Everything below is one command plus four clicks. No admin rights, no Visual
Studio build tools, no Python.

## Requirements

- Windows 10/11
- Internet for the first install only
- An API key for planning (**Google AI Studio** — free — or **OpenCode Go**)

## 1. Run the setup script

Double-click **`setup.bat`** in the repo root, or from a terminal:

```bat
cd "%USERPROFILE%\HandsFree"
setup.bat
```

It is self-contained (no PowerShell scripts to parse) and does the following:

| Step         | Action                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------- |
| Tools        | Verifies `git`, `node >= 20`, `npm`; installs what is missing via `winget`, falling back to `scoop` |
| Dependencies | `npm ci`                                                                                            |
| Browser      | `npx playwright install chromium` (headless tests and fallback)                                     |
| Extension    | `npm run build:extension` — compiles `extension/src/*.ts` to the `.js` the manifest loads           |
| Config       | Creates `.env` from `.env.example` if absent; asks for a key once if none is saved                  |
| Verify       | `npm run typecheck`, `npm run typecheck:extension`, `npm run build`                                 |
| Tests        | `npm test` (~1 minute, optional — Ctrl+C to skip)                                                   |
| Speech       | Checks the in-box Windows `System.Speech` engine for offline voice                                  |

Flags: `setup.bat /skiptools` (skip tool installation), `setup.bat /skiptests`.
Re-running is always safe.

## 2. Load the extension

1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select the `extension` folder
4. Open the HandsFree popup: choose a provider, paste the key, click **Save**
5. **Reload your open tabs** so the content script is injected

The pill appears at the bottom right of every page. Click the mic or type a
command.

> The popup's **Model** list is discovered from the provider. Prefer a
> `flash-lite`-class model: measured ~1 s per decision versus ~8 s for a
> `*-pro` reasoning model, which makes multi-step runs feel broken.

## 3. Optional: the localhost agent

The Chrome extension is the product. The Node server is an optional second
runtime that drives its own Playwright browser and exposes the same agent over
HTTP (`/command`, `/trace`, `/health`). There is no web UI.

```powershell
npm run dev          # starts on PORT, or the next free one
npm run preflight     # readiness check: key, browser, target sites
npm run demo          # rehearses commands through /command (no mic needed)
```

## Troubleshooting

| Symptom                             | Fix                                                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `git`/`node`/`npm` "not recognized" | Close the window, open a **new** terminal, run `setup.bat` again                                                         |
| Pill says **BASIC**                 | No key saved for the selected provider — open the popup and Save                                                         |
| Every step takes ~8 s               | The popup is on a slow reasoning model — pick a `flash-lite` model                                                       |
| `signal timed out`                  | Provider too slow or unreachable; the pill now names this explicitly                                                     |
| Voice does nothing                  | Gemini key needed for voice in the extension (OpenCode Go is text-only); on the server, Windows offline speech covers it |
| Extension changes not visible       | `npm run build:extension`, then reload the extension in `chrome://extensions`                                            |
| Port already in use                 | The server picks the next free port and prints it                                                                        |

## Before a demo

```powershell
npm run preflight
```

It verifies the model key with a real decision call, launches the browser,
checks the four demo sites are reachable, and flags sites that bot-block the
agent (`google.com` on a fresh IP, for example). See **README.md → Verified
behaviour** for the command set that has been measured end-to-end.

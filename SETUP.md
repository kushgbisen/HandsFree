# HandsFree — Setup Guide (Windows, fresh machine)

Repo: **https://github.com/kushgbisen/HandsFree** (public, default branch `dev`).
Product = the **Chrome extension** in `extension/` (voice + text control in your own
browser profile). The Node server in `src/` is an optional Playwright twin that exposes
the same agent over HTTP (`/command`, `/trace`, `/health`).

You need: Windows 10/11, PowerShell, internet for the first install only. After
setup, voice recognition runs **offline** (Windows System.Speech, or local Whisper).

> **No Python, no Visual Studio Build Tools needed.** Every native dependency ships
> prebuilt binaries (Playwright, onnxruntime, sharp, tokenizers). Scoop installs
> per-user with no admin rights; winget is the fallback.

## A. Bootstrap a bare machine (one paste)

Open PowerShell and paste this. It installs a package manager (Scoop preferred,
winget fallback), installs Git, clones the repo, then runs the full setup:

```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try { irm get.scoop.sh | iex } catch {}
if (Get-Command scoop -ErrorAction SilentlyContinue) { scoop install git }
elseif (Get-Command winget -ErrorAction SilentlyContinue) { winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements }
git clone -b dev https://github.com/kushgbisen/HandsFree.git "$HOME\HandsFree"
cd "$HOME\HandsFree"
.\setup\setup-all.ps1
```

Close and reopen PowerShell afterwards if any later command says it's missing.

## B. Full setup (one command)

Double-click **`setup.bat`** in the repo root, or from a terminal:

```bat
cd "%USERPROFILE%\HandsFree"
setup.bat
```

`setup.bat` is just a wrapper: it runs the same PowerShell chain below with
`-ExecutionPolicy Bypass` for that process only (nothing on your machine is changed),
passes any arguments through (`setup.bat -Branch main`), and keeps the window open so
you can read the result.

`setup.bat` is self-contained: it does **not** call the numbered `setup\*.ps1` files.
Those are legacy. They are UTF-8 without a BOM, which Windows PowerShell 5.1
mis-reads as ANSI and fails to parse (`Unexpected token ...`). If you want them
usable again, either run them with PowerShell 7 (`pwsh`) or re-save them as
UTF-8 **with BOM**.

This runs, in order:

| Script                           | Does                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `setup/00-install-tools.ps1`     | Scoop (or winget fallback), Git, Node LTS >= 20, Chrome — skips what's present                                |
| `setup/01-clone-and-install.ps1` | Clone/update + `npm ci` + **extension JS build** + Playwright Chromium + `.env` + key prompt                  |
| `setup/02-verify.ps1`            | Node, deps, Playwright Chromium, server typecheck/build, **extension typecheck/build**, Windows speech engine |
| `setup/03-warmup.ps1`            | Pre-downloads the local Whisper model (~40 MB) so `set speech to local` is instant                            |

Each script also runs standalone. Re-running is always safe. `01` will prompt you
to paste your **API key** (masked) — it's stored in `.env`.

## C. Start the demo

The demo is the **Chrome extension** — it runs in your own profile, with your own logins.

1. `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select the `extension` folder.
2. Open the popup: pick a provider (Google AI Studio or OpenCode Go), paste the key, **Save**.
   The Model dropdown fills itself from the provider — choose a `flash-lite`-class model (~1s per step).
3. Reload your open tabs. The pill appears bottom-right; tap the mic or type, e.g.
   `open news.ycombinator.com, then what is the title of the top story on this page?`

The localhost server is optional — it exposes the Playwright agent's API (`/command`, `/trace`,
`/health`) and there is no landing page any more:

```powershell
cd "$HOME\HandsFree"
npm run dev
```

Rehearse the same flows with zero mic/model risk:

```powershell
npm run demo
```

## D. Speech-to-text tiers (auto + live-switchable)

| Tier    | How                                   | Needs                                    |
| ------- | ------------------------------------- | ---------------------------------------- |
| Windows | `set speech to windows` (the default) | nothing — offline, in-box System.Speech  |
| Local   | `set speech to local`                 | Whisper tiny.en (~40 MB, cached by `03`) |
| Cloud   | `set speech to gemini` / `whisper`    | a key + internet (best accuracy)         |
| Browser | `set speech to browser`               | Chrome Web Speech API                    |

Switch by voice/typed command, the `/stt` endpoint, or the HUD dropdown.

## E. AI model (planner)

`01` sets `LLM_PROVIDER=opencode` and asks for your key. Default model is
`deepseek-v4-pro` (reliable); set `OPENCODE_MODEL=deepseek-v4.1-flash` for a faster
but slightly flakier planner.

## Daily workflow

```powershell
git pull            # stay current (dev branch)
npm ci              # only when package-lock.json changed
npm run dev
```

Commits follow Conventional Commits (`npm run commit`). Branch: `dev`.

## Troubleshooting

| Symptom                               | Fix                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------- |
| `scoop`/`git`/`node` "not recognized" | Open a NEW terminal (PATH), or re-run `setup-all.ps1`                                        |
| Scoop install failed                  | `00-install-tools.ps1` auto-falls back to winget; or install winget from the Microsoft Store |
| Script won't run (execution policy)   | `Set-ExecutionPolicy RemoteSigned -Scope CurrentUser -Force`                                 |
| `npm ci` fails                        | Node >= 20 required; re-run `00-install-tools.ps1`                                           |
| Mic transcribes nothing               | `set speech to windows` (or `local`); check Settings → Speech for English (US)               |
| Mic permission blocked                | Chrome → 🔒 → allow Microphone; reload the page                                              |
| Port 3000 in use (`npm run dev`)      | Old server still running — kill it, only one at a time                                       |
| Whisper slow on first `local` use     | Run `setup\03-warmup.ps1` (downloads the model once)                                         |

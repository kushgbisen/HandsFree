@echo off
rem ============================================================================
rem  HandsFree - complete, self-contained Windows setup.
rem
rem  This file needs NOTHING else. It does not call setup\*.ps1 (those files are
rem  UTF-8 without a BOM, which Windows PowerShell 5.1 mis-reads as ANSI and
rem  fails to parse). Everything here is plain ASCII + batch, plus a few
rem  single-line PowerShell calls that are passed as arguments (no file parsing).
rem
rem  Usage:  double-click setup.bat
rem          setup.bat /skiptools      (never install git/node/chrome)
rem          setup.bat /skiptests      (skip npm test)
rem ============================================================================
setlocal EnableExtensions
title HandsFree setup
pushd "%~dp0"

set "SKIPTOOLS="
set "SKIPTESTS="
if not "%~1"=="" for %%a in (%*) do (
  if /i "%%a"=="/skiptools" set "SKIPTOOLS=1"
  if /i "%%a"=="/skiptests" set "SKIPTESTS=1"
)

echo ============================================================================
echo   HandsFree - setup
echo   folder: %CD%
echo ============================================================================
echo.

rem ---------------------------------------------------------------- 0. tools
if defined SKIPTOOLS goto :have_tools

where git >nul 2>nul
if errorlevel 1 (
  call :install_one git
)
where node >nul 2>nul
if errorlevel 1 (
  call :install_one node
)
where npm >nul 2>nul
if errorlevel 1 (
  echo [FAIL] npm is still missing after installing Node.
  echo        Close this window, open a NEW terminal, and run setup.bat again.
  goto :fail
)

:have_tools
where node >nul 2>nul
if errorlevel 1 (
  echo [FAIL] Node.js not found on PATH.
  echo        Install Node 20 or newer from https://nodejs.org then re-run.
  goto :fail
)
where npm >nul 2>nul
if errorlevel 1 (
  echo [FAIL] npm not found on PATH. Reinstall Node.js 20+.
  goto :fail
)

for /f "tokens=1 delims=." %%v in ('node --version') do set "NODE_MAJOR=%%v"
set "NODE_MAJOR=%NODE_MAJOR:v=%"
if not defined NODE_MAJOR (
  echo [FAIL] Could not read the Node version.
  goto :fail
)
if %NODE_MAJOR% LSS 20 (
  echo [FAIL] Node %NODE_MAJOR% is too old. HandsFree needs Node 20 or newer.
  echo        Install the LTS build from https://nodejs.org then re-run.
  goto :fail
)
for /f "delims=" %%v in ('node --version') do echo   [OK] node %%v
for /f "delims=" %%v in ('npm --version') do echo   [OK] npm %%v
echo.

rem ------------------------------------------------------------- 1. packages
echo ==^> npm ci ^(clean, reproducible install^)
call npm ci
if errorlevel 1 (
  echo [FAIL] npm ci failed. Delete node_modules and package-lock.json, then re-run.
  goto :fail
)
echo   [OK] dependencies installed
echo.

rem ------------------------------------------------- 2. playwright chromium
echo ==^> Playwright Chromium ^(headless tests and fallback^)
call npx playwright install chromium
if errorlevel 1 (
  echo   [WARN] Chromium download failed. The extension does not need it;
  echo          only npm test and the headless agent do.
) else (
  echo   [OK] Chromium ready
)
echo.

rem ------------------------------------------------------ 3. extension build
echo ==^> Build the extension ^(manifest loads .js, never .ts^)
call npm run build:extension
if errorlevel 1 (
  echo [FAIL] extension build failed - see the TypeScript errors above.
  goto :fail
)
echo   [OK] extension\src\*.js compiled
echo.

rem ------------------------------------------------------------- 4. env file
echo ==^> .env
if exist ".env" (
  echo   [OK] .env already present, left untouched
) else (
  copy /y ".env.example" ".env" >nul
  echo   [OK] created .env from .env.example
)

rem ask for a key only when both provider keys are still empty
set "HASKEY="
powershell -NoProfile -Command "try { $s=Get-Content -Raw '.env'; if ($s -match '(?m)^\s*(AISTUDIO_API_KEY|OPENCODE_API_KEY|GOOGLE_API_KEY)\s*=\s*\S+') { 'yes' } } catch { }" > "%TEMP%\hf_key.txt" 2>nul
set /p HASKEY=<"%TEMP%\hf_key.txt"
del "%TEMP%\hf_key.txt" >nul 2>nul
if defined HASKEY (
  echo   [OK] an API key is already saved
) else (
  echo   No API key yet. The extension still opens pages and clicks, but cannot plan by itself.
  set /p "HFKEY=Paste an API key - Google AI Studio or OpenCode Go - or press Enter to skip: "
  if defined HFKEY (
    powershell -NoProfile -Command "try { $p='.env'; $s=Get-Content -Raw $p; if ($s -match '(?m)^\s*GEMINI_API_KEY=|^\s*AISTUDIO_API_KEY=') { $s=[regex]::Replace($s,'(?m)^#?\s*AISTUDIO_API_KEY\s*=.*','AISTUDIO_API_KEY='+$env:HFKEY) } else { $s=[regex]::Replace($s,'(?m)^#?\s*OPENCODE_API_KEY\s*=.*','OPENCODE_API_KEY='+$env:HFKEY) }; Set-Content -NoNewline -Encoding ascii $p $s } catch { }"
    echo   [OK] key written to .env
  ) else (
    echo   [WARN] skipped - paste a key into .env later
  )
)
echo.

rem --------------------------------------------------------------- 5. verify
echo ==^> Verify ^(typecheck, server build^)
call npm run typecheck
if errorlevel 1 (
  echo [FAIL] server typecheck failed.
  goto :fail
)
echo   [OK] server typecheck
call npm run typecheck:extension
if errorlevel 1 (
  echo [FAIL] extension typecheck failed.
  goto :fail
)
echo   [OK] extension typecheck
call npm run build
if errorlevel 1 (
  echo [FAIL] server build failed.
  goto :fail
)
echo   [OK] server build
echo.

if defined SKIPTESTS goto :after_tests
echo ==^> Tests ^(about a minute, optional - Ctrl+C to skip^)
call npm test
if errorlevel 1 (
  echo   [WARN] some tests failed. The extension still works; see the output above.
) else (
  echo   [OK] all tests passed
)
echo.
:after_tests

rem ------------------------------------------------- 6. offline speech check
echo ==^> Windows offline speech engine
powershell -NoProfile -Command "try { Add-Type -AssemblyName System.Speech; $r=New-Object System.Speech.Recognition.SpeechRecognitionEngine; $r.Dispose(); 'ok' } catch { 'no' }" > "%TEMP%\hf_stt.txt" 2>nul
set "STTOK="
for /f "usebackq delims=" %%l in ("%TEMP%\hf_stt.txt") do set "STTOK=%%l"
del "%TEMP%\hf_stt.txt" >nul 2>nul
if "%STTOK%"=="ok" (
  echo   [OK] System.Speech available - fully offline voice, no model download
) else (
  echo   [WARN] System.Speech not available. Voice still works through the
  echo          browser Web Speech API, or a cloud speech key.
)
echo.

rem ------------------------------------------------------------------ 7. done
echo ============================================================================
echo   Setup complete
echo ============================================================================
echo.
echo   1. Open  chrome://extensions  and switch on Developer mode
echo   2. Click "Load unpacked" and select:
echo        %CD%\extension
echo   3. Open the HandsFree popup, pick a provider, paste the key, click Save
echo      The Model list fills itself - choose a flash-lite class model
echo   4. Reload your open tabs, then use the pill at the bottom right
echo.
echo   Optional localhost API server:  npm run dev
echo   Readiness check before a demo:  npm run preflight
echo   Docs:                           SETUP.md
echo.
goto :end

rem --------------------------------------------------------------- helpers
:install_one
where winget >nul 2>nul
if errorlevel 1 goto :install_scoop
if /i "%~1"=="git" (
  winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements
) else (
  winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
  winget install --id Google.Chrome -e --accept-package-agreements --accept-source-agreements
)
goto :install_refresh

:install_scoop
where scoop >nul 2>nul
if errorlevel 1 (
  echo [FAIL] Neither winget nor scoop is available, so %~1 cannot be installed.
  echo        Install %~1 manually, then re-run setup.bat.
  exit /b 1
)
if /i "%~1"=="git" (
  scoop install git
) else (
  scoop bucket add extras
  scoop install nodejs-lts
  scoop install googlechrome
)

:install_refresh
echo   Refresh PATH in this window...
for /f "usebackq tokens=2,*" %%a in (`reg query "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment" /v Path 2^>nul`) do set "MACHINE_PATH=%%b"
for /f "usebackq tokens=2,*" %%a in (`reg query "HKCU\Environment" /v Path 2^>nul`) do set "USER_PATH=%%b"
if defined MACHINE_PATH set "PATH=%MACHINE_PATH%;%USER_PATH%"
exit /b 0

:fail
echo.
echo Setup stopped with an error. Fix the line above and run setup.bat again.
echo Re-running is always safe.
:end
popd
echo.
pause
endlocal

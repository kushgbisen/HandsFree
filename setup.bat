@echo off
rem ============================================================================
rem  HandsFree - one-command Windows setup
rem
rem  Double-click this file, or run it from a terminal:
rem      setup.bat
rem      setup.bat -Branch main
rem      setup.bat -TargetDir "%USERPROFILE%\HandsFree"
rem
rem  Everything it does lives in setup\*.ps1 - this wrapper only exists so the
rem  execution policy never gets in the way (bypassed per process, nothing is
rem  changed on your machine) and so a double-click does not close the window
rem  before you can read the result.
rem ============================================================================
setlocal EnableExtensions
title HandsFree - Windows setup
pushd "%~dp0"

echo ============================================================================
echo   HandsFree - one-command Windows setup
echo ============================================================================
echo   Installs: git/node/scoop (only if missing), npm dependencies, Playwright
echo   Chromium, the compiled extension JS, .env, then verifies everything.
echo.

where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo [FAIL] powershell.exe was not found. It ships with Windows 10/11.
  echo        If it is really missing, enable it and re-run this file.
  goto :fail
)

rem Windows PowerShell 5.1 on purpose: the offline speech check needs the
rem Desktop edition (Setup\02-verify.ps1 uses System.Speech).
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup\setup-all.ps1" %*
if errorlevel 1 (
  echo.
  echo [FAIL] Setup did not finish. Scroll up to the first error or [FAIL] line.
  goto :fail
)

echo.
echo ============================================================================
echo   Setup complete
echo ============================================================================
echo   1. Open chrome://extensions and switch on Developer mode
echo   2. Click "Load unpacked" and choose this folder:
echo        %~dp0extension
echo   3. Open the HandsFree popup, pick a provider, paste the key, then Save
echo      The Model list fills itself - prefer a flash-lite class model
echo   4. Reload your open tabs, then use the pill at the bottom right
echo.
echo   Optional localhost API server:  npm run dev
echo   Readiness check before a demo:  npm run preflight
echo   Docs:                           SETUP.md
echo.
goto :end

:fail
echo.
echo Setup stopped with an error - nothing was changed beyond what is listed above.
:end
popd
echo.
pause
endlocal

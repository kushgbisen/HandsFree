#Requires -Version 5.1
<#
.SYNOPSIS
  02 - Verifies a HandsFree checkout: Node version, dependencies, Playwright
  Chromium, TypeScript build, and the optional Windows offline speech engine.
.EXAMPLE
  .\setup\02-verify.ps1 -RepoDir "$HOME\HandsFree"
#>
param(
  [string]$RepoDir = (Split-Path $PSScriptRoot -Parent)
)
$ErrorActionPreference = 'Stop'

function Write-Step([string]$msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Write-Ok([string]$msg) { Write-Host "  [OK] $msg" -ForegroundColor Green }
function Write-Bad([string]$msg) { Write-Host "  [FAIL] $msg" -ForegroundColor Red }
function Write-Warn([string]$msg) { Write-Host "  [WARN] $msg" -ForegroundColor Yellow }

function Refresh-Path {
  $machine = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [System.Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}
Refresh-Path

$failed = $false
function Check([string]$name, [scriptblock]$fn) {
  Write-Step $name
  try {
    & $fn
    Write-Ok $name
  } catch {
    $failed = $true
    Write-Bad "$name -- $($_.Exception.Message)"
  }
}

Push-Location $RepoDir
try {
  Check 'node >= 20' {
    $v = (node --version) -replace '^v', ''
    if ([int]($v.Split('.')[0]) -lt 20) { throw "node v$v too old, need >= 20" }
    Write-Host "  node v$v / npm v$(npm --version)"
  }
  Write-Step '.env present'
  if (Test-Path (Join-Path $RepoDir '.env')) {
    Write-Ok '.env present'
  } else {
    Write-Warn 'no .env — the agent runs without AI. Copy .env.example to .env and add a key.'
  }
  Check 'node_modules present' {
    if (-not (Test-Path 'node_modules\.package-lock.json')) { throw 'run 01-clone-and-install first (npm ci)' }
  }
  Check 'playwright bundled chromium' {
    $pw = "$env:USERPROFILE\AppData\Local\ms-playwright"
    $chromium = if (Test-Path $pw) { Get-ChildItem $pw -Directory -Filter 'chromium-*' | Select-Object -First 1 }
    if (-not $chromium) { throw 'run `npx playwright install chromium` (headed demo uses system Chrome; this covers headless/tests)' }
    Write-Host "  $($chromium.Name)"
  }
  Check 'server typecheck' {
    npm run typecheck
  }
  Check 'server build' {
    npm run build
  }
  Check 'extension typecheck' {
    npm run typecheck:extension
  }
  Check 'extension build' {
    npm run build:extension
  }
} finally {
  Pop-Location
}

# --- Windows offline speech engine (soft check: demo works offline when present) ---
Write-Step 'Windows offline speech engine'
if ($env:OS -eq 'Windows_NT' -and $PSVersionTable.PSEdition -eq 'Desktop') {
  try {
    Add-Type -AssemblyName System.Speech
    $r = New-Object System.Speech.Recognition.SpeechRecognitionEngine
    $r.Dispose()
    Write-Ok 'System.Speech available — offline STT is ready (no model download)'
  } catch {
    Write-Warn 'System.Speech unavailable. Offline STT will not work until enabled.'
    Write-Host '        Fix: Settings -> Time & Language -> Speech -> install/enable English (United States).'
    Write-Host '        (Or use the local Whisper engine: `set speech to local` / .env STT_PROVIDER=local)'
  }
} else {
  Write-Host '  skipped (PowerShell Core or non-Windows) — use local Whisper or cloud STT.'
}

Write-Host ''
if ($failed) { throw 'VERIFY FAILED - fix the [FAIL] lines above and re-run.' }
Write-Ok 'Checks passed. Next: setup\03-warmup.ps1 (optional), then `npm run dev`.'

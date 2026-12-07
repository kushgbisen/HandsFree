#Requires -Version 5.1
<#
.SYNOPSIS
  00 - Installs every base tool HandsFree needs on Windows:
       Scoop (preferred, per-user) or winget fallback, Git, Node.js LTS (>=20),
       and Google Chrome. No admin rights required. No Python needed (nothing here compiles).
  Idempotent: skips anything already installed.
#>
$ErrorActionPreference = 'Stop'

function Write-Step([string]$msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Write-Ok([string]$msg) { Write-Host "  [OK] $msg" -ForegroundColor Green }
function Write-Skip([string]$msg) { Write-Host "  [SKIP] $msg" -ForegroundColor Yellow }
function Write-Bad([string]$msg) { Write-Host "  [FAIL] $msg" -ForegroundColor Red }

function Refresh-Path {
  $machine = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [System.Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}
function Has-Command([string]$name) {
  return $null -ne (Get-Command $name -ErrorAction SilentlyContinue)
}

# --- 1. Execution policy ---
Write-Step 'PowerShell execution policy'
try {
  Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force
  Write-Ok 'RemoteSigned (CurrentUser)'
} catch {
  Write-Bad $_.Exception.Message
}

# --- 2. Package manager: Scoop first (per-user, no admin), winget fallback ---
Write-Step 'Package manager (Scoop preferred, winget fallback)'
$scoopOk = Has-Command 'scoop'
if (-not $scoopOk) {
  Write-Host '  Installing Scoop (per-user, no admin)...'
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-RestMethod get.scoop.sh | Invoke-Expression
    Refresh-Path
    $scoopOk = Has-Command 'scoop'
  } catch {
    $scoopOk = $false
  }
}
if ($scoopOk) {
  Write-Ok "scoop $(scoop --version)"
} elseif (Has-Command 'winget') {
  Write-Ok "scoop unavailable — using winget $(winget --version)"
} else {
  Write-Bad 'Neither scoop nor winget could be installed. Install one manually and re-run.'
}

function Ensure-Tool([string]$name, [string]$scoopPkg, [string]$wingetId) {
  if (Has-Command $name) { Write-Skip "$name already installed"; return }
  if ($scoopOk) {
    Write-Host "  scoop install $scoopPkg ..."
    scoop install $scoopPkg | Out-Host
    Refresh-Path
    if (Has-Command $name) { Write-Ok "$name via scoop"; return }
  }
  if (Has-Command 'winget') {
    Write-Host "  winget install $wingetId ..."
    winget install --id $wingetId -e --accept-package-agreements --accept-source-agreements --silent | Out-Host
    Refresh-Path
    if (Has-Command $name) { Write-Ok "$name via winget"; return }
  }
  throw "Failed to install $name — install it manually and re-run."
}

# --- 3. Git ---
Write-Step 'Git'
Ensure-Tool 'git' 'git' 'Git.Git'

# --- 4. Node.js LTS (>= 20) ---
Write-Step 'Node.js LTS'
Ensure-Tool 'node' 'nodejs-lts' 'OpenJS.NodeJS.LTS'
$nodeMajor = [int](((node --version) -replace '^v', '').Split('.')[0])
if ($nodeMajor -lt 20) {
  throw "node v$((node --version)) is too old — HandsFree needs Node >= 20"
}
Write-Ok "node $(node --version) / npm $(npm --version)"

# --- 5. Google Chrome (Playwright headed demo uses the system Chrome channel) ---
Write-Step 'Google Chrome'
$chromePaths = @(
  "$env:USERPROFILE\scoop\apps\googlechrome\current\chrome.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
)
$foundChrome = $chromePaths | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($foundChrome) {
  Write-Skip "chrome already installed ($foundChrome)"
} elseif ($scoopOk) {
  $buckets = scoop bucket list 2>$null
  if ($buckets -notmatch 'extras') { scoop bucket add extras }
  scoop install googlechrome | Out-Host
  Write-Ok 'chrome via scoop'
} elseif (Has-Command 'winget') {
  winget install --id Google.Chrome -e --accept-package-agreements --accept-source-agreements --silent | Out-Host
  Write-Ok 'chrome via winget'
} else {
  Write-Bad 'Chrome not installed — the headed demo needs it (headless still works with bundled Chromium).'
}

Refresh-Path
Write-Host ''
Write-Ok 'Base tools ready. Open a NEW terminal if a later step says a command is missing.'

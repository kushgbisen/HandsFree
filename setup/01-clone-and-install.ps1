#Requires -Version 5.1
<#
.SYNOPSIS
  01 - Clones HandsFree (or updates an existing clone), installs npm deps,
  downloads the bundled Playwright Chromium, and creates .env wired for
  OpenCode Go. Also offers to paste the API key interactively.
.EXAMPLE
  .\setup\01-clone-and-install.ps1 -TargetDir "$HOME\HandsFree"
#>
param(
  [string]$RepoUrl = 'https://github.com/kushgbisen/HandsFree.git',
  [string]$Branch = 'dev',
  [string]$TargetDir = "$HOME\HandsFree"
)
$ErrorActionPreference = 'Stop'

function Write-Step([string]$msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Write-Ok([string]$msg) { Write-Host "  [OK] $msg" -ForegroundColor Green }

function Refresh-Path {
  $machine = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [System.Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}
Refresh-Path

if ($null -eq (Get-Command git -ErrorAction SilentlyContinue)) {
  throw 'git not found. Run setup\00-install-tools.ps1 first (or open a NEW terminal).'
}
if ($null -eq (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'node not found. Run setup\00-install-tools.ps1 first (or open a NEW terminal).'
}

# --- 1. Clone or update ---
Write-Step "Repo -> $TargetDir"
if ((Test-Path (Join-Path $TargetDir '.git')) -and (Test-Path (Join-Path $TargetDir '.git\HEAD'))) {
  Write-Host '  Existing clone found, pulling latest...'
  git -C $TargetDir fetch origin
  git -C $TargetDir checkout $Branch
  git -C $TargetDir pull --ff-only origin $Branch
  Write-Ok "updated $(git -C $TargetDir rev-parse --short HEAD)"
} elseif ((Test-Path $TargetDir) -and ((Get-ChildItem $TargetDir -Force | Measure-Object).Count -gt 0)) {
  throw "Target $TargetDir exists and is not empty (and not a git clone). Pick another -TargetDir."
} else {
  git clone -b $Branch $RepoUrl $TargetDir
  Write-Ok "cloned branch $Branch"
}

# --- 2. npm dependencies (clean, reproducible) ---
Write-Step 'npm dependencies (npm ci)'
Push-Location $TargetDir
try {
  npm ci
  Write-Ok 'node_modules installed (includes @huggingface/transformers + prebuilt onnxruntime)'
} finally {
  Pop-Location
}

# --- 2b. Compiled extension JS: manifest.json loads .js, never .ts ---
Write-Step 'Build extension JS'
Push-Location $TargetDir
try {
  npm run build:extension
  Write-Ok 'extension/src/*.js compiled from TypeScript (reload the extension in chrome://extensions)'
} finally {
  Pop-Location
}

# --- 3. Playwright bundled Chromium (headless tests + fallback; headed demo uses system Chrome) ---
Write-Step 'Playwright Chromium'
Push-Location $TargetDir
try {
  npx playwright install chromium | Out-Host
  Write-Ok 'bundled Chromium installed'
} finally {
  Pop-Location
}

# --- 4. .env ---
Write-Step '.env (provider + keys)'
$envFile = Join-Path $TargetDir '.env'
$envNodePath = $envFile.Replace('\', '/')
if (Test-Path $envFile) {
  Write-Host '  .env already exists, leaving it alone.'
} else {
  Copy-Item (Join-Path $TargetDir '.env.example') $envFile
  Write-Ok 'created .env from .env.example'
}
# Pick the provider with Node (UTF-8, no BOM — avoids PowerShell Set-Content quirks).
# Gemini wins when its key exists: ~1s per decision vs ~8s for a *-pro reasoning model.
# The OpenCode default model is pinned to a fast one so a fresh install never times out.
node -e "const fs=require('fs');const f='$envNodePath';let s=fs.readFileSync(f,'utf8');const provider=/^AISTUDIO_API_KEY=.+/m.test(s)?'aistudio':'opencode';s=s.split(/\r?\n/).map(l=>/^#?\s*LLM_PROVIDER=/.test(l)?'LLM_PROVIDER='+provider:/^#?\s*OPENCODE_MODEL=/.test(l)?'OPENCODE_MODEL=glm-5.3-flash':l).join('\n');fs.writeFileSync(f,s);console.log('  LLM_PROVIDER='+provider);"
Write-Ok 'provider configured (AISTUDIO_API_KEY present -> aistudio, else opencode)'

$key = Read-Host '  OpenCode Go API key (paste now, or Enter to skip)'
if ($key -and $key.Trim()) {
  $env:HF_KEY = $key.Trim()
  node -e "const fs=require('fs');const f='$envNodePath';let s=fs.readFileSync(f,'utf8');s=s.split(/\r?\n/).map(l=>/^#?\s*OPENCODE_API_KEY=/.test(l)?'OPENCODE_API_KEY='+process.env.HF_KEY:l).join('\n');fs.writeFileSync(f,s);"
  Remove-Item Env:\HF_KEY -ErrorAction SilentlyContinue
  Write-Ok 'OPENCODE_API_KEY saved to .env'
} else {
  Write-Host "  Skipped. Later paste your key into: $envFile" -ForegroundColor Yellow
}

Write-Host ''
Write-Host '  NEXT:' -ForegroundColor Yellow
Write-Host '    Run setup\02-verify.ps1 then setup\03-warmup.ps1 (or just setup-all.ps1).'
Write-Host '    Demo = the Chrome extension: chrome://extensions -> Developer mode -> Load unpacked -> extension\'
Write-Host '    Optional API server:  npm run dev'

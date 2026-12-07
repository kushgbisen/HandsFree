#Requires -Version 5.1
<#
.SYNOPSIS
  03 - Pre-downloads the local Whisper model (Xenova/whisper-tiny.en, ~40 MB)
  so the first `set speech to local` is instant instead of a one-time download.
  Optional: local STT still works lazily if you skip this step.
.EXAMPLE
  .\setup\03-warmup.ps1 -RepoDir "$HOME\HandsFree"
#>
param(
  [string]$RepoDir = (Split-Path $PSScriptRoot -Parent)
)
$ErrorActionPreference = 'Stop'

function Write-Step([string]$msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Write-Ok([string]$msg) { Write-Host "  [OK] $msg" -ForegroundColor Green }
function Write-Warn([string]$msg) { Write-Host "  [WARN] $msg" -ForegroundColor Yellow }

Push-Location $RepoDir
try {
  Write-Step 'Warm up local Whisper STT (one-time ~40 MB download)'
  if (-not (Test-Path 'node_modules\@huggingface\transformers')) {
    Write-Warn '@huggingface/transformers missing — run 01-clone-and-install first. Skipping.'
  } else {
    node --input-type=module -e "import('@huggingface/transformers').then(async m => { m.env.allowRemoteModels = true; await m.pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny.en'); console.log('whisper-tiny.en cached'); })"
    if ($LASTEXITCODE -ne 0) { throw 'Whisper model warm-up failed (check internet, then re-run).' }
    Write-Ok 'Whisper tiny.en cached — `set speech to local` will be fast'
  }
} finally {
  Pop-Location
}

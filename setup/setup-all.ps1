#Requires -Version 5.1
<#
.SYNOPSIS
  Full HandsFree setup on Windows in one command. Run from inside the clone:
    .\setup\setup-all.ps1
  or bootstrap a bare machine (see SETUP.md).
.EXAMPLE
  .\setup\setup-all.ps1 -TargetDir "$HOME\HandsFree"
#>
param(
  [string]$RepoUrl = 'https://github.com/kushgbisen/HandsFree.git',
  [string]$Branch = 'dev',
  [string]$TargetDir = (Split-Path $PSScriptRoot -Parent)
)
$ErrorActionPreference = 'Stop'

Write-Host 'HandsFree full setup' -ForegroundColor Cyan
Write-Host "  target: $TargetDir"

& (Join-Path $PSScriptRoot '00-install-tools.ps1')
& (Join-Path $PSScriptRoot '01-clone-and-install.ps1') -RepoUrl $RepoUrl -Branch $Branch -TargetDir $TargetDir
& (Join-Path $PSScriptRoot '02-verify.ps1') -RepoDir $TargetDir
& (Join-Path $PSScriptRoot '03-warmup.ps1') -RepoDir $TargetDir

Write-Host ''
Write-Host 'Setup complete.' -ForegroundColor Green
Write-Host '  Demo = the Chrome extension (runs in your own profile, with your logins):'
Write-Host '    1. chrome://extensions -> Developer mode -> Load unpacked -> select the extension folder'
Write-Host '    2. Open the popup, pick a provider, paste the key, Save (the Model list fills itself)'
Write-Host '    3. Reload your tabs; the pill appears bottom-right. Tap the mic or type.'
Write-Host ''
Write-Host '  Optional localhost API server (Playwright agent):'
Write-Host '    ' -NoNewline
Write-Host "cd `"$TargetDir`"; npm run dev" -ForegroundColor Yellow
Write-Host '    No landing page — drive it over HTTP (/command, /trace, /health).'
Write-Host '  Rehearse without a mic/model:  npm run demo'
Write-Host '  Details: SETUP.md'

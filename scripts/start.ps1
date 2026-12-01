# Starts Home Portal (node server.js) in the foreground, logging to logs\portal.log.
# Used by the scheduled task created with install.ps1 -Autostart. Safe to run by hand.
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Test-Path ".next\BUILD_ID")) {
    Write-Host "No build found - running npm run build ..."
    $env:NODE_OPTIONS = "--max-old-space-size=2048"
    npm run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# Port: environment variable, then .env, then default.
$port = $env:HOME_PORT
if (-not $port -and (Test-Path ".env")) {
    $m = Select-String -Path ".env" -Pattern '^\s*HOME_PORT\s*=\s*(\d+)' | Select-Object -First 1
    if ($m) { $port = $m.Matches[0].Groups[1].Value }
}
if (-not $port) { $port = "3101" }

if (Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction SilentlyContinue) {
    Write-Host "Port $port is already in use - Home Portal is probably already running."
    exit 0
}

New-Item -ItemType Directory -Force -Path "logs" | Out-Null
Write-Host "Home Portal starting on http://127.0.0.1:$port"
$p = Start-Process -FilePath "node" -ArgumentList "server.js" -WorkingDirectory $root `
    -RedirectStandardOutput "logs\portal.log" -RedirectStandardError "logs\portal-error.log" `
    -WindowStyle Hidden -PassThru -Wait
exit $p.ExitCode

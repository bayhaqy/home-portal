<#
.SYNOPSIS
  Installs Home Portal on Windows: checks Node.js, installs dependencies, builds, creates .env,
  optionally creates the first admin and a logon-autostart scheduled task (no elevation needed).

.PARAMETER Port           Port to listen on (default 3101).
.PARAMETER PublicOrigin   Public origin, e.g. https://home.example.com (optional).
.PARAMETER AdminUser      Create this admin user (a random password is printed once).
.PARAMETER Autostart      Register scheduled task "HomePortal-AutoStart" (runs at logon, current user, not elevated).
.PARAMETER SkipBuild      Skip "npm run build".
.PARAMETER Start          Start the portal in the background when finished.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -AdminUser admin -Autostart -Start
#>
[CmdletBinding()]
param(
  [int]$Port = 3101,
  [string]$PublicOrigin = "",
  [string]$AdminUser = "",
  [switch]$Autostart,
  [switch]$SkipBuild,
  [switch]$Start
)

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
Set-Location $Root
$MinNode = [version]"22.13.0"

function Step($m) { Write-Host "==> $m" -ForegroundColor Cyan }

# 1. Node.js ---------------------------------------------------------------------------
Step "Checking Node.js (>= $MinNode)"
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw "Node.js not found. Install Node.js $MinNode or newer from https://nodejs.org/ and re-run." }
$nv = [version](((& node -v).Trim()).TrimStart("v"))
if ($nv -lt $MinNode) { throw "Node.js $nv is too old; need $MinNode or newer." }
Write-Host "    node $nv"
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "npm not found on PATH." }

# 2. Dependencies ----------------------------------------------------------------------
Step "Installing dependencies (npm ci)"
if (Test-Path "package-lock.json") { npm ci } else { npm install }
if ($LASTEXITCODE -ne 0) { throw "npm install failed (native modules such as node-pty may need the Visual Studio Build Tools if no prebuilt binary matches your Node version)." }

# 3. .env -------------------------------------------------------------------------------
Step "Preparing .env"
if (-not (Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
  $envText = Get-Content ".env" -Raw
  $envText = $envText -replace "(?m)^HOME_PORT=.*$", "HOME_PORT=$Port"
  if ($PublicOrigin) { $envText = $envText -replace "(?m)^HOME_PUBLIC_ORIGIN=.*$", "HOME_PUBLIC_ORIGIN=$PublicOrigin" }
  else { $envText = $envText -replace "(?m)^HOME_PUBLIC_ORIGIN=.*$", "HOME_PUBLIC_ORIGIN=" }
  Set-Content -Path ".env" -Value $envText -Encoding ASCII
  Write-Host "    created .env (edit it to enable optional features)"
} else {
  Write-Host "    .env already exists - left unchanged"
}

# 4. Build ------------------------------------------------------------------------------
if (-not $SkipBuild) {
  Step "Building (next build)"
  $env:NODE_OPTIONS = "--max-old-space-size=2048"
  npm run build
  if ($LASTEXITCODE -ne 0) { throw "Build failed." }
}

# 5. First admin ------------------------------------------------------------------------
if ($AdminUser) {
  Step "Creating admin user '$AdminUser'"
  node scripts/setup-admin.js $AdminUser
} else {
  Write-Host "No admin created. Create one with:  npm run setup-admin -- <username> [password]" -ForegroundColor Yellow
}

# 6. Autostart (non-elevated scheduled task) -------------------------------------------
if ($Autostart) {
  Step "Registering scheduled task HomePortal-AutoStart (at logon, current user, not elevated)"
  try {
    $userId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $action = New-ScheduledTaskAction -Execute "powershell.exe" `
      -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Root\scripts\start.ps1`"" `
      -WorkingDirectory $Root
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
    $principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
      -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew `
      -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    Register-ScheduledTask -TaskName "HomePortal-AutoStart" -Action $action -Trigger $trigger `
      -Principal $principal -Settings $settings -Description "Starts Home Portal at logon" -Force | Out-Null
    Write-Host "    registered. Remove with: Unregister-ScheduledTask -TaskName HomePortal-AutoStart -Confirm:`$false"
  } catch {
    Write-Warning "Could not register the scheduled task: $($_.Exception.Message)"
    Write-Warning "Alternative: put a shortcut to scripts\start.ps1 in shell:startup."
  }
}

# 7. Start ------------------------------------------------------------------------------
if ($Start) {
  Step "Starting Home Portal"
  Start-Process -FilePath "powershell.exe" -WindowStyle Hidden `
    -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$Root\scripts\start.ps1`""
}

Write-Host ""
Write-Host "Done. Start manually with:  npm start   (or scripts\start.ps1)" -ForegroundColor Green
Write-Host "Open http://127.0.0.1:$Port and sign in."

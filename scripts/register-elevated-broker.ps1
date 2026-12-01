<#
.SYNOPSIS
  Registers (or removes) the scheduled task "HomePortal-ElevatedBroker" that
  enables "Run as administrator" tabs in the web terminal of home.example.com.

.DESCRIPTION
  WHAT IT DOES
    Creates a Task Scheduler task that, at logon of the CURRENT user, starts
        "C:\Program Files\nodejs\node.exe" server\elevated-broker.js
    with "Run with highest privileges" (elevated, no UAC prompt), hidden, no
    execution time limit, restarted automatically if it crashes. Working
    directory = the app root (the folder above this script).

    The broker listens ONLY on 127.0.0.1:3102. The portal (server.js, not
    elevated) talks to it with a random shared secret stored in
    data\broker.secret (created by the broker on first start, ACL limited to
    you, SYSTEM and Administrators). The broker rejects browser requests
    (any Origin header), spawns only allowlisted shells (powershell.exe,
    cmd.exe, pwsh.exe) with fixed arguments, and kills each shell when the
    portal disconnects it.

  SECURITY TRADE-OFF (read before running)
    After this, anyone who can log in to the portal as role "admin" WITH MFA
    enabled can get an administrator shell on this PC from the internet,
    without a UAC prompt. The protection is: Cloudflare Tunnel + portal login +
    MFA + role check + audit log (terminal.open with severity "warning",
    every submitted command as terminal.command). Any local process running as
    you that can read data\broker.secret can also ask the broker for an
    elevated shell, i.e. this effectively removes the UAC boundary for your
    account. If you do not need admin shells remotely, do not run this, or
    remove it again with -Unregister.

  HOW TO RUN (manually, by the owner)
    1. Open PowerShell as Administrator (right-click > Run as administrator).
    2. cd <folder where Home Portal is installed>
    3. powershell -ExecutionPolicy Bypass -File .\scripts\register-elevated-broker.ps1
       (add -Unregister to remove the task and stop the broker)
    The task is started immediately after registration; no reboot needed.

.PARAMETER Unregister
  Stop and delete the scheduled task (data\broker.secret is left in place;
  delete it manually if you want to rotate the secret).
#>
[CmdletBinding()]
param(
  [switch]$Unregister
)

$ErrorActionPreference = 'Stop'
$TaskName = 'HomePortal-ElevatedBroker'
$NodeExe  = 'C:\Program Files\nodejs\node.exe'
$AppRoot  = Split-Path -Parent $PSScriptRoot
$Script   = Join-Path $AppRoot 'server\elevated-broker.js'

$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Error 'Jalankan skrip ini dari PowerShell "Run as administrator".'
  exit 1
}

if ($Unregister) {
  $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($t) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Task '$TaskName' dihapus. Mode administrator terminal nonaktif."
  } else {
    Write-Host "Task '$TaskName' tidak ditemukan."
  }
  exit 0
}

if (-not (Test-Path -LiteralPath $NodeExe)) { Write-Error "node.exe tidak ditemukan: $NodeExe"; exit 1 }
if (-not (Test-Path -LiteralPath $Script))  { Write-Error "Broker tidak ditemukan: $Script"; exit 1 }

# The interactive user (the one who owns the portal), even when this console
# was elevated with a different admin account it should be the same person.
$UserId = [Security.Principal.WindowsIdentity]::GetCurrent().Name

$action = New-ScheduledTaskAction -Execute $NodeExe `
  -Argument ('"{0}"' -f $Script) `
  -WorkingDirectory $AppRoot

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $UserId

$taskPrincipal = New-ScheduledTaskPrincipal -UserId $UserId -LogonType Interactive -RunLevel Highest

$settings = New-ScheduledTaskSettingsSet `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -Hidden

Register-ScheduledTask -TaskName $TaskName `
  -Description 'Elevated terminal broker for home.example.com (127.0.0.1:3102). Remove with scripts\register-elevated-broker.ps1 -Unregister.' `
  -Action $action -Trigger $trigger -Principal $taskPrincipal -Settings $settings -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 3
$info = Get-ScheduledTask -TaskName $TaskName | Get-ScheduledTaskInfo
Write-Host "Task '$TaskName' terdaftar. Status terakhir: $($info.LastTaskResult)"
$listen = Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort 3102 -ErrorAction SilentlyContinue
if ($listen) {
  Write-Host 'Broker aktif di 127.0.0.1:3102. Buka ulang menu + di halaman Terminal.'
} else {
  Write-Warning "Broker belum terlihat di port 3102. Cek $AppRoot\data\elevated-broker.log"
}


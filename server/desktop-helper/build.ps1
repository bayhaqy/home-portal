# Builds DesktopHelper.exe (browser Remote Desktop helper) with the .NET
# Framework 4.x C# compiler that ships with Windows. server/desktop.js runs the
# same command automatically when the exe is missing or older than the source.
#   powershell -ExecutionPolicy Bypass -File server\desktop-helper\build.ps1
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
$src = Join-Path $dir 'DesktopHelper.cs'
$bin = Join-Path $dir 'bin'
New-Item -ItemType Directory -Force $bin | Out-Null
$tmp = Join-Path $bin 'DesktopHelper.new.exe'
$out = Join-Path $bin 'DesktopHelper.exe'
& $csc /nologo /optimize+ /unsafe /target:winexe /platform:anycpu "/out:$tmp" /r:System.Drawing.dll /r:System.Windows.Forms.dll $src
if ($LASTEXITCODE -ne 0) { throw "csc failed ($LASTEXITCODE)" }
Move-Item -Force $tmp $out
Write-Host "Built $out"

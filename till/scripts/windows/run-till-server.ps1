# Starts the till's own server (the program that serves the till screens and passes calls to the branch server) and keeps it running.
# The scheduled task made by install-till-server.ps1 runs this at boot. It is restarted a few seconds after it stops, for whatever
# reason. Logs: <data folder>\logs\till.log (what it says), till.err.log (its errors) and launcher.log (this script).
param(
    [string]$DataDir = 'C:\POS\till',
    [string]$AppDir = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
    [string]$NodeExe = '',
    [int]$Port = 8080,
    [string]$HostAddress = '127.0.0.1',
    [string]$BranchServer = '',
    [string]$AllowedHosts = ''
)

$ErrorActionPreference = 'Stop'

if (-not $NodeExe) { $NodeExe = (Get-Command node -ErrorAction Stop).Source }
if (-not (Test-Path (Join-Path $AppDir 'web\dist\index.html'))) { throw "The till screens are not built: run 'npm run build' in $AppDir first." }

$logDir = Join-Path $DataDir 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$out = Join-Path $logDir 'till.log'
$err = Join-Path $logDir 'till.err.log'
$launcher = Join-Path $logDir 'launcher.log'

function Write-Launcher([string]$text) {
    Add-Content -Path $launcher -Value ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $text)
}

# Keep each log from growing for ever: past 20 MB the old one is set aside (one generation is kept).
function Rotate([string]$path) {
    if ((Test-Path $path) -and ((Get-Item $path).Length -gt 20MB)) {
        Move-Item -Force $path "$path.old"
    }
}

# The till server reads its settings from the environment of the process it starts in.
$env:PORT = "$Port"
$env:HOST = $HostAddress
$env:TILL_DATA_DIR = $DataDir
$env:WEB_DIST = (Join-Path $AppDir 'web\dist')
if ($BranchServer) { $env:BRANCH_SERVER_URL = $BranchServer }
if ($AllowedHosts) { $env:ALLOWED_HOSTS = $AllowedHosts }

$pidFile = Join-Path $DataDir 'till-server.pid'

# If this launcher was stopped (the task was stopped, or it crashed) its till server is still running and still holds the port. It
# wrote its process number to the pid file: stop exactly that process (and only if it is still our till server), so this start is not
# blocked by the previous one.
function Stop-OurOldServer {
    if (-not (Test-Path $pidFile)) { return }
    $old = 0
    if ([int]::TryParse(((Get-Content $pidFile -ErrorAction SilentlyContinue) -join '').Trim(), [ref]$old) -and $old -gt 0) {
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $old" -ErrorAction SilentlyContinue
        if ($proc -and $proc.Name -eq 'node.exe' -and $proc.CommandLine -like '*cli.ts serve*') {
            Write-Launcher "stopping the till server left running by an earlier start (process $old)"
            Stop-Process -Id $old -Force -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 1
        }
    }
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}

Write-Launcher 'launcher started'
while ($true) {
    Stop-OurOldServer
    # Something else on the port (an old copy, another program) would make the server stop at once, again and again: say so, and wait.
    $holder = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($holder) {
        $name = (Get-Process -Id $holder.OwningProcess -ErrorAction SilentlyContinue).ProcessName
        Write-Launcher "port $Port is held by '$name' (process $($holder.OwningProcess)); not starting the till server until it is free. Close that program or choose another -Port."
        Start-Sleep -Seconds 10
        continue
    }
    Rotate $out
    Rotate $err
    Write-Launcher 'starting the till server'
    # The working folder is the agent folder, where `npm run serve` runs it, so the relative paths in the program are the same.
    $p = Start-Process -FilePath $NodeExe `
        -ArgumentList @('--import', 'tsx', 'src/cli.ts', 'serve') `
        -WorkingDirectory (Join-Path $AppDir 'agent') `
        -NoNewWindow -PassThru `
        -RedirectStandardOutput $out -RedirectStandardError $err
    Set-Content -Path $pidFile -Value $p.Id
    $p.WaitForExit()
    Write-Launcher "the till server stopped (exit code $($p.ExitCode)); starting it again in 5 seconds"
    Start-Sleep -Seconds 5
}

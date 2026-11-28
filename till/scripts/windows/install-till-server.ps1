# Installs the till's own server on a till PC so that it starts by itself when Windows starts and starts again if it stops. It is the
# program that serves the till screens at http://localhost:8080 and passes the calls on to the branch server (docs/11-multi-branch.md 8.4).
# Run it once, in a PowerShell window opened as Administrator, on the till PC, after `npm install` and `npm run build` in the till folder:
#
#   powershell -ExecutionPolicy Bypass -File scripts\windows\install-till-server.ps1 [-BranchServer 192.168.1.10:3000]
#
# -BranchServer  the branch server's address, only the first time (you can also set it later on the till's own screen, which keeps it on this PC)
# -AllowedHosts  extra names this till answers to, separated by commas (rarely needed: it listens on this PC only)
# -DataDir       where it keeps its settings, the sale in doubt, the catalog copy and the hardware choices (default C:\POS\till). The print agent
#                installed by install-print-agent.ps1 reads the hardware choices from this SAME folder.
# -Port          default 8080
# -DryRun        shows every step and changes nothing
# -Uninstall     removes the startup task (the data folder is left alone)
#
# It runs as a Windows scheduled task named "Darwish POS till" that starts at boot, as the SYSTEM account (so it can use the printers
# installed for all users and the COM ports), and restarts the server if it stops. The folder it keeps data in is only readable by
# administrators and SYSTEM (it holds a sale that could not be sent yet). Nothing is opened on the network: it listens on this PC only.
# Then open http://localhost:8080 in the browser. See docs/07-operations.md.
param(
    [string]$InstallDir = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
    [string]$DataDir = 'C:\POS\till',
    [string]$BranchServer = '',
    [string]$AllowedHosts = '',
    [int]$Port = 8080,
    [switch]$Uninstall,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$TaskName = 'Darwish POS till'

function Step([string]$text, [scriptblock]$action) {
    if ($DryRun) { Write-Host "[dry run] $text" -ForegroundColor Cyan; return }
    Write-Host $text
    & $action
}

if (-not $DryRun) {
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $admin) { throw 'Open PowerShell as Administrator (right-click, Run as administrator) and run this again.' }
}

# ---------------------------------------------------------------- remove
if ($Uninstall) {
    Step "Stopping and removing the task '$TaskName'" {
        if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
            Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        }
        # A stopped task can leave its node process behind. Only ever stop the node.exe that runs the till server (never the print agent).
        foreach ($p in (Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue)) {
            if ($p.CommandLine -like '*cli.ts serve*') { Stop-Process -Id $p.ProcessId -Force }
        }
    }
    Write-Host "Done. The data folder $DataDir was not touched."
    return
}

# ---------------------------------------------------------------- checks
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw 'Node.js is not installed (or not on the PATH). Install Node.js 22 or newer for all users, then run this again.' }
# (Not `node -p "..."`: Windows PowerShell strips the quotes inside a command line passed to a program.)
$nodeVersion = (& $node.Source --version).Trim()
if ($nodeVersion -notmatch '^v(\d+)\.') { throw "Could not read the Node.js version (got '$nodeVersion')." }
if ([int]$Matches[1] -lt 22) { throw "Node.js 22 or newer is needed; this PC has $nodeVersion." }
if (-not (Test-Path (Join-Path $InstallDir 'node_modules'))) { throw "Run 'npm install' in $InstallDir first." }
if (-not (Test-Path (Join-Path $InstallDir 'web\dist\index.html'))) { throw "The till screens are not built. Run 'npm run build' in $InstallDir first." }
if ($Port -lt 1 -or $Port -gt 65535) { throw "-Port must be a number from 1 to 65535 (got $Port)." }
if ($BranchServer -and $BranchServer -match '\s') { throw "-BranchServer must be an address like 192.168.1.10:3000 (got '$BranchServer')." }

# ---------------------------------------------------------------- the data folder
Step "Making the data folder $DataDir (only administrators and SYSTEM may read it)" {
    New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
    & icacls $DataDir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)(F)' 'BUILTIN\Administrators:(OI)(CI)(F)' | Out-Null
}

# ---------------------------------------------------------------- the startup task
$launcher = Join-Path $InstallDir 'scripts\windows\run-till-server.ps1'
Step "Registering the startup task '$TaskName'" {
    $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$launcher`" -DataDir `"$DataDir`" -AppDir `"$InstallDir`" -NodeExe `"$($node.Source)`" -Port $Port"
    if ($BranchServer) { $arguments += " -BranchServer `"$BranchServer`"" }
    if ($AllowedHosts) { $arguments += " -AllowedHosts `"$AllowedHosts`"" }
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
        -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
        -Description 'Darwish Market POS till server (starts at boot, restarts if it stops)' -Force | Out-Null
}

Step 'Starting it now' { Start-ScheduledTask -TaskName $TaskName }

if (-not $DryRun) {
    $up = $false
    foreach ($i in 1..30) {
        Start-Sleep -Seconds 1
        try {
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/till/health" -TimeoutSec 2
            if ($health.status -eq 'ok') { $up = $true; break }
        } catch { }
    }
    if ($up) {
        Write-Host ''
        Write-Host "The till server is running and will start by itself when this PC starts." -ForegroundColor Green
        Write-Host "Next: open http://localhost:$Port in the browser on this PC."
        if (-not $health.configured) { Write-Host 'It does not know the branch server yet: press "Check the branch server address" on the sign-in page and type its address.' }
        Write-Host "The print agent (if this PC has one) reads the printer you choose on Settings > Hardware from $DataDir."
    } else {
        Write-Host "The till server did not answer within 30 seconds. Look at $DataDir\logs\till.err.log and launcher.log." -ForegroundColor Red
        exit 1
    }
}

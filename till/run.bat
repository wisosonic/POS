@echo off
rem ============================================================================================================
rem  Runs the TILL on this PC: the till's own server and the till screens (Vite) TOGETHER IN THIS WINDOW.
rem  Double-click it. The first time it installs what is missing (the internet is needed once).
rem  Lines are marked with the part they come from. Press Ctrl+C in this window to stop everything.
rem
rem  This is for TRYING and DEVELOPING on this PC. A real machine is set up with the scripts in scripts\windows
rem  (docs\07-operations.md). The same thing without this file:  node scripts\run-dev.mjs --open
rem  Options (set before running, or ignore them):
rem    RUNNER_NO_BROWSER=1   do not open the browser
rem    BRANCH_SERVER_URL=...   where the branch server is (default http://127.0.0.1:3000; what is typed in the till's settings wins)
rem ============================================================================================================
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title Till

echo.
echo  === Till ===
echo.

rem ---- 1. Node.js -------------------------------------------------------------------------------------------
where node >nul 2>nul
if errorlevel 1 (
  echo  Node.js is not installed. Install the LTS version from https://nodejs.org ^(version 22 or newer^),
  echo  then run this file again.
  goto :fail
)
for /f "tokens=1 delims=." %%v in ('node --version') do set "NODEMAJOR=%%v"
set "NODEMAJOR=%NODEMAJOR:v=%"
if %NODEMAJOR% LSS 22 (
  for /f %%v in ('node --version') do echo  This PC has Node.js %%v. Version 22 or newer is needed: https://nodejs.org
  goto :fail
)
for /f %%v in ('node --version') do echo  [ok] Node.js %%v

rem ---- 2. Requirements --------------------------------------------------------------------------------------
if not exist node_modules (
  echo  [..] First run: installing the requirements. This takes a few minutes and needs the internet.
  call npm install
  if errorlevel 1 (
    echo  The installation failed. Check the internet connection and run this file again.
    goto :fail
  )
) else (
  echo  [ok] Requirements are installed
)

rem ---- 3. The branch server ---------------------------------------------------------------------------------
rem The till talks to a branch server, which is a different project (branch-server\run.bat starts one on this PC).
curl --silent --fail --max-time 2 "http://127.0.0.1:3000/api/v1/healthz" >nul 2>nul
if errorlevel 1 (
  echo  [..] No branch server answers on this PC at 127.0.0.1:3000: the till will start, but cannot sell until it has one.
  echo       Start branch-server\run.bat in another window, or type another address on the till's sign-in screen.
) else (
  echo  [ok] A branch server answers on this PC
)

rem ---- the backend and the screen, together, in this window ---------------------------------------------------
echo.
node scripts\run-dev.mjs --open
echo.
echo  Everything is stopped.
endlocal
exit /b 0

:fail
echo.
echo  Stopped. Nothing is broken: fix the cause above and run this file again.
if not defined RUNNER_NO_BROWSER pause
endlocal
exit /b 1

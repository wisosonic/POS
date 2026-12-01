@echo off
rem ============================================================================================================
rem  Runs the online shop on this PC: its program and the storefront (Vite) TOGETHER IN THIS WINDOW.
rem  Double-click it. The first time it installs what is missing (the internet is needed once).
rem  Lines are marked with the part they come from. Press Ctrl+C in this window to stop everything.
rem
rem  This is for TRYING and DEVELOPING on this PC. The cloud server is set up as in docs\manuals\09-online-shop-installation.md
rem  The same thing without this file:  node scripts\run-dev.mjs --open
rem  Options (set before running, or ignore them):
rem    RUNNER_NO_BROWSER=1   do not open the browser
rem ============================================================================================================
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title Online shop

echo.
echo  === Online shop ===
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

rem ---- the program and the storefront, together, in this window ---------------------------------------------------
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

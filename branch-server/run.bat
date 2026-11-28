@echo off
rem ============================================================================================================
rem  Runs the BRANCH SERVER on this PC: the API and, when the till folder is next to this one, the till screens TOGETHER IN THIS WINDOW.
rem  Double-click it. The first time it installs what is missing (the internet is needed once) and prepares a database.
rem  Lines are marked with the part they come from. Press Ctrl+C in this window to stop everything.
rem
rem  This is for TRYING and DEVELOPING on this PC. A real machine is set up with the scripts in scripts\windows
rem  (docs\07-operations.md). The same thing without this file:  node scripts\run-dev.mjs --open
rem  Options (set before running, or ignore them):
rem    RUNNER_NO_BROWSER=1   do not open the browser
rem    RUNNER_PASSWORD=...   the admin password for a new database (at least 8 characters), instead of being asked
rem ============================================================================================================
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title Branch server

echo.
echo  === Branch server ===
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

rem ---- 3. The till screens (they live in the till project, next to this folder) ---------------------------------
if exist "..\till\web" (
  if not exist "..\till\node_modules" (
    echo  [..] The till screens are next to this folder: installing their requirements first.
    call npm install --prefix ..\till
    if errorlevel 1 (
      echo  The installation of the till screens failed.
      goto :fail
    )
  )
  echo  [ok] The till screens will start too ^(..\till^)
) else (
  echo  [..] The till folder is not next to this one: only the branch server will start.
)

rem ---- 4. A database ----------------------------------------------------------------------------------------
if exist "data\pos.db" (
  echo  [ok] Using the existing database: %CD%\data\pos.db
  goto :start
)
echo  [..] No database yet: making one.
set "PW=%RUNNER_PASSWORD%"
if not defined PW (
  echo.
  echo  Choose the password for the admin account ^(user name: admin^). At least 8 characters.
  echo  Avoid the characters  ^& ^| ^< ^> ^^ %% "  in it.
  set /p "PW=  Password (just press Enter for admin12345): "
)
if not defined PW set "PW=admin12345"
call npm run create-admin -- admin "%PW%"
if errorlevel 1 (
  echo  The admin account could not be made. The messages above say why ^(the password must be at least 8 characters^).
  goto :fail
)
echo  [ok] Admin account ready: user name  admin   password  %PW%
:start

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

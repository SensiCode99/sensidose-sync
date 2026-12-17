@echo off
title SensiDose Sync Bot
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed yet. Get the LTS version from https://nodejs.org and run me again. & pause & exit /b 1)
if not exist node_modules call npm install
:loop
node src\index.js
echo.
echo SensiDose Sync stopped - restarting in 10 seconds.
echo (Close this window if you want it stopped for good.)
timeout /t 10 /nobreak >nul
goto loop

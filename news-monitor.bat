@echo off
rem Security news monitor (this PC): checks news every 10 minutes and plays a sound for matching articles.
rem Dashboard: http://127.0.0.1:4840/   Closing this window stops the monitor.
setlocal
cd /d "%~dp0"
chcp 65001 >nul
where node >nul 2>nul
if errorlevel 1 goto nonode
title Security News Monitor
node src\cli.mjs monitor %*
if errorlevel 1 pause
exit /b

:nonode
echo Node.js is not installed. Install Node.js 22 or later from https://nodejs.org and run this file again.
pause
exit /b 1

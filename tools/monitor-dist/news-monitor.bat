@echo off
rem ==========================================================================
rem  Security news monitor - launcher of the distribution package
rem  (built by tools/package-monitor.mjs; the repository uses its own
rem  news-monitor.bat).
rem  Keep this file ASCII-only: cmd.exe reads .bat files in the system code
rem  page (949 on Korean Windows), so UTF-8 text here breaks the parser.
rem  Korean messages are printed by the program itself.
rem
rem  Usage:  news-monitor.bat                start and open the dashboard
rem          news-monitor.bat --no-open      start without opening a browser
rem          news-monitor.bat --port 4841    use another port
rem
rem  runtime\node.exe next to this file is used first, so nothing has to be
rem  installed. Without it, node from PATH (22 or later) is used.
rem  Closing this window stops the monitor.
rem  No parenthesized block below prints or uses the folder path: a path such
rem  as "C:\Program Files (x86)\..." would close the block early.
rem ==========================================================================
setlocal
title Security News Monitor
chcp 65001 >nul
rem pushd also works when this folder is on a network share (\\server\share).
pushd "%~dp0" || goto :nofolder

rem Double-clicking this file inside the zip runs it alone from a temp folder.
if exist "src\monitor\main.mjs" goto :findnode
echo.
echo [Security News Monitor] The program files were not found next to this file.
echo Extract the whole zip file to a folder first, then run news-monitor.bat
echo from the extracted folder.
echo.
popd
pause
endlocal & exit /b 1

:findnode
set "MONITOR_NODE=%CD%\runtime\node.exe"
if exist "%MONITOR_NODE%" goto :run
set "MONITOR_NODE=node"
where node >nul 2>nul
if not errorlevel 1 goto :run
echo.
echo [Security News Monitor] Node.js 22 or later is required.
echo Install the LTS version from https://nodejs.org and run this file again,
echo or use the package that includes Node.js (runtime folder).
echo.
popd
pause
endlocal & exit /b 1

:run
rem News feeds and the Claude API also trust the Windows certificate store
rem and use HTTP_PROXY or HTTPS_PROXY when they are set, for corporate
rem networks. The dashboard (127.0.0.1) never goes through a proxy.
rem Node.js versions without these features ignore the variables.
set "NODE_USE_SYSTEM_CA=1"
set "NODE_USE_ENV_PROXY=1"
if defined NO_PROXY set "NO_PROXY=%NO_PROXY%,"
set "NO_PROXY=%NO_PROXY%localhost,127.0.0.1,::1"
"%MONITOR_NODE%" src\monitor\main.mjs %*
rem Keep node's exit code: pause and endlocal would otherwise reset it to 0.
set "MONITOR_EXIT=%errorlevel%"
popd
if not "%MONITOR_EXIT%"=="0" (
  echo.
  pause
)
endlocal & exit /b %MONITOR_EXIT%

:nofolder
echo.
echo [Security News Monitor] Cannot open the folder that contains this file.
echo Copy the whole folder to a local folder and run it again.
echo.
pause
endlocal & exit /b 1

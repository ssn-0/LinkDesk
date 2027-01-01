@echo off
rem LinkDesk one-click launcher (pure ASCII to avoid encoding issues)
setlocal
cd /d "%~dp0"
title LinkDesk LAN Transfer Server

rem Check if server is already running on port 8080
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://localhost:8080/api/health' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if %errorlevel%==0 (
  echo LinkDesk is already running. Opening browser...
  start "" "http://localhost:8080"
  exit /b 0
)

if not exist "node_modules\express" (
  echo Installing dependencies from mirror...
  call npm install --registry=https://registry.npmmirror.com --no-audit --no-fund
  if errorlevel 1 (
    echo Failed to install dependencies. Please run npm install manually.
    pause
    exit /b 1
  )
)

echo Starting LinkDesk...
node server\index.js
if errorlevel 1 pause
endlocal

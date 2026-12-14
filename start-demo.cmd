@echo off
setlocal
cd /d "%~dp0"
docker info >nul 2>&1
if errorlevel 1 (
  echo Start Docker Desktop with Linux containers and run this file again.
  pause
  exit /b 1
)
docker compose up -d --wait --wait-timeout 240
if errorlevel 1 (
  docker compose logs --tail 10
  pause
  exit /b 1
)
start "" "http://127.0.0.1:8791/"

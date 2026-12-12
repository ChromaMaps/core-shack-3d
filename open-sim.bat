@echo off
cd /d "%~dp0"
echo Starting Virtual Core Logging Simulator (localhost for webcam head tracking)...
npx vite preview --port 4173 --open
pause

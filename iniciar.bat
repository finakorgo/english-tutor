@echo off
title English AI Tutor Launcher
echo Iniciando Backend (FastAPI + Whisper + Magnitude)...
start "Backend - English Tutor" cmd /k "cd /d C:\Projetos\English-tutor\backend && call venv\Scripts\activate.bat && python -m uvicorn main:app --reload"

echo Iniciando Frontend (React)...
start "Frontend - English Tutor" cmd /k "cd /d C:\Projetos\English-tutor\frontend && npm run dev"

timeout /t 4 >nul
start http://localhost:5173


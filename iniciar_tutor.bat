@echo off
chcp 65001 >nul
title Tutor AI Bilingue - Launcher
echo ==================================================
echo   Iniciando Tutor AI Bilingue (C:\Projetos\English-tutor)
echo ==================================================
echo.

echo [1/3] Liberando portas 8000 e 5173 caso estejam ocupadas...
for /f "tokens=5" %%a in ('netstat -aon ^| findstr :8000 ^| findstr LISTENING') do taskkill /f /pid %%a >nul 2>&1
for /f "tokens=5" %%a in ('netstat -aon ^| findstr :5173 ^| findstr LISTENING') do taskkill /f /pid %%a >nul 2>&1

echo [2/3] Iniciando Backend (FastAPI + Whisper)...
if exist "C:\Projetos\English-tutor\backend\venv\Scripts\activate.bat" (
    start "Backend - Tutor AI" cmd /k "cd /d C:\Projetos\English-tutor\backend && call venv\Scripts\activate.bat && uvicorn main:app --host 127.0.0.1 --port 8000"
) else if exist "C:\Projetos\English-tutor\backend\.venv\Scripts\activate.bat" (
    start "Backend - Tutor AI" cmd /k "cd /d C:\Projetos\English-tutor\backend && call .venv\Scripts\activate.bat && uvicorn main:app --host 127.0.0.1 --port 8000"
) else (
    echo [AVISO] Ambiente virtual nao encontrado, usando Python global...
    start "Backend - Tutor AI" cmd /k "cd /d C:\Projetos\English-tutor\backend && python -m uvicorn main:app --host 127.0.0.1 --port 8000"
)

echo [3/3] Iniciando Frontend (React + Vite)...
start "Frontend - Tutor AI" cmd /k "cd /d C:\Projetos\English-tutor\frontend && npm run dev"

timeout /t 4 >nul
start http://localhost:5173
echo.
echo Tudo pronto! Pode minimizar esta janela.

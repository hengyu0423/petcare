@echo off
title PawCare PetCam (auto-restart)
cd /d "%~dp0"

rem Backend API URL
set "PET_API_URL=https://pet-api-orcin.vercel.app"

rem Keep original imgsz (640) and unlimited FPS - GPU handles inference now.
rem Only set these if CPU is high on a machine without GPU:
rem   set "PET_YOLO_IMGSZ=416"
rem   set "PET_PROCESS_FPS=10"

rem GPU: auto uses NVIDIA CUDA if available, otherwise CPU
set "PET_YOLO_DEVICE=auto"

rem Limit OpenMP threads so the two cameras do not fight over all CPU cores
set "OMP_NUM_THREADS=2"

:loop
echo [%date% %time%] Starting pet cam (main.py)...
python main.py
echo [%date% %time%] pet cam stopped (exit code %errorlevel%). Restarting in 5 seconds... (close this window to stop)
timeout /t 5 /nobreak >nul
goto loop

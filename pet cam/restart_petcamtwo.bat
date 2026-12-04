@echo off
title PawCare PetCam 2 - Litter Box (auto-restart)
cd /d "%~dp0"

rem Same backend as Camera 1. Change this if you use a local API.
set "PET_API_URL=https://pet-api-orcin.vercel.app"

rem Web stream for the second camera (frontend defaults to this port)
set "PET_CAM_TWO_PORT=8001"

rem Keep original imgsz (640) and unlimited FPS - GPU handles inference now.
rem Only set these if CPU is high on a machine without GPU:
rem   set "PET_YOLO_IMGSZ=416"
rem   set "PET_PROCESS_FPS=10"

rem GPU: auto uses NVIDIA CUDA if available, otherwise CPU
set "PET_YOLO_DEVICE=auto"

rem Detection mode:
rem   any    = YOLO sees a cat OR the litter box area changes (default)
rem   motion = only "something occupies the litter box" (no species needed)
rem   yolo   = only when YOLO recognises a cat
rem set "PET_DETECT_MODE=motion"

rem Optional tweaks for the occupancy detector:
rem set "PET_OCCUPANCY_ENTER=0.08"   inside ROI, 8% different from background = occupied
rem set "PET_OCCUPANCY_DELTA=30"     pixel difference threshold (raise if IR noise triggers)
rem set "PET_MIN_DWELL=3"            seconds it must stay before counting a visit

rem Limit OpenMP threads so the two cameras do not fight over all CPU cores
set "OMP_NUM_THREADS=2"

:loop
echo [%date% %time%] Starting litter box camera (petcamtwo.py) on port %PET_CAM_TWO_PORT%...
python petcamtwo.py
echo [%date% %time%] petcamtwo stopped (exit code %errorlevel%). Restarting in 5 seconds... (close this window to stop)
timeout /t 5 /nobreak >nul
goto loop

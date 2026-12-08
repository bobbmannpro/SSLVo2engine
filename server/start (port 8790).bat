@echo off
title SSL VO2 Lab
cd /d "%~dp0"
set PY=python
where py >nul 2>nul && set PY=py
%PY% --version >nul 2>nul
if errorlevel 1 (
  echo Python is not installed on this computer.
  echo Install it from https://www.python.org/downloads/ and tick "Add python.exe to PATH", then run this again.
  pause
  exit /b
)
%PY% -c "import serial" >nul 2>nul
if errorlevel 1 (
  echo Installing the USB port reader - one time only...
  %PY% -m pip install --user pyserial
)
%PY% ssl_vo2_server.py --port 8790
pause

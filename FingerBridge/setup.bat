@echo off
chcp 65001 >nul
cd /d "%~dp0"

where py >nul 2>nul
if errorlevel 1 (
  echo 没有找到 Python 启动器 py。
  echo 请先安装 Python 3.14 64 位，并勾选 "Add python.exe to PATH"。
  pause
  exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
  echo [1/3] 创建虚拟环境 .venv ...
  py -3.14 -m venv .venv
  if errorlevel 1 (
    echo 创建虚拟环境失败，请确认已安装 Python 3.14 64 位。
    pause
    exit /b 1
  )
)

echo [2/3] 安装依赖 ...
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 (
  echo 依赖安装失败。若目标电脑不能上网，请参考 README 的离线 wheels 方式。
  pause
  exit /b 1
)

if not exist "models\hand_landmarker.task" (
  echo [3/3] 下载手部模型 ...
  ".venv\Scripts\python.exe" scripts\download_model.py
)

echo 启动 FingerBridge ...
".venv\Scripts\python.exe" app.py
pause

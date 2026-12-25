@echo off
chcp 65001 >nul
cd /d "%~dp0"

if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" app.py
  goto :end
)

if exist ".venv314c\Scripts\python.exe" (
  ".venv314c\Scripts\python.exe" app.py
  goto :end
)

where py >nul 2>nul
if %errorlevel%==0 (
  py -3 app.py
  goto :end
)

echo.
echo 没有找到 Python 环境，请先安装 Python 3.10+ 并执行:
echo     py -3 -m pip install -r requirements.txt
pause

:end

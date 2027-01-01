@echo off
chcp 65001 >nul
title ChingYangAgent (Port 18800)
cd /d "%~dp0server"

echo ========================================================
echo   ChingYangAgent (輕颺) - 浏览器静默接管中继服务
echo ========================================================
echo.
echo 正在检查 Python 环境与依赖...
python -c "import uvicorn, starlette, websockets, mcp, requests" 2>nul
if %errorlevel% neq 0 (
    echo [提示] 正在安装必要依赖 (uvicorn starlette websockets mcp requests)...
    python -m pip install -r ..\requirements.txt
)

echo.
echo [1] 启动中继服务在端口 18800...
echo [2] 请确保在浏览器中加载了扩展目录 (ChingYangAgent\extension)
echo [3] Web 控制台: http://127.0.0.1:18800
echo.

python server.py --port 18800
pause

@echo off
chcp 65001 >nul
title Lysmor 重启并验证
echo ============================================
echo  Lysmor 一键重启并验证（v0.1.2 插件装载）
echo ============================================
echo.
echo [1/4] 关闭 DeepSeek Harness ...
taskkill /F /IM "DeepSeek Harness.exe" /T >nul 2>&1
ping -n 4 127.0.0.1 >nul
echo [2/4] 检查鱼脑（8791）...
netstat -ano | find ":8791" | find "LISTENING" >nul
if not errorlevel 1 goto dsh
echo       鱼脑未运行，拉起中 ...
set "LYSMOR_DATA_DIR=D:\DSH-PLUGIN\Lysmor\data"
rem D-05：主动后果学习（被忽略要收敛）。依据 research-c §3.3.5
set "LYSMOR_OUTCOME_ENABLED=1"
set "LYSMOR_OUTCOME_APPLY=1"
start "lysmor-fish-brain" /MIN /D "D:\DSH-PLUGIN\Lysmor\runtime\fish_runtime\lifekernel" "C:\Users\Administrator\AppData\Local\Programs\Python\Python311\python.exe" -X utf8 standalone_webchat.py
ping -n 6 127.0.0.1 >nul
:dsh
echo [3/4] 重启 DeepSeek Harness（加载 lysmor-companion v0.1.2）...
start "" /D "D:\DSH" "D:\DSH\DeepSeek Harness.exe"
echo [4/4] 等待 20 秒后打开浏览器 ...
ping -n 21 127.0.0.1 >nul
start "" http://127.0.0.1:50054
echo.
echo 完成。验证清单：
echo   1. 任意会话输入框下方出现「🧠 理智」按钮 = 插件装载成功
echo   2. 点击按钮变金色 = 绝对理智开启；再点关闭
echo   3. 对话里说「开启绝对理智模式」= LLM 自主切换
echo   4. /lysmor 绑定她的会话；/rational 命令仍然可用
echo.
pause

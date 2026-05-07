@echo off
REM 启动隧道（绕过 PowerShell 执行策略）
REM
REM 用法：
REM   双击 tunnel.bat                    用默认 tunnel.config
REM   tunnel.bat vps1                    用 tunnel.config.vps1
REM   tunnel.bat all                     同时启动所有 tunnel.config*（每个一个新窗口）
chcp 65001 > nul
cd /d "%~dp0"

if "%~1"=="" (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tunnel.ps1"
) else (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tunnel.ps1" -Name "%~1"
)
pause

@echo off
REM 双击启动隧道（绕过 PowerShell 执行策略）
chcp 65001 > nul
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tunnel.ps1"
pause

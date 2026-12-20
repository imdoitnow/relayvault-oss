@echo off
setlocal
chcp 65001 >nul
set "RV_REMOVE=%~dp0scripts\remove-connect.mjs"
cd /d "%SystemRoot%" || exit /b 1
rem End this batch context before Node deletes the launcher itself.
(goto) 2>nul & node.exe "%RV_REMOVE%"

@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
where node.exe >nul 2>&1 || goto node
node -e "if(Number(process.versions.node.split('.')[0])!==24)process.exit(1)" || goto node
if /i "%~1"=="update" goto update
if /i "%~1"=="reconnect" goto reconnect
if /i "%~1"=="disconnect" goto disconnect
if /i "%~1"=="status" goto status
echo RelayVault - Windows Codex
if not exist "%LOCALAPPDATA%\RelayVault\device.dpapi" if not defined RELAY_SETUP_ORIGIN set /p "RELAY_SETUP_ORIGIN=Vault HTTPS origin (required): "
echo [1/3] Installing locked dependencies...
call npm.cmd ci --ignore-scripts --no-fund --no-audit || goto failed
echo [2/3] Checking Codex CLI...
where codex.exe >nul 2>&1 && goto ready
where codex.cmd >nul 2>&1 && goto ready
if exist "%LOCALAPPDATA%\RelayVault\tools\node_modules\.bin\codex.cmd" goto ready
call npm.cmd install --prefix "%LOCALAPPDATA%\RelayVault\tools" --ignore-scripts --no-audit --no-fund @openai/codex@0.179.0 || goto failed
:ready
echo [3/3] Authorizing and registering MCP...
node scripts\windows.mjs setup || goto failed
echo Restart Codex and open a new chat.
goto done
:update
node scripts\windows.mjs update "%~2" || goto failed
goto done
:status
node scripts\windows.mjs status || goto failed
goto done
:reconnect
set "RELAY_SETUP_ORIGIN="
set /p "RELAY_SETUP_ORIGIN=Confirm vault HTTPS origin for new pairing: "
if not defined RELAY_SETUP_ORIGIN goto failed
node scripts\windows.mjs reconnect || goto failed
goto done
:disconnect
node scripts\windows.mjs disconnect || goto failed
:done
if not defined RV_NONINTERACTIVE pause
exit /b 0
:node
echo Node.js 24 with npm is required. https://nodejs.org/
:failed
echo Setup did not finish. Check the message above.
if not defined RV_NONINTERACTIVE pause
exit /b 1

@echo off
setlocal
cd /d "%~dp0" || exit /b 1
node -e "if(process.platform!=='win32'||process.versions.node.split('.')[0]!=='24')process.exit(1)" || goto failed
if not exist scripts\pc.mjs goto failed
if exist node_modules (
  echo Use a fresh copy outside your existing RelayVault client.
  goto failed
)
node --input-type=module -e "import {windowsCheck} from './scripts/pc-pipe.mjs'; windowsCheck()" || goto failed
call npm.cmd ci --ignore-scripts --no-audit --no-fund || goto failed
node scripts\pc.mjs id || goto failed
echo Local test mode installed. See docs\pc.ko.md for separate owner and agent steps.
goto done
:failed
echo Install failed. Use a separate standard Windows account with Node.js 24.
if not defined RV_NONINTERACTIVE pause
exit /b 1
:done
if not defined RV_NONINTERACTIVE pause
exit /b 0

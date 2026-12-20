@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
if exist "%LOCALAPPDATA%\RelayVault\device.dpapi" goto existing
where node.exe >nul 2>&1 || goto node
node.exe -e "if (process.versions.node.split('.')[0] !== '24') process.exit(1)" || goto node
where codex.exe >nul 2>&1 || where codex.cmd >nul 2>&1 || goto codex
if /i "%~1"=="check" goto check
echo RelayVault 원격 연결 - 테스트 계정 전용
echo 현재 폴더를 유지하세요. 이 PC에 볼트 서비스는 설치하지 않습니다.
set "RELAY_SETUP_ORIGIN="
set /p "RELAY_SETUP_ORIGIN=관리자가 제공한 볼트 HTTPS 주소 (Enter 취소): "
if not defined RELAY_SETUP_ORIGIN exit /b 0
node.exe scripts\windows.mjs setup || goto failed
echo Codex를 다시 열고 새 대화에서 relayvault-browser 연결을 확인하세요.
goto done
:check
node.exe scripts\windows.mjs selftest || goto failed
goto done
:existing
where node.exe >nul 2>&1 && node.exe scripts\windows.mjs identity
echo 이 PC에 기존 기기 등록 파일이 있습니다. 재등록하지 않았습니다.
echo Codex에서 relayvault-browser의 허용 계정 수를 확인하세요.
echo 연결이 만료되었다면 기존 클라이언트에서 재연결하세요.
goto done
:node
echo Node.js 24가 필요합니다. 기존 Node 버전을 바꾸지 말고 통합 설치본을 이용할 수도 있습니다.
goto failed
:codex
echo Codex CLI를 찾지 못했습니다. Codex CLI 설치와 PATH를 확인하세요.
:failed
if not defined RV_NONINTERACTIVE pause
exit /b 1
:done
if not defined RV_NONINTERACTIVE pause
exit /b 0

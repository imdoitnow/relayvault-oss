# 자체 호스팅 클라이언트 연결

운영자가 관리하는 HTTPS 출처 하나를 먼저 확인한다. 아래의 https://vault.example.org 는 예시다. 루트 경로만 허용하며 사용자 이름, 비밀번호, 쿼리, 프래그먼트는 허용하지 않는다. 신뢰할 수 없는 설치 안내나 에이전트가 고른 주소에 서비스 토큰을 입력하지 않는다. [Linux 빠른 설치](quickstart.ko.md) 또는 [Docker 배포](../deploy/persistent.ko.md)는 새 서버를 구축하는 운영자에게만 필요하다.

## Windows Codex

기존 서버에는 [원격 연결 전용 ZIP](windows.ko.md)을 권장한다. `Connect-RelayVault.cmd`를 실행하고 확인한 HTTPS 주소를 입력한다.

소스 저장소에서 직접 설치할 때는 `Install-Windows.cmd`를 실행해 입력하거나 아래처럼 설치 창에서만 지정한다.

```powershell
$env:RELAY_SETUP_ORIGIN = "https://vault.example.org"
try { & .\Install-Windows.cmd } finally { Remove-Item Env:RELAY_SETUP_ORIGIN }
```

새 연결은 발급 서버와 서비스 토큰을 함께 DPAPI로 보호한다. 이후 설치 시 다른 주소를 지정하면 기존 토큰을 전송하기 전에 중단한다. 실행 중인 MCP에는 서버를 고르는 인수가 없다. 한 Windows 사용자에 연결 하나를 지원한다. 서버를 바꾸려면 기존 관리자 화면에서 권한을 폐기하고 설치 폴더에서 `node scripts/windows.mjs disconnect`를 실행한 후 새로 승인한다. 이전 버전에서 발급 서버가 기록되지 않은 기기 자격 증명은 거부한다. 구형 기기는 [Windows 재연결 절차](windows.ko.md#구형-기기-재연결)로 새 승인을 받는다. 이전 토큰을 다른 서버에 전송하지 않는다.

## CLI 및 Node.js SDK

[설치 절차](remote-qa.ko.md)에 따라 서버마다 새 RELAY_TOKEN_FILE 경로를 정한다. automation-install에서 서비스 토큰과 발급 서버 주소를 차례로 입력한다. 설치 파일은 현재 사용자만 읽을 수 있게 유지하고 주소나 토큰을 직접 편집하지 않는다. 원격 요청은 이 파일의 서버에만 보내며 리디렉션을 거부한다. 발급 서버 정보가 없는 구형 서비스 토큰 파일은 읽을 수 없다. 관리 화면에서 토큰을 교체하고 새 파일에 설치한다. 다른 서버의 원본 토큰을 파일에 직접 저장하면 안 된다. SDK의 credential 콜백을 사용하는 자체 호스트는 client-origin.js의 bindService(token, trustedOrigin) 반환값을 사용한다. 실행 권한과 저장소를 분리하고 호스트 프로세스 접근을 제한한다.

## 선택적 Chrome 확장

저장소의 extension 원본에는 서버 주소나 호스트 권한이 없다. 의존성을 설치한 새 체크아웃에서 아래와 같이 생성한 폴더만 Chrome에 로드한다. 대상 폴더가 이미 존재하면 중단한다.

```sh
node scripts/build-extension.mjs https://vault.example.org ../vault-extension
```

설치 전 manifest.json의 host_permissions와 form.js의 vaultOrigin이 같은 서버를 가리키는지 확인한다. 이 설정은 Windows Codex 로그인에 필요하지 않다.

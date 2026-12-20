# Windows 한 대에서 테스트 계정으로 로그인하기

추가 Windows 로그인 없이 쓰는 개발본은 [Windows 서비스 안내](windows-service.ko.md)를 참고하세요. 아래는 별도 사용자 두 명을 사용하는 내부 검증 절차입니다.

비공개 개발본의 실험 기능입니다. 공개 beta.1 설치에는 포함되어 있지 않습니다. 실제 개인 계정, 운영 계정, 고위험 데이터는 사용하지 마세요. [오프라인 화면 체험](try.ko.md)은 별도 기능입니다.

## 준비

- Windows PC 한 대에 서로 다른 **표준 사용자** 두 명이 이미 있어야 합니다. 운영자 계정에서는 Codex나 에이전트를 실행하지 마세요. Codex 사용자에게 운영자 계정으로 전환할 수 있는 권한이나 암호를 주지 마세요. 계정 추가나 권한 상승을 자동으로 하지 않습니다.
- Node.js 24, Windows PowerShell 5.1, 시스템에 설치한 Chrome 또는 Edge와 Codex CLI를 사용합니다. npm 의존성 설치와 테스트 사이트 접속에는 네트워크가 필요합니다. VPS, 도메인 등록, HTTPS 프록시, 시스템 서비스 설치는 필요 없습니다.
- 두 사용자가 **각각 자신의 비공개 폴더**에 신뢰하는 동일 개발본을 새로 풀고 `Install-PC.cmd`를 실행합니다. 운영자 쪽 코드, Node, npm 의존성, 브라우저에 에이전트가 쓸 수 없어야 합니다. 공유 작업 폴더나 기존 원격 클라이언트 폴더에서 실행하지 마세요. 설치기는 의존성을 설치하고 사용자 식별자를 보여 줍니다. 원격 MCP와 기기 파일은 수정하지 않습니다.

## 운영자가 하는 일

1. Codex 사용자가 자신의 설치 폴더에서 `node scripts/pc.mjs id`로 확인한 Windows 사용자 식별자(SID)를 대조합니다. SID는 Windows가 사용자에게 부여한 식별자입니다. 암호나 토큰을 교환할 필요가 없습니다.
2. 운영자 계정의 설치 폴더에서 `node scripts/pc.mjs owner`를 실행합니다. 최초에 관리 비밀번호를 설정하고 운영자 SID를 확인합니다. 관리 메뉴는 5분 뒤 닫힙니다. 로그인 대기는 승인 만료 또는 중지 시까지 유지됩니다.
3. **계정 추가**에서 별칭, 테스트 사이트의 HTTPS 로그인 주소, 사용자명, 비밀번호를 직접 입력합니다. 표준 POST 폼과 동일 출처의 Secure·HttpOnly 세션 쿠키만 지원합니다. 별도 인증 도메인, JavaScript 전용 폼, MFA, OAuth, Ego는 이 모드에서 지원하지 않습니다.
4. **기기 승인**에서 Codex 사용자 SID를 승인합니다. 한 번에 한 사용자, 24시간, 초기 권한 0개입니다. **허용 계정 변경**에서 사용할 별칭만 선택합니다.
5. **로그인 대기**를 선택합니다. 연결 준비 메시지를 확인하고 운영자 창을 유지한 채 Windows의 사용자 전환으로 Codex 계정에 들어갑니다. 로그아웃하거나 PC를 끄면 대기가 중단됩니다.

## Codex 사용자 연결

아래 명령은 로컬 설치 폴더의 PowerShell에서 실행합니다. 주소나 토큰 대신 앞서 운영자가 확인한 SID를 입력합니다. 기존에 같은 이름의 MCP가 있다면 등록을 중단하고 경로를 먼저 확인하세요.

```powershell
$ownerSid = Read-Host '운영자 SID'
node scripts/pc.mjs check $ownerSid
if ($LASTEXITCODE -ne 0) { throw '연결 확인 실패' }
$nodePath = (Get-Command node.exe -CommandType Application).Source
$pcEntry = (Resolve-Path .\scripts\pc.mjs).Path
$servers = codex mcp list --json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or ($servers | Where-Object { $_.name -eq 'relayvault-pc' })) { throw 'MCP 등록 상태 확인 필요' }
codex mcp add relayvault-pc -- $nodePath $pcEntry serve $ownerSid
```

Codex를 다시 열고 새 대화에서 다음과 같이 요청합니다.

> relayvault-pc로 허용 계정 목록을 확인해 줘. member 별칭의 prepare_login으로 새 임시 Chrome 프로필을 만들고 login을 한 번 호출해 줘. 로그인 뒤 프로필 표시를 확인하고 사이트에서 로그아웃한 다음 이번 작업에서 만든 프로필만 닫고 삭제해 줘. 인증 값과 쿠키는 출력하지 마.

MCP의 submitted는 제출 결과입니다. 실제 로그인 성공은 테스트 사이트에서 별도로 확인하세요.

## 중지, 재시작, 제거

- 운영자 대기 창에서 Ctrl+C로 중지합니다. 운영자 명령을 다시 실행해 계정 체크를 해제하거나 기기를 폐기합니다. 기기 폐기와 사이트 로그아웃은 별개입니다. 기기 승인 기간 안에 다시 대기하면 저장된 권한을 사용합니다. 만료 시 기존 기기를 폐기하고 다시 승인하세요.
- 제거 시 대상 사이트에서 로그아웃하고 로컬 MCP 프로필을 닫은 뒤 Codex 계정에서 본인이 등록한 `relayvault-pc` 경로를 확인하고 `codex mcp remove relayvault-pc`를 실행합니다. 운영자 메뉴에서 기기를 폐기한 후 **로컬 볼트 삭제**를 선택합니다. 남아 있는 전용 임시 프로필은 Codex 사용자의 `%LOCALAPPDATA%\RelayVault-PC-Profiles`에서 확인합니다. 두 사용자의 전용 소스 폴더만 제거하세요. 원격용 `RelayVault` 폴더나 `relayvault-browser` 등록은 이 과정과 무관합니다.

## 신뢰 범위와 검증

운영자는 전용 Windows 계정에서 암호화된 SQLite 볼트와 키를 소유합니다. 관리 비밀번호는 관리 메뉴 진입을 검사합니다. 동일 운영자 권한으로 키 파일을 읽는 프로그램, 관리자, 백업 접근자는 신뢰해야 합니다. DPAPI만으로 같은 사용자의 에이전트를 구분할 수 없어 두 역할을 분리했습니다.

통신은 로컬 명명된 파이프를 사용합니다. 운영자는 승인 SID를 확인하고 클라이언트는 파이프 소유자를 확인합니다. 네트워크 로그온은 ACL로 거부합니다. [Microsoft의 파이프 권한 안내](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)에 따라 클라이언트에 파이프 생성 권한을 주지 않습니다. 볼트는 승인된 사이트에서만 별도 브라우저로 로그인하고 작업 브라우저에 세션을 넘깁니다. 승인된 Codex 사용자로 실행하는 **다른 프로그램도** 허용된 사이트 세션을 사용할 수 있습니다. 브라우저 프로필이나 사이트 세션을 기기 폐기만으로 지울 수 없습니다.

[자동 시험](../pc.test.js)은 임시 암호화 볼트와 테스트용 계정, 실제 Chrome, MCP, 루프백 HTTP 사이트를 사용합니다. 테스트에서만 브라우저 요청을 가상 HTTPS 주소에서 루프백으로 전달합니다. 이 시험으로 운영 사이트 TLS, 두 Windows 사용자 사이의 파이프 인증, 전체 설치 및 제거가 검증되지는 않습니다. 별도 Windows 환경에서 권한 없는 사용자의 파일·파이프 접근 거부, 승인 전후 목록, 실제 테스트 사이트 진입, 권한 회수와 재시작, 제거 후 잔여 파일까지 확인하기 전에는 실사용으로 간주하지 마세요.

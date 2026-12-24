# 백그라운드 브라우저 선택과 계정 전환

보통은 계정 별칭만 지정합니다. 예를 들어 “RelayVault에서 manager로 로그인하고 현재 사용자와 작업 공간을 확인해 줘”라고 요청합니다. 에이전트는 `prepare_login`에 `account`만 전달합니다. 브라우저는 에이전트가 실행되는 환경에 있어야 합니다.

| prepare_login의 browser | 작업용 브라우저 | 적합한 사이트 |
| --- | --- | --- |
| 생략 또는 auto | 새 Chrome, Edge, Playwright Chromium 전용 프로필 | 등록된 주소와 로그인 요청을 확인해 제출 전에 경로를 선택 |
| cdp | 같은 종류의 새 전용 프로필 | 기존 경로 고정. 표준 POST 또는 격리 모드에서 서비스 쿠키를 발급하는 사이트 |
| oauth | 새 Chrome, Edge, Playwright Chromium 전용 프로필 | 로그인과 서비스 호스트가 다르고 브라우저에서 OAuth 코드 흐름을 시작하는 사이트 |
| ego-sequential | Windows Ego 기본 프로필의 새 작업 탭 | oauth와 같은 조건. 전용 프로필 등록 없이 한 번에 한 계정씩 사용 |
| ego | 로컬 Ego CLI가 만드는 전용 TaskSpace의 p1 | oauth와 같은 조건. 별칭마다 전용 Ego 프로필이 필요함 |

## 자동 선택

준비 단계에서는 대상 사이트를 열지 않습니다. `login`에서 [등록한 서비스 주소](web-login.ko.md)가 있으면 격리 브라우저가 양식과 인증 요청을 검사합니다.

- 일반 양식은 격리 브라우저에서 제출하고 새 서비스 쿠키를 전달합니다. 로그인과 서비스 호스트가 달라도 일반 양식일 수 있습니다.
- 두 출처가 다르고 지원하는 OAuth 코드 요청과 S256 PKCE가 확인되면 비밀번호를 받기 전에 검사를 마칩니다. 작업 탭이 새 인증 요청을 시작하고 실행기가 별도 브라우저에서 다시 대조한 뒤 한 번만 제출합니다. 쿠키 전달보다 페이지를 더 열 수 있습니다.
- 서비스 주소가 비어 있으면 기존 표준 POST 처리를 유지합니다. 추가 출처를 자동으로 허용하거나 Ego 프로필을 열지 않습니다.
- 인증 요청이 불완전하거나 일치하지 않으면 중단합니다. 제출이 거부되거나 세션이 확인되지 않아도 다른 방식으로 다시 제출하지 않습니다.

브라우저 MCP의 응답 예시는 `{"account":"manager","status":"submitted","verification":"required","flow":"oauth"}`입니다. `flow`는 작업 탭에서 인증 완료 절차를 진행한 경우 `oauth`, 쿠키 전달은 `cookies`, 일반 로컬 브라우저에서 직접 양식을 제출한 경우 `form`입니다. **작업 전에 같은 탭에서 기대한 계정과 필요한 워크스페이스가 맞는지 확인하세요.** 비밀번호 입력란이 사라지거나 쿠키가 생겨도 계정이 확인된 것은 아닙니다.

## Windows Ego에서 차례로 로그인하기

기존 Windows 클라이언트를 갱신하고 Codex를 재시작합니다. Ego CLI가 PATH에 있으면 별도 프로필 생성이나 ego.json 설정 없이 다음처럼 요청할 수 있습니다.

> Ego에서 RelayVault의 ego-sequential 모드로 manager → member → manager 순서로 확인해 줘. 로그인된 사용자가 이미 있거나 로그아웃 상태가 불분명하면 멈춰 줘. 매번 로그인한 사용자와 메뉴를 확인한 다음 해당 시험 계정만 로그아웃하고 작업 공간을 닫아 줘. 다른 계정으로 자동 재시도하지 마.

1. 각 별칭마다 `prepare_login`에 `browser=ego-sequential`을 지정합니다. 반환된 작업 공간 이름을 보관합니다. 이 모드는 기본 프로필의 쿠키와 저장소를 공유하므로 같은 사이트의 개인 세션이나 다른 작업과 병행하지 마세요.
2. 에이전트가 기본 프로필의 새 탭에서 서비스와 인증 제공자 양쪽의 로그아웃 상태를 먼저 확인합니다. 확인한 경우에만 같은 MCP 연결에서 `login`에 해당 별칭과 `signedOutConfirmed=true`를 전달합니다. 이 값은 에이전트의 확인을 의미하며 세션 종료를 증명하지 않습니다. RelayVault는 OAuth 인증 화면에서 비밀번호 입력란 한 개가 보이는지 인증 전후로 검사합니다. 자동 로그인, 추가 인증, 다단계 입력 화면에서는 중단될 수 있습니다.
3. `useTaskSpace(taskSpace)`로 돌아가 `task.page("p1")`에서 로그인된 사용자를 확인합니다. 예상과 다르면 조작을 중단합니다. 확인한 시험 계정만 사이트에서 로그아웃하고 인증 제공자 세션도 종료됐는지 확인합니다. 마지막에 `task.finish({keep:[]})`를 호출합니다. 탭 종료만으로는 로그아웃되지 않습니다.
4. 다음 별칭은 같은 기본 프로필에서 새 작업 공간을 사용합니다. 이전 순차 작업 공간이 남아 있으면 새 로그인을 차단합니다. 개인 탭을 닫거나 공유 쿠키를 일괄 삭제하지 마세요.

## 전용 프로필로 동시에 로그인하기

> RelayVault로 manager와 member를 백그라운드에서 확인해 줘. prepare_login에 browser=ego를 지정하고, 반환된 작업 공간 이름을 유지해 줘. 각 별칭으로 login을 한 번씩 호출하고 Ego의 useTaskSpace로 첫 계정 → 두 번째 계정 → 첫 계정 순서로 돌아가서 로그인한 사용자와 메뉴 접근을 확인해 줘. 데이터는 변경하지 마. 준비가 안 됐거나 인증이 실패하면 재시도나 다른 브라우저로 전환하지 말고 단계만 알려 줘.

Chrome이나 Edge로 시험하려면 원하는 브라우저 이름을 알려 주세요. 에이전트가 반환받은 userDataDir과 args로 새 프로필을 만들고 headless 및 chromiumSandbox를 true로 설정합니다. [CDP 실행 예제](browser-mcp.ko.md)를 참고하세요.

## Windows 독립 모드에서 별칭으로 처음 연결하기

Ego에서 새 전용 프로필을 계정마다 하나씩 만듭니다. 이름은 `RV-` 뒤에 계정 별칭을 대소문자까지 그대로 붙입니다. 예를 들어 `RV-manager`와 `RV-member`입니다. 기존 개인 프로필의 이름을 바꿔 쓰지 마세요. 해당 프로필의 작업 공간을 닫고 PC의 Codex에 다음과 같이 요청합니다.

> RelayVault-client에서 node scripts/windows.mjs ego manager member 를 실행해 전용 프로필을 연결해 줘. 기존 설정은 유지하고 사이트 로그인은 하지 마.

기기에 허용된 계정과 별도 서비스 주소가 필요합니다. 이 명령은 Ego CLI 경로를 찾고 프로필 및 작업 공간 목록을 로컬에서 조회합니다. 지정한 이름이 하나씩 있고 기본 프로필이 아니며 사용 중이지 않을 때만 ID를 저장합니다. 탭을 열거나 비밀번호를 요청하지 않습니다. 같은 명령을 다시 실행하면 연결 상태만 확인합니다. 기존 ego.json이 다른 경우에는 덮어쓰지 않습니다. 다른 이름을 쓰거나 연결을 추가할 때는 아래 수동 방식을 사용하세요.

## Ego 프로필을 수동으로 연결할 때

1. Ego의 프로필 관리 화면에서 별칭마다 **새 QA 전용 프로필**을 준비합니다. 개인용, 기본 프로필, 다른 계정과 함께 쓰는 프로필은 사용하지 마세요. 프로필 생성과 로그인 상태는 Ego가 관리합니다. 새 작업 공간만 만들면 같은 프로필의 로그인 상태가 공유될 수 있습니다.
2. 해당 PC의 Ego에서 사용자가 지정한 전용 프로필의 ID만 확인합니다. profiles()의 id를 사용합니다. 표시 이름과 다를 수 있습니다. Windows PowerShell에서 (Get-Command ego-browser.exe -CommandType Application).Source 로 설치된 공식 실행 파일 경로를 확인합니다.
3. Windows는 %LOCALAPPDATA%\RelayVault\ego.json, 일반 로컬 MCP는 ~/.config/relayvault/ego.json에 아래 구조로 UTF-8 설정을 저장합니다. 경로와 계정 별칭, ID는 실제 값으로 바꿉니다. 실행 파일과 설정을 신뢰하는 사용자만 수정할 수 있게 하고 저장소에 넣지 마세요. 비밀번호나 토큰은 이 파일에 들어가지 않습니다.

```json
{
  "executable": "C:\\Tools\\Ego\\ego-browser.exe",
  "profiles": {
    "manager": "Profile 4",
    "member": "Profile 5"
  }
}
```

4. 설치한 MCP 코드가 갱신되었다면 Codex를 다시 시작하고 새 대화에서 요청합니다. 서버 주소와 서비스 토큰은 기존 설정을 사용합니다. 프로필 연결을 바꿀 때는 기존 사이트에서 먼저 로그아웃하고 새 전용 프로필을 지정합니다.
5. prepare_login은 2분간 유효합니다. 같은 별칭으로 다시 준비하면 앞선 준비가 취소됩니다. login이 성공하면 반환받은 taskSpace 이름으로 useTaskSpace(name)을 호출하고 task.page("p1")을 이용합니다. 작업이 끝나면 해당 공간만 finish({keep:[]})로 닫습니다. 공간 종료와 로그아웃은 별도입니다. 기존 로그인 상태나 프로필 데이터를 자동으로 지우지 않습니다.

직접 설정하기 어렵다면 PC의 Codex에 “내가 새로 만든 Ego QA 프로필 두 개만 확인해 manager와 member에 각각 연결해 줘. docs/browser-login.ko.md를 따라 ego.json을 설정하고 개인 프로필이나 기존 사이트는 열지 마.”라고 요청하고 전용 프로필 이름을 알려 주세요.

## 인증 경계와 실패 처리

- 자동으로 선택한 OAuth 경로와 명시한 oauth 및 두 Ego 모드에서는 서비스가 작업 브라우저에서 시작한 인증 코드 요청을 사용합니다. 격리 브라우저가 등록된 로그인 URL에서 별도로 확인한 클라이언트, 권한 범위, 복귀 주소, 고정 파라미터가 일치해야 합니다. 두 요청의 state와 S256 코드 챌린지는 각각 새 값이어야 합니다.
- `additional-auth`는 일회용 인증번호 입력란이 감지된 경우입니다. 에이전트가 인증번호를 요청하거나 입력하지 않습니다. `rejected`는 사이트의 요청 거부, `session`은 전달할 쿠키가 없거나 다시 로그인 화면이 보이는 등 세션을 확인할 수 없는 상태입니다. 모든 추가 인증 화면을 탐지할 수 있는 것은 아닙니다.
- 격리 브라우저에서만 비밀번호를 입력합니다. 서비스의 복귀 주소와 state가 일치하면 작업 브라우저가 인증을 마칩니다. 기존 쿠키나 브라우저 저장소를 복사하지 않습니다. 로컬 모듈이 일회용 복귀 주소를 처리하므로 브라우저 기록, 디버깅, 프록시, 네트워크 추적을 민감 정보로 취급하세요. MCP 응답에는 인증 코드, 비밀번호, 토큰이 포함되지 않습니다.
- 사용자 승인이 필요한 추가 인증, 접근 차단, 중간 호스트가 더 필요한 SSO, 로그인 버튼을 직접 눌러야만 흐름이 시작되는 사이트, 브라우저 간 이동을 허용하지 않는 인증 서버는 중단될 수 있습니다. 임의의 기존 탭이나 외부 디버깅 주소, Firefox 및 Safari는 지원하지 않습니다.
- signed-out-check 단계에서는 로그아웃 확인과 로그인 화면 상태를 점검합니다. ego 단계에서는 기존 작업 공간, 선택한 모드의 프로필 또는 CLI 통신을 점검합니다. 이미 사용 중인 프로필이면 기존 공간을 확인합니다. browser 단계는 작업 브라우저에서 인증 요청이 시작됐는지, authorization 단계는 등록한 사이트와 인증 요청의 일치 여부를 확인합니다. handoff 단계는 서비스 복귀 후 로그인 화면을 직접 확인합니다. submitted는 사이트 로그인 성공을 보증하지 않습니다. 로그인된 사용자와 역할을 별도로 확인하세요.

## 모의 검증

Windows에서 node scripts/verify-ego.mjs (Get-Command ego-browser.exe -CommandType Application).Source 를 실행합니다. 설치된 CLI의 API 존재와 로컬 파이프를 확인하며 작업 공간은 모의 객체입니다. 실제 프로필, 탭, 사이트를 사용하지 않습니다. Chrome과 Edge가 설치된 Windows에서 RELAY_TEST_SECOND_CHANNEL을 msedge로 지정해 node --test continuation.test.js ego.test.js 를 실행하면 두 개의 새 브라우저에서 로컬 모의 사이트를 시험합니다.

[Ego의 TaskSpace 및 프로필 구조](https://github.com/citrolabs/ego-lite/wiki/Ego-Browser-CLI-Architecture)와 [Playwright CDP 연결 조건](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)을 참고하세요.

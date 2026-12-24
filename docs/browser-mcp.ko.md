# Codex와 T3에서 계정 별칭으로 로그인

VPS의 T3에서는 [격리된 로그인 서비스](isolated-login.ko.md)를 사용합니다. 아래 일반 설치 절차는 별도 PC용입니다.

기본값은 [로그인 경로 자동 선택](browser-login.ko.md)입니다. 아래 예시는 CDP로 연결하는 전용 브라우저용입니다.

에이전트가 실행한 전용 Chromium 브라우저에 로컬 MCP가 잠시 연결해 로그인 양식을 제출합니다. 사이트에서 이후에 할 작업을 등록할 필요가 없습니다. MCP가 연결을 끊은 뒤에도 브라우저는 에이전트가 제어합니다.

## 한 번만 설정

Codex나 T3 에이전트가 실행되는 컴퓨터에서 설정하세요. VPS의 T3에 여러 기기로 접속한다면 실행 위치는 VPS입니다. 이 방식에는 Node.js 24, Playwright와 Chrome 또는 Chromium이 필요합니다. 리눅스 Chrome에서 검증했습니다. Windows는 [전용 설치 프로그램](windows.ko.md)을 사용하세요. Mac은 [키체인 연결](mac.ko.md)을 먼저 확인하세요. 아래 파일 방식은 Linux와 macOS용입니다.

1. [서비스 계정 발급 안내](remote-qa.ko.md)에 따라 테스트 계정만 허용한 원격 SDK 토큰을 발급합니다. 기존 HTTPS OAuth 연결은 조회 전용입니다.
2. 신뢰하는 실행 환경의 RelayVault 저장소 루트에서 아래 명령을 실행합니다. 첫 설치 시 의존성은 npm ci --ignore-scripts 로 준비합니다. 토큰은 숨김 입력에만 붙여넣습니다.

```sh
install -d -m 700 "$HOME/.config/relayvault" "$HOME/.cache/relayvault/browsers"
export RELAY_TOKEN_FILE="$HOME/.config/relayvault/service.rvtoken"
node cli.js automation-install
node cli.js service-list
```

3. Codex CLI를 사용한다면 아래 명령으로 등록합니다.

```sh
codex mcp add relayvault-browser -- "$(command -v node)" "$PWD/scripts/browser-mcp.mjs"
codex mcp get relayvault-browser
```

T3에서 등록할 때는 해당 실행 환경의 MCP 설정에서 이름을 relayvault-browser, 전송 방식을 stdio, 실행 명령을 Node.js 24의 절대 경로, 인수 한 개를 scripts/browser-mcp.mjs의 절대 경로로 지정합니다. 필요한 프로젝트에만 연결하세요. 별도 토큰 경로를 쓰면 MCP 실행 환경에 RELAY_TOKEN_FILE을 설정합니다. 전용 프로필 상위 폴더는 RELAY_BROWSER_DIR로 지정할 수 있습니다. 두 값은 절대 경로입니다. 토큰 값 자체를 설정에 저장하지 마세요.

## 요청 예시

> relayvault-browser에서 shop-admin과 shop-member로 각각 로그인해 줘. prepare_login이 알려주는 설정으로 계정마다 새 Chrome을 열고 login을 호출해 줘. 두 창에서 주문 관리 메뉴가 어떻게 다른지 확인하고 종료해 줘.

1. list_accounts에서 허용된 별칭을 찾습니다. 같은 stdio 연결에서 prepare_login에 account만 넣으면 등록 주소와 browser 설정이 반환됩니다. browser를 생략하거나 auto로 지정하세요. 같은 별칭으로 다시 준비하면 이전 경로가 무효화됩니다.
2. 에이전트가 반환된 userDataDir에 권한 0700의 새 디렉터리를 만들고 해당 설정으로 Chrome을 실행합니다. 다음은 에이전트가 해당 브라우저를 계속 제어할 수 있는 Node.js 환경의 예입니다.

```js
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

export async function openForLogin({ browser }) {
  await mkdir(browser.userDataDir, { mode: 0o700 });
  return chromium.launchPersistentContext(browser.userDataDir, {
    channel: "chrome", // Edge는 msedge
    headless: true,
    chromiumSandbox: true,
    args: browser.args,
  });
}
```

3. 브라우저를 실행한 프로세스가 살아 있는 동안 같은 별칭으로 login을 한 번 요청합니다. MCP는 해당 프로필의 로컬 Chrome 디버깅 주소에만 접속합니다. 쿠키가 없고 빈 탭 하나만 있어야 합니다. submitted는 양식 제출 상태입니다. verification이 required이므로 에이전트가 같은 탭에서 사용자와 역할을 확인하고 불분명하면 멈춥니다.
4. 계정마다 별도의 프로필을 유지하고 작업이 끝나면 에이전트가 브라우저를 닫고 이번에 생성한 임시 폴더만 정리합니다. 프로필에는 사이트 세션이 남을 수 있습니다.

## 지원 범위와 주의점

- T3 기본 미리보기나 임의의 기존 탭에 접속하지 않습니다. 브라우저 프로세스를 유지하거나 로컬 Chrome을 실행할 수 없는 환경에서는 사용할 수 없습니다.
- 에이전트와 로컬 MCP가 같은 브라우저 파일과 루프백 네트워크에 접근할 수 있어야 합니다. 디버깅 포트를 외부로 전달하지 마세요. 전용 테스트 환경에서만 사용하세요.
- 토큰을 읽을 수 있는 프로세스와 브라우저를 완전히 제어하는 코드는 비밀번호를 볼 수 있습니다. 같은 OS 사용자의 셸과 파일 권한만으로 비밀이 격리되지 않습니다. 신뢰하지 않는 코드나 실계정, 개인용 브라우저와 함께 사용하지 마세요. 추적, 디버그 로그, 요청 본문 기록을 끄세요.
- 일반 로컬 cdp 모드에서는 정확히 등록한 HTTPS 주소에서 동일 출처로 POST하는 표준 양식을 지원합니다. 추가 인증은 사이트 안내에 따르세요. 결과가 불분명하면 자동으로 재시도하지 마세요.
- 연결을 제거할 때는 관리 화면에서 서비스 계정 권한을 폐기한 뒤 해당 MCP 등록과 로컬 토큰 파일을 제거합니다. 사이트 세션은 별도로 종료해야 합니다.

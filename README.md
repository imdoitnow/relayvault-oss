# RelayVault

[English](README.en.md) · [MIT 라이선스](LICENSE) · [보안 문제 신고](SECURITY.md)

**[v0.1.0-beta.3](https://github.com/imdoitnow/relayvault-oss/releases/tag/v0.1.0-beta.3) · 테스트 계정 전용**

**AI에게 QA를 맡길 때, 채팅창에 비밀번호를 붙여 넣지 않고도 여러 계정으로 로그인할 수 있을까요?**

저는 개발자가 아닙니다. AI와 함께 테스트하다 보니 같은 화면을 일반 회원과 관리자로 번갈아 확인할 일이 생겼습니다. 매번 직접 로그인하면 작업이 끊겼고, 채팅에 남기기 어려운 비밀번호도 있었습니다. 그래서 RelayVault를 만들었습니다.

RelayVault는 Codex 같은 AI 에이전트의 브라우저 로그인을 관리하는 자체 호스팅 볼트입니다. 운영자가 기기와 테스트 계정, 로그인할 사이트를 승인하면 에이전트는 MCP를 통해 계정 별칭으로 로그인을 요청합니다. 로그인 실행기가 비밀번호를 처리하며 MCP는 모델에 비밀번호를 반환하지 않고 양식 제출 상태를 알려 줍니다.

[설치 없이 모의 체험하기](docs/try.ko.md) · [신뢰 범위](#신뢰-범위)

![일반 회원과 관리자로 별도 Chrome 세션에서 로그인하는 과정](docs/media/qa-ko.gif)

[한국어 소개 영상 · 60초](docs/media/qa-ko.mp4) · [English video](docs/media/qa-en.mp4) · [MCP 응답 해설 · 32초](docs/media/login.mp4)

테스트 사이트에서 일반 회원과 관리자로 로그인해 사용자 관리 메뉴가 누구에게 보이는지 확인합니다. 채팅은 예시입니다. 실제 RelayVault 관리 화면과 MCP를 통한 Chrome 실행 기록을 편집했습니다.

| 작업 | 직접 로그인할 때 | RelayVault를 쓸 때 |
| --- | --- | --- |
| 계정 전환 | 사람이 계정마다 로그인 | 에이전트가 `member` 같은 승인된 별칭으로 요청 |
| 비밀번호 입력 | 사람이 입력하거나 자동 완성 | 로그인 실행기가 입력 |
| 결과 확인 | 사이트에서 현재 계정 확인 | `submitted` 응답 후 브라우저에서 실제 계정 확인 |

서버와 실행기는 비밀번호 원문을 처리합니다. 독립 보안 감사를 받지 않았습니다. 권한을 회수해도 기존 세션은 남을 수 있으니 테스트 후 각 사이트에서 로그아웃하세요.

**여러 계정으로 QA할 때 지금은 어떻게 로그인하시나요?** 막힌 곳이나 가장 먼저 바꾸고 싶은 점을 [공개 이슈로 알려주세요](https://github.com/imdoitnow/relayvault-oss/issues/new?template=feedback.md). 실제 계정 정보나 로그는 올리지 마세요. [보안 문제는 비공개로 제보해 주세요](SECURITY.md).

## Windows에서 시작하기

**기존 HTTPS 볼트에 연결한다면 [RelayVault-Connect.zip](https://github.com/imdoitnow/relayvault-oss/releases/download/v0.1.0-beta.3/RelayVault-Connect.zip)을 권장합니다.** 이미 연결된 PC는 다시 설치할 필요가 없습니다.

**기존 연결을 사용하는 경우** 계정 별칭만 지정하세요. 지원되는 사이트에서는 비밀번호를 입력하기 전에 [로그인 방식](docs/browser-login.ko.md)을 자동으로 선택합니다. [자동 업데이트](docs/windows.ko.md#서명된-자동-업데이트)를 켜 둔 경우 업데이트 검증을 마친 뒤 다음 MCP 시작 시 적용됩니다.

1. Windows x64에서 Node.js 24, Codex CLI, Chrome 또는 Edge를 준비하세요.
2. [SHA256SUMS](https://github.com/imdoitnow/relayvault-oss/releases/download/v0.1.0-beta.3/SHA256SUMS)와 파일 해시를 대조한 뒤 사용자 홈에 압축을 풀고 `RelayVault-Connect\Connect-RelayVault.cmd`를 실행하세요. 연결 후에도 폴더를 유지하세요.
3. 관리자가 제공한 볼트 HTTPS 주소를 입력하고 브라우저에서 기기를 승인하세요. **서비스 계정 · 토큰**에서 필요한 테스트 계정만 허용한 뒤 Codex를 다시 시작하세요.

[Codex에 설치를 요청하는 방법과 연결 확인](docs/windows.ko.md) · [기존 서버 주소 확인](docs/self-host.ko.md)

**PC 한 대에서 볼트까지 운영하려면** [RelayVault-Setup.exe](https://github.com/imdoitnow/relayvault-oss/releases/download/v0.1.0-beta.3/RelayVault-Setup.exe)의 [실험용 PC 단독 모드](docs/windows-service.ko.md)를 선택하세요. 로컬 서비스 설치에는 관리자 승인이 필요합니다. Node.js 24가 없는 PC에서는 이 파일의 **새 기기 연결**로 원격 볼트만 사용할 수도 있습니다.

## 신뢰 범위

- 서버 프로세스는 저장 데이터를 복호화합니다. 승인된 원격 로그인 실행기도 사용자명과 비밀번호 원문을 처리합니다. 로그인 도구는 제출 상태와 처리 경로, 사용자 확인 필요 여부를 반환하지만 같은 운영체제 사용자의 다른 프로그램까지 격리하지 않습니다.
- 서비스 토큰은 실행 환경별로 발급하고 필요한 계정과 기한만 허용하세요. 폴더 상속과 전체 허용은 나중에 추가한 계정까지 포함할 수 있습니다.
- Ego 순차 모드는 기본 프로필의 사이트 저장소를 공유합니다. 로그인과 로그아웃을 사이트에서 확인하세요. 서비스 토큰을 폐기해도 기존 사이트 세션은 남을 수 있습니다.
- 독립적인 보안 감사를 받지 않았습니다. 현재 베타에서는 테스트 계정만 사용하세요.

## 체험 및 서버 운영

**[서버 없이 모의 체험](docs/try.ko.md)** · [Try-RelayVault.html](Try-RelayVault.html) 하나로 기기 승인, 계정 선택, 모의 로그인과 로그아웃을 체험합니다. 실제 계정은 사용하지 않습니다.

**[Linux 서버 빠른 설치](docs/quickstart.ko.md)** · [Docker 배포](deploy/persistent.ko.md)

새 서버를 구축할 운영자는 Linux 전용 일반 사용자로 Node 24와 로컬 HTTPS 프록시를 준비하고, 아래 주소를 직접 운영하는 도메인으로 바꾸세요.

```sh
bash scripts/setup-server.sh https://vault.example.org
```

[자체 호스팅 서버를 사용하는 경우 먼저 연결 주소를 지정하세요.](docs/self-host.ko.md)

**[macOS Codex · 키체인 연결 및 Chrome 점검 (실험)](docs/mac.ko.md)**

연결 후 관리 화면에서 해당 기기에 테스트 계정을 허용하세요. Codex를 다시 시작하고 목록을 확인하세요. 원격 OAuth MCP는 조회 전용입니다. 로그인에는 브라우저 MCP 또는 신뢰하는 실행 환경의 SDK를 사용하세요.

- [VPS 로그인 실행 권한 격리와 지원 범위](docs/isolated-login.ko.md)

- [Ego·Chrome·Edge 백그라운드 로그인과 프로필 설정](docs/browser-login.ko.md)
- [로그인 주소와 서비스 주소 설정](docs/web-login.ko.md)
- [Codex와 T3에서 로컬 MCP로 로그인](docs/browser-mcp.ko.md)
- [다른 PC에서 Codex 연결, 서비스 계정 및 원격 SDK](docs/remote-qa.ko.md)
- 자체 서버 관리 화면과 [자동화 및 계정 등록 안내](docs/autofill.ko.md)
- [운영 절차](deploy/persistent.ko.md)와 [개발 계획](docs/roadmap.ko.md)
- [공개 전 점검](docs/public-review.ko.md), [검증과 배포 파일](docs/release.ko.md), [보안 신고](SECURITY.md)

## 로컬 개발

일반 사용자로 Node.js 24와 샌드박스가 동작하는 Chrome을 사용하세요. 확장이 필요하면 위의 자체 호스팅 절차로 만든 확장을 사용하세요. 로컬 테스트는 별도 복사본과 가상 사이트를 사용합니다.

```sh
bash scripts/install.sh
RELAY_BROWSER_CHANNEL=chrome node --test --test-concurrency=2
RELAY_BROWSER_CHANNEL=chrome node scripts/check-codex.mjs
```

마지막 검사는 Codex CLI가 필요합니다. 임시 메모리 관리 화면은 node demo.js로 실행합니다. 출력되는 관리자 비밀번호는 공유하지 마세요.

## 암호화 백업과 복구

소유자 계정으로 실행합니다. 아래 예시는 기본 저장 경로의 QA 영역을 사용합니다. 파일럿에서는 관리 화면의 백업 기능을 사용하세요.

```sh
RELAY_SCOPE=qa node cli.js backup "$HOME/qa-01.rvb"
RELAY_SCOPE=qa node cli.js verify "$HOME/qa-01.rvb"
RELAY_SCOPE=qa node cli.js restore "$HOME/qa-01.rvb" "$HOME/qa-restored"
env -u RELAY_KEY_FILE -u RELAY_KEY_DIR RELAY_SCOPE=qa RELAY_HOME="$HOME/qa-restored" node cli.js list
```

백업 암호를 분실하면 복구할 수 없습니다. [백업 범위와 복구 절차](docs/backup.ko.md)를 확인하세요.

[자동화 토큰과 Node.js SDK 사용법](docs/autofill.ko.md)을 참고하세요. Chrome 확장은 수동 로그인과 계정 등록에만 사용합니다.

관리 화면은 같은 탭에서 새로고침할 때 sessionStorage에 있는 세션 토큰을 서버에서 다시 확인합니다. 로그인 후 15분 만료 시각은 연장되지 않습니다. 비밀번호는 저장하지 않습니다. 공용 기기에서는 로그아웃하세요.

# RelayVault

[English](README.en.md)

**베타 준비 중 · 테스트 계정 전용**. [공개 릴리스](https://github.com/imdoitnow/relayvault-oss/releases)에서 설치할 버전을 고르세요. 개발 브랜치의 버전 표시는 배포 완료를 뜻하지 않습니다.

RelayVault는 AI 에이전트가 사용할 계정과 권한을 관리하는 자체 호스팅 볼트입니다. 프로젝트나 테스트 시나리오를 등록하지 않아도 됩니다. 에이전트가 자신의 브라우저와 로그인 세션을 관리합니다.

저장소를 복제해도 관리 서버나 계정이 생성되지 않습니다. 직접 [서버를 설치](docs/quickstart.ko.md)한 뒤 관리자가 확인한 HTTPS 주소로 연결하세요. 각 운영자가 자신의 서버, 키, 계정과 백업을 관리합니다.

## 신뢰 범위

- 서버 프로세스는 저장 데이터를 복호화합니다. 승인된 원격 로그인 실행기도 사용자명과 비밀번호 원문을 처리합니다. MCP는 모델에 제출 상태만 반환하지만 같은 운영체제 사용자의 다른 프로그램까지 격리하지 않습니다.
- 서비스 토큰은 실행 환경별로 발급하고 필요한 계정과 기한만 허용하세요. 폴더 상속과 전체 허용은 나중에 추가한 계정까지 포함할 수 있습니다.
- Ego 순차 모드는 기본 프로필의 사이트 저장소를 공유합니다. 로그인과 로그아웃을 사이트에서 확인하세요. 서비스 토큰을 폐기해도 기존 사이트 세션은 남을 수 있습니다.
- 독립적인 보안 감사를 받지 않았습니다. 실제 개인·운영 계정을 맡기기 전에 위험을 평가하세요.

## 시작하기

**[기존 원격 볼트에 Windows Codex 연결](docs/windows.ko.md)** · 이미 연결된 PC는 그대로 사용하세요. 새 PC용 연결 전용 ZIP은 비공개 개발 단계입니다.

**[Windows 서비스 개발본](docs/windows-service.ko.md)** · 기존 Windows 로그인 하나로 쓰는 실험용 설치 방식입니다. [두 사용자 검증용 구성](docs/pc.ko.md)도 유지합니다.

**[서버 없이 모의 체험](docs/try.ko.md)** · 개발본의 `Try-RelayVault.html` 하나로 기기 승인, 계정 선택, 모의 로그인과 로그아웃을 체험합니다. 실제 계정은 사용하지 않습니다.

**[Linux 서버 빠른 설치](docs/quickstart.ko.md)** · [Docker 배포](deploy/persistent.ko.md)

Linux 전용 일반 사용자로 Node 24와 로컬 HTTPS 프록시를 준비하고, 아래 주소를 직접 운영하는 도메인으로 바꾸세요.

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

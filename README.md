# RelayVault

[English](README.en.md) · [MIT 라이선스](LICENSE) · [보안 문제 신고](SECURITY.md)

**[v0.1.0-beta.2](https://github.com/imdoitnow/relayvault-oss/releases/tag/v0.1.0-beta.2) · 테스트 계정 전용**

RelayVault는 Codex 같은 AI 에이전트의 브라우저 로그인을 관리하는 자체 호스팅 볼트입니다. 운영자가 기기와 테스트 계정, 로그인할 사이트를 승인하면 에이전트는 MCP를 통해 계정 별칭으로 로그인을 요청합니다. 로그인 실행기가 비밀번호를 처리하며 MCP는 모델에 비밀번호를 반환하지 않고 양식 제출 상태를 알려 줍니다.

예를 들어 QA 담당자는 테스트 계정 하나만 허용하고 Codex에 로그인 후 작업 공간을 확인하도록 요청할 수 있습니다. 브라우저에서 실제 로그인된 계정을 확인하고 작업을 마치면 로그아웃해야 합니다. 권한을 회수해도 기존 사이트 세션은 남을 수 있습니다.

[설치 없이 모의 체험하기](docs/try.ko.md) · [신뢰 범위](#신뢰-범위)

## Windows에서 시작하기

**기존 HTTPS 볼트에 연결한다면 [RelayVault-Connect.zip](https://github.com/imdoitnow/relayvault-oss/releases/download/v0.1.0-beta.2/RelayVault-Connect.zip)을 권장합니다.** 이미 연결된 PC는 다시 설치할 필요가 없습니다.

1. Windows x64에서 Node.js 24, Codex CLI, Chrome 또는 Edge를 준비하세요.
2. [SHA256SUMS](https://github.com/imdoitnow/relayvault-oss/releases/download/v0.1.0-beta.2/SHA256SUMS)와 파일 해시를 대조한 뒤 사용자 홈에 압축을 풀고 `RelayVault-Connect\Connect-RelayVault.cmd`를 실행하세요. 연결 후에도 폴더를 유지하세요.
3. 관리자가 제공한 볼트 HTTPS 주소를 입력하고 브라우저에서 기기를 승인하세요. **서비스 계정 · 토큰**에서 필요한 테스트 계정만 허용한 뒤 Codex를 다시 시작하세요.

[Codex에 설치를 요청하는 방법과 연결 확인](docs/windows.ko.md) · [기존 서버 주소 확인](docs/self-host.ko.md)

**PC 한 대에서 볼트까지 운영하려면** [RelayVault-Setup.exe](https://github.com/imdoitnow/relayvault-oss/releases/download/v0.1.0-beta.2/RelayVault-Setup.exe)의 [실험용 PC 단독 모드](docs/windows-service.ko.md)를 선택하세요. 로컬 서비스 설치에는 관리자 승인이 필요합니다. Node.js 24가 없는 PC에서는 이 파일의 **새 기기 연결**로 원격 볼트만 사용할 수도 있습니다.

## 신뢰 범위

- 서버 프로세스는 저장 데이터를 복호화합니다. 승인된 원격 로그인 실행기도 사용자명과 비밀번호 원문을 처리합니다. MCP는 모델에 제출 상태만 반환하지만 같은 운영체제 사용자의 다른 프로그램까지 격리하지 않습니다.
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

# macOS에서 Codex와 RelayVault 연결하기

실험 단계입니다. Mac에 설치한 Codex CLI와 Chrome을 외부 Linux 볼트에 연결합니다. VPS의 T3에 접속하는 경우에는 VPS의 연결 설정이 적용됩니다. Mac 실기기에서 키체인 접근 승인, 재시작 후 동작, Chrome 로그인은 아직 검증하지 못했습니다.

## 설계와 검증 범위

- 키체인 서비스 RelayVault의 device-v1 항목에 기기 토큰과 HTTPS 발급 서버를 함께 저장합니다. 사이트 비밀번호, 마스터 암호를 이 항목에 복사하지 않습니다. [1Password의 Secret Key 보관](https://support.1password.com/secret-key-security/)과 용도가 다릅니다. Touch ID, Secure Enclave 및 iCloud 동기화는 구현 범위에 포함하지 않습니다.
- 로그인 요청마다 별도 프로세스가 키체인을 읽고 발급 서버에 요청합니다. 키체인이 잠겼거나 접근이 거부되면 파일로 대체하지 않습니다. 사용자 계정이 같으면 별도 프로세스만으로 격리되지 않습니다. Node 실행 파일에 대한 접근 허용이 다른 스크립트에도 적용될 수 있습니다.
- Linux에서 모의 키체인의 재등록, 발급 서버 불일치, 접근 거절, 잘못된 승인 응답과 기존 MCP 충돌을 시험했습니다. Apple Silicon과 Intel 패키지의 바이너리 형식만 확인했습니다. Mac용 의존성은 scripts/mac의 별도 잠금 파일로 고정합니다.
- 기존 수동 토큰 파일은 읽거나 이전하지 않습니다. 같은 이름의 다른 MCP가 있으면 중단합니다. 설치 경로를 옮기기 전에 해제하세요. Safari 및 Windows 전용 Ego 연결은 지원하지 않습니다.

## 실기기 검증 절차

macOS 14 이상에서 Node.js 24, npm, Chrome을 준비합니다. 신뢰하는 소스의 루트에서 일반 사용자로 실행합니다.

```sh
npm ci --ignore-scripts --no-fund --no-audit
npm ci --prefix scripts/mac --include=optional --ignore-scripts --no-fund --no-audit
bash scripts/verify-client.sh
node scripts/mac.mjs selftest
```

첫 검사는 임시 Chrome과 모의 사이트로 진행합니다. selftest는 별도 프로세스에서 무작위 이름의 키체인 항목에 가짜 값을 쓰고 읽은 뒤 삭제까지 확인합니다. 실계정, 운영 볼트와 Codex 설정은 사용하지 않습니다. 강제 종료 시 test- 접두사의 시험 항목이 남을 수 있습니다.

## 기기 연결

Codex CLI를 준비하고 아래 예시 주소를 관리자가 확인한 볼트 주소로 바꿉니다. 설치 프로그램은 두 의존성 디렉터리를 다시 설치합니다.

```sh
bash scripts/setup-mac.sh https://vault.example.org
```

1. 키체인 시험과 Chrome 실행 검사가 통과하면 열린 관리자 페이지의 주소를 확인하고 5분 안에 8자리 코드로 승인합니다. 테스트용 별칭 하나만 짧게 허용하세요.
2. Codex를 다시 시작하고 승인된 별칭을 확인합니다. 새 Chrome 프로필로 로그인하고 사이트에서 사용자와 워크스페이스를 확인한 뒤 로그아웃합니다.
3. 같은 주소로 다시 설치했을 때 재발급이 없는지, 재시작 후 아래 상태 확인이 되는지 점검합니다. 키체인 접근 거부 시 요청이 실패해야 합니다. macOS와 CPU, Node 및 Chrome 버전과 통과 여부만 기록하세요.

```sh
node scripts/mac.mjs status
```

## 연결 해제와 복구

먼저 관리자 화면에서 해당 기기 권한을 폐기하고 status가 실패하는지 확인합니다. 이어서 아래 명령으로 로컬 MCP 등록과 키체인 항목을 삭제하고 Codex를 재시작합니다. 사이트 세션은 별도로 종료하세요.

```sh
node scripts/mac.mjs disconnect
```

승인 직후 설치가 중단되면 서버에 권한이 남을 수 있습니다. 만료되거나 폐기된 기기는 해제 후 다시 연결합니다. 강제 종료 후 설치 잠금이 남았다면 설치와 해제 작업이 모두 끝났는지 확인하고 ~/Library/Application Support/RelayVault/setup.lock 빈 폴더만 제거합니다.

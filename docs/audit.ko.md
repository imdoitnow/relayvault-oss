# RelayVault 독립 보안 검토 의뢰서

## 의뢰 조건

개발과 배포에 참여하지 않은 검토자가 이해관계, 검토 기간, 비용, 결과 전달 및 자료 삭제 방법을 사전에 밝힌다. 검토 범위는 REVISION에 기록된 공개 후보와 검토자가 만든 폐기 가능한 로컬 환경이다. 실제 서버, 제삼자 사이트, 실계정, 개인 브라우저 프로필, 운영 로그와 백업은 제외한다. 이 문서만으로 외부 시스템에 대한 시험 권한이 주어지지 않는다.

검토 전 양측이 비공개 연락 경로와 긴급 보고 방법을 정한다. 기존 개발자가 실행한 테스트와 독립 검토자가 직접 확인한 근거는 구분한다. 웹 영역은 [OWASP ASVS 5.0.0](https://asvs.owasp.org/)에서 적용한 항목 번호와 제외 근거를 기록한다. 아래 표는 우선순위이며 전체 표준 준수 선언이 아니다.

## 자료 확인

별도 경로로 받은 압축 파일 SHA-256과 먼저 대조한다. 내부 체크섬은 발신자의 신원을 증명하지 않는다. 압축 해제 후 relayvault-review 폴더에서 실행한다.

```sh
set -eu
sha256sum -c SHA256SUMS
git clone -b main source.bundle source
test "$(git -C source rev-parse HEAD)" = "$(cat REVISION)"
test "$(git -C source rev-list --count --all)" = 1
git -C source fsck --full
cd source
node scripts/check-history.mjs
```

core.cdx.json과 mac.cdx.json은 두 npm 잠금 파일을 기준으로 만든 CycloneDX 목록이다. 선택적 플랫폼 패키지를 포함하며 OS, Chrome, Codex 및 실제 설치 상태는 별도 기록한다. 코드와 설치 스크립트를 먼저 검토한 뒤 격리된 Linux 일반 사용자 환경에서 Node 24, npm 11, Chrome으로 다음 절차를 실행한다. 의존성 설치와 알려진 취약점 조회에는 npm 레지스트리 통신이 필요하다.

```sh
RELAY_BROWSER_CHANNEL=chrome bash scripts/verify-install.sh
npm audit --omit=dev
npm audit --prefix scripts/mac --omit=dev
```

## 우선 검토 범위

| 순서 | 파일과 신뢰 경계 | 확인할 결과 |
| --- | --- | --- |
| 1 | admin.js, web/app.js, service-access.js | 관리자 재인증, 만료와 폐기, 기기 승인, 폴더 상속 및 미리보기의 실제 권한 일치 |
| 2 | vault.js, backup.js, audit.js | 저장 데이터와 키 분리, 복원 실패 시 원본 보존, 기록과 오류에 비밀이 남지 않는지 확인 |
| 3 | scripts/device.mjs, scripts/device-worker.mjs, mcp.js | 발급 서버 고정, 승인 범위 적용, MCP 응답과 작업자 간 전달 정보 구분 |
| 4 | isolated.js, continuation.js, scripts/browser-mcp.mjs | 로그인 주소와 서비스 주소 구분, 세션 전달 범위, 별칭별 프로필 분리 및 로그아웃 책임 |
| 5 | scripts/mac.mjs, scripts/windows.mjs, deploy/ | 키체인과 DPAPI의 기기 권한, 로컬 소켓 접근 그룹, 설치와 제거 시 잔존 정보 |

같은 OS 사용자로 실행하는 프로그램, 승인된 로그인 작업자와 서버는 신뢰 대상이다. 이 가정이 사용 설명과 일치하는지도 평가한다. 사이트 세션은 기기 폐기만으로 종료되지 않는다. Mac 실기기 검토가 불가능하면 미검증으로 표시한다. 모의 시험으로 실기기 판정을 대체하지 않는다.

## 결과와 재검증

각 항목에 대상 커밋, 환경, 확인 또는 미검증 상태, 영향, 전제조건, 민감정보를 제거한 근거, 권고, 수정 커밋과 재확인 결과를 기재한다. 결과는 합의한 비공개 경로로 전달한다. 공개 이슈에 원본 로그를 첨부하지 않는다.

공개 판단 기준으로 권한 밖의 계정 접근, 비밀 노출 또는 데이터 손실을 일으키는 미해결 고위험 문제는 먼저 수정하고 독립 검토자가 수정본을 재확인할 것을 권고한다. 남은 제한과 제외 범위는 릴리스 노트에 명시한다. 후속 버전에 기존 평가를 그대로 적용하지 않는다.

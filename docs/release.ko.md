# 소스 릴리스 절차

비공개 개발 저장소의 가시성은 유지한다. 일반 사용자로 깨끗한 커밋을 검증한다. Codex 검증에는 설치된 CLI와 프로젝트 의존성이 필요하다.

```sh
mkdir -p dist
RELAY_BROWSER_CHANNEL=chrome bash scripts/verify-install.sh
RELAY_BROWSER_CHANNEL=chrome node scripts/check-codex.mjs
node scripts/check-history.mjs
npm audit --omit=dev
bash scripts/package-source.sh dist
```

1. 생성된 파일의 SHA-256을 확인한다. 새 빈 디렉터리에 tar.gz를 풀고 포함된 파일과 운영 정보, 실제 계정 별칭, 설치 예시를 검토한다. 패턴 검사는 임의의 비밀번호를 모두 탐지하지 못한다.
2. 복사본에서 bash scripts/install.sh와 RELAY_BROWSER_CHANNEL=chrome npm test를 실행한다. 기존 관리 화면이나 실제 계정 없이 통과해야 한다.
3. 최초 공개는 **별도 빈 저장소**에서 진행한다. 검토한 압축 파일의 내용만 가져온다. 기존 .git과 과거 태그, 운영용 설정, 로컬 배포 파일은 복사하지 않는다. 이후 공개용 변경은 검토한 차이만 반영한다.
4. GitHub Actions의 Verify RelayVault 결과를 확인하고 기본 브랜치의 필수 검사로 지정한다. 공개 전환 직후 비공개 취약점 신고를 활성화하고 접수 경로를 확인한다.
5. 확장 원본은 설치용이 아니다. 운영자가 [지정한 서버 전용으로 생성](self-host.ko.md)한다. 설치 전 호스트 권한과 표시된 주소가 맞는지 점검한다. 서버별 확장과 운영 파일을 공용 릴리스에 포함하지 않는다.

발급 서버가 기록되지 않은 구형 원격 자격 증명은 새 버전에서 차단한다. [재연결 절차](self-host.ko.md)를 먼저 검토한다. 운영 전환과 되돌리기는 [배포 안내](../deploy/persistent.ko.md)를 따른다.

## 공개용 첫 커밋 준비

Linux의 깨끗한 개발 사본에서 `bash scripts/public-bundle.sh dist`를 실행한다. 배포 목록으로 다시 구성한 트리가 검토한 커밋과 다르면 중단한다. 따라서 비공개 파일이 추적 대상에 추가되면 배포 목록에 자동으로 넣지 말고 먼저 분리한다. 임시 저장소에서 작성자 정보를 프로젝트 명의로 지정하고 단일 커밋과 main 브랜치만 담은 번들을 만든다. 외부 저장소를 생성하거나 푸시하지 않는다.

번들을 새 폴더에 `git clone -b main 번들경로 새폴더`로 복원한다. 커밋 수, 파일 내용, 실행 권한을 검토하고 위 설치 검사를 반복한다. 최초 공개 승인 후에만 별도 GitHub 저장소로 보낸다. 이후에는 공개 이력 위에 검토한 변경을 쌓는다. 개발 저장소와 이력을 병합하거나 매번 첫 커밋을 다시 만들지 않는다.

## 독립 검토 자료

최초 공개 전에 Linux와 npm 11에서 `bash scripts/audit-kit.sh dist`를 실행한다. [검토 의뢰서](audit.ko.md), 독립된 공개 후보 번들, 후보 커밋 식별자, 두 의존성 목록과 체크섬을 묶는다. 출력된 전체 압축 파일 해시는 별도로 보관한다. 매 실행마다 새 커밋이 만들어질 수 있으므로 검토받은 번들을 보존하고 공개 시 해당 커밋과 대조한다. 이 단계에서 GitHub나 검토자에게 자동으로 전송되는 자료는 없다.

## Windows 자동 업데이트 배포

실험은 별도 브랜치에서 진행한다. alpha.5 이후 실험판에는 공식 업데이트 파일을 첨부하지 않는다. 구형 검사기도 v2 파일을 읽으므로 새 서명 도구로 배포하고 GitHub 초안에서 태그와 파일을 대조한다. 베타 전체 설치본은 알파를 제외하며 RC와 정식 전체 설치본은 더 이른 단계의 버전을 제외한다. 서명된 빌드 번호의 증가 조건은 모든 단계에 적용한다. 같은 태그나 빌드로 배포 파일을 교체하지 않는다.

서명용 개인키와 암호는 저장소, 웹 서버 배포물, CI 로그, GitHub 첨부 파일에 포함하지 않는다. 별도 배포자가 새 신뢰 체계를 시작할 때만 빈 공개키 상태에서 `node scripts/sign-windows.mjs init /absolute/private/windows.pem`을 실행한다. 개인키는 프로젝트 외부의 소유자 전용 디렉터리에 보관하고 공개키 지문을 별도로 대조한다. 이미 공개키가 있으면 재생성하지 않는다. 자체 포크는 공개 저장소 주소와 신뢰키를 함께 교체한다.

1. 검토된 공개 커밋의 깨끗한 사본을 사용한다. 버전 태그와 별도로 항상 증가하는 정수 빌드를 부여한다. scripts/device.mjs의 clientVersion과 clientBuild를 함께 갱신한다. 서명 도구는 이 값과 일치하는 태그와 빌드만 허용한다. 배포된 빌드 번호를 재사용하지 않는다.
2. 예시 명령은 `node scripts/sign-windows.mjs sign /absolute/private/windows.pem v0.1.0-beta.4 9 normal /absolute/new-output`이다. 보안 수정은 normal 대신 security를 지정한다. 암호는 비공개 입력창에서만 받는다.
3. GitHub 릴리스 초안에 windows-update-v2.json과 windows-runtime-v2.json을 함께 추가한다. 서명에는 제품, 태그, 빌드, 보안 표시, 의존성 잠금 파일과 코드 묶음의 SHA-256, 90일 만료 시각이 포함된다. 같은 태그로 재서명하지 않는다. 두 파일을 검증하고 공개 후보의 Verify RelayVault 워크플로를 수동 실행해 Windows에서 격리 실행기의 DPAPI 자체 검사를 확인한다. 이전 설치본에서 새 서명 파일로 업데이트를 시험한 후 게시한다.
4. 자동 갱신 범위는 scripts/windows-update.mjs의 고정 목록이다. 새 의존성, 새 파일 구조, 키 교체, 업데이트 실행기 변경은 별도 전체 설치본을 제공한다. 공개키 교체 시 이미 설치된 클라이언트의 수동 전환을 안내한다.
5. 시험용 Windows 계정에서 auto, notify, manual을 전환하고 네트워크 중단, DPAPI 모의 시험 실패, MCP 재시작 후 복구를 확인한다. 실제 계정과 프로필은 사용하지 않는다. 현재 실행기와 호환되는 서버를 유지한다. 이 형식은 서버 버전을 협상하지 않는다.

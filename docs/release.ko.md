# 소스 알파 릴리스 절차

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

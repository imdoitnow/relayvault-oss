# 영구 저장 파일럿

테스트 전용 구성이다. 이전 메모리 데모는 데이터를 자동으로 이전하지 않는다. 기존 백업을 복구할 때는 [백업 안내](../docs/backup.ko.md)를 먼저 확인한다.

## 저장소와 실행 환경

- 릴리스 경로는 /srv/relayvault-pilot이다. root가 관리하는 app에 package.json, package-lock.json, 서버용 JS 파일, service-access.js, continuation.js, agent-login.js, client-origin.js, web-login.js, isolated.js, extension/form.js와 web을 배치하고 Node 24에서 npm ci --omit=dev --ignore-scripts로 의존성을 준비한다. node 실행 파일과 app은 서비스 사용자가 수정할 수 없도록 관리한다.
- relayvault-qa는 로그인 셸이 없는 서비스 계정이다. data, keys, auth는 이 계정 소유 0700이다. 초기화에만 사용하는 admin_password는 이 계정이 읽을 수 있는 0400 파일이다. 관리 암호는 무작위 32바이트를 16진수로 변환해 사용한다. 실제 환경에서는 T3 실행 계정에서 관리 암호를 읽을 수 없게 별도 발급한다.
- [Compose 설정](persistent.compose.yaml)의 VAULT_UID, VAULT_GID는 해당 계정의 실제 숫자 ID다. VAULT_HOST에는 HTTPS 전용 도메인, PROXY_NETWORK에는 Traefik이 접근 가능한 전용 네트워크명을 넣는다. 프록시에서 전달한 HTTPS 요청만 받는다.
- [QA 중개 서비스](relayvault-qa.service)는 동일 소유자의 QA 파일을 열며 systemd에서 다른 영역과 관리 암호를 가린다. ipc 디렉터리는 서비스 소유자와 MCP 실행자 그룹에 2751로 설정한다. ipc/runner는 relayvault-qa 소유와 relayvault-runner 그룹에 2750으로 설정한다. 상위 폴더는 실행자에게 탐색 권한만 준다. read.sock은 별칭과 주소만 제공한다. 로컬 토큰은 runner/exec.sock에서만 처리한다. 원격 서비스 계정은 웹의 HTTPS /service에서 별도로 검증한다. relayvault-runner 그룹은 전용 실행 환경에만 부여한다. owner.sock에서는 토큰 사용을 거부한다. 중개 서비스는 AF_UNIX만 사용한다. 웹과 중개 서비스는 같은 UID와 QA 데이터 폴더를 사용하고 관리용 owner.sock은 그 폴더에 0600으로 둔다. 시스템 유닛을 /etc/systemd/system에 설치한 다음 systemctl daemon-reload를 실행한다.

## 새 설치와 검증

서버 전용 디렉터리에서 환경 변수를 설정한다. 초기화는 빈 data와 keys에 한 번만 수행한다. 이후에는 키 마운트를 읽기 전용으로 유지한다.

```sh
docker run --rm --network none --read-only --cap-drop=ALL \
  --user "$VAULT_UID:$VAULT_GID" -e "VAULT_URL=https://$VAULT_HOST/" \
  -v "$PWD/app:/app:ro" -v "$PWD/data:/data:rw" -v "$PWD/keys:/keys:rw" \
  node:24-bookworm-slim node /app/persistent.js --init
docker run --rm --network none --read-only --cap-drop=ALL \
  --user "$VAULT_UID:$VAULT_GID" -v "$PWD/app:/app:ro" -v "$PWD/auth:/auth:rw" \
  -v "$PWD/admin_password:/run/secrets/admin_password:ro" \
  node:24-bookworm-slim node /app/persistent.js --init-auth
docker compose -p relayvault-pilot -f persistent.compose.yaml up -d
systemctl enable --now relayvault-qa
```

서버 시작 시 키나 DB가 누락되면 자동 생성하지 않고 중지한다. 관리 화면에서 영역별 계정 목록을 확인한다. verify-login.mjs에 HTTPS 주소와 관리자 암호 파일 경로를 인자로 주어 로그아웃 후 세션 거부까지 검사한다. 웹과 중개 서비스 재시작 시 관리자는 재로그인한다.

MCP 실행 계정은 아래 명령으로 접속한다. 원본 DB나 키 경로를 전달하지 않는다.

```sh
node /srv/relayvault-pilot/app/cli.js proxy /srv/relayvault-pilot/ipc/read.sock --web-qa
```

실행자에게 소유자 권한을 주지 않는다. 서비스 중단 시에는 웹과 중개 서비스를 함께 중지하고 data와 keys를 보존한다.

기존 볼트 이전 시에는 --init을 실행하지 않는다. 빈 auth 디렉터리에 --init-auth만 실행하고 정상 전환 후 초기 비밀번호 파일은 서비스에서 분리한다. 운영 컨테이너는 auth/admin.scrypt만 검증에 사용하며 파일 누락 시 이전 암호로 돌아가지 않는다. 웹에서 직접 변경하면 새 salt와 scrypt 검증값이 교체되고 현재 서버의 모든 세션이 폐기된다. 관리 서버는 단일 인스턴스로 운영한다. 이 암호의 변경은 별도로 보관된 과거 비밀번호 사본을 삭제하지 않는다.

## 기존 파일럿 코드 업데이트

저장소 루트에서 검토가 끝난 커밋을 체크아웃하고 테스트를 통과한 뒤 `bash deploy/update-pilot.sh root@host`를 실행한다. SSH 대상은 실제 서버 주소나 로컬 SSH 설정의 별칭으로 바꾼다. 기존 SSH 연결을 사용하려면 RELAY_SSH_CONTROL에 해당 연결의 제어 소켓 경로를 지정한다. 스크립트는 비밀번호를 보관하지 않으며 다음 작업을 위한 관리자 권한을 설치하지 않는다.

[코드 업데이트 스크립트](update-pilot.sh)는 HEAD에서 지정된 파일만 전송한다. 의존성 명세가 일치해야 한다. 이전 파일럿에서 전환할 때는 실행 중인 브라우저가 없는지 확인하고 브라우저와 송신 서비스, 소켓을 내린 뒤 중개 유닛을 교체한다. 기존 코드와 유닛은 릴리스 디렉터리의 previous에 보존한다. 계정 DB, 키와 인증 정보는 교체하지 않는다.

코드 교체 중 오류가 발생하면 이전 앱과 유닛 복원을 시도한다. 강제 중단 시에는 출력된 릴리스 폴더의 previous와 added를 대조해 복원한다. 이전 서비스로 되돌리기 전에는 변경된 계정 형식과 권한의 호환성을 확인한다. 웹 재시작 중 잠시 접속이 끊기고 관리자 세션 및 원격 기기 승인이 만료된다.

일반 MCP 실행 계정으로 bash deploy/verify-pilot.sh를 실행해 설치 파일, 소켓 권한과 systemd 설정을 확인한다. 임시 QA 계정으로 로그인 요청과 해제, 계정 삭제, 관리자 로그아웃 후 토큰 거부를 검증한다.

## 원격 MCP

/mcp와 OAuth 경로를 같은 HTTPS 호스트에서 제공한다. 외부에 소켓을 노출하지 않는다. 기존 테스트 인스턴스나 /etc/relayvault/qa 하위 파일이 남아 있으면 배포를 중단한다. 이전 테스트 권한을 원격 로그인 권한으로 바꾸지 않는다. 프록시 로그에 인증 헤더, 쿼리와 본문을 남기지 않는다. [연결 안내](../docs/autofill.ko.md)를 참고한다.


## 요청 출처와 프록시

persistent.js는 바로 앞의 전용 Traefik 프록시 한 대가 X-Forwarded-For 마지막 항목으로 접속자 IP를 추가하는 배치를 전제로 한다. 외부에 4317 포트를 노출하지 말고 프록시 네트워크에 신뢰하지 않는 컨테이너를 연결하지 않는다. 이 조건을 만족하지 않으면 adminServer의 trustedProxy 옵션을 끄고 네트워크 구성을 먼저 검토한다. 헤더가 없거나 잘못되면 소켓의 상대 주소를 사용한다.

IPv4 주소 또는 IPv6 /64별로 로그인 및 재인증 실패 3회부터 1분 이동 구간 내 다음 인증을 제한한다. 전체 실패 5회 제한도 유지한다. 기기 등록 대기는 출처당 4건, 전체 64건까지 허용하고 5분 후 만료된다. NAT 환경에서는 같은 출처로 집계될 수 있다. 여러 인스턴스가 이 한도를 공유하지 않는다.

#!/bin/bash
# 봇 실행 (서버를 먼저 켜 두세요)
. "$(dirname "$0")/common.sh"

NODE_VERSION=v22.24.0
if [ "$CPU" = arm ]; then
  NODE_ARCH=arm64
  NODE_SHA=3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b
else
  NODE_ARCH=x64
  NODE_SHA=c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741
fi

cd "$ROOT_DIR"
if [ ! -f .env ]; then
  printf "내 마인크래프트 닉네임 (봇에게 명령할 사람): "
  read -r owner || owner=
  printf '%s' "$owner" | grep -Eq '^[A-Za-z0-9_]{3,16}$' || die "닉네임은 영문, 숫자, _ 로 3~16자여야 합니다."
  sed "s/^OWNER_NAME=.*/OWNER_NAME=$owner/" .env.example > .env
  echo "설정을 저장했습니다. 바꾸려면 .env 파일을 고치세요."
fi

# 예전 패키지의 설정 파일이면 서버에 맞춰 버전을 바꾼다
if grep -q '^MC_VERSION=1.21.4$' .env; then
  sed "s/^MC_VERSION=.*/MC_VERSION=$MC/" .env > .env.tmp && mv .env.tmp .env
fi

# 서버가 정품 인증을 켰는지에 맞춰 봇의 로그인 방식을 정한다
set_auth() {
  grep -v '^MC_AUTH=' .env > .env.tmp || true
  { cat .env.tmp; echo; echo "MC_AUTH=$1"; } > .env
  rm -f .env.tmp
}
if grep -qs '^online-mode=true' "$SERVER_DIR/server.properties"; then
  if ! grep -q '^MC_AUTH=microsoft' .env; then
    echo "서버의 정품 인증(online-mode)이 켜져 있어 봇도 마인크래프트를 산 계정으로 로그인해야 합니다."
    echo "내 계정은 내가 접속할 때 쓰므로, 봇 전용 계정이 하나 더 필요합니다."
    printf "봇 전용 정품 계정이 있으면 yes 를 입력하세요: "
    read -r answer || answer=
    [ "$answer" = yes ] || die "봇 전용 계정이 없으면 mac/server-$MC/server.properties 에서 online-mode=false 로 바꾸고 서버를 다시 켜세요."
    set_auth microsoft
  fi
elif [ -f "$SERVER_DIR/server.properties" ] && grep -q '^MC_AUTH=microsoft' .env; then
  set_auth offline
fi

install_runtime node "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-darwin-$NODE_ARCH.tar.gz" "$NODE_SHA"
export PATH="$RUNTIME_DIR/node/bin:$PATH"

if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  echo "봇 구성 요소 설치 중..."
  npm ci --no-audit --no-fund || die "설치 실패. 인터넷 연결을 확인하고 다시 실행하세요."
fi

echo "봇을 켭니다. 끌 때는 Ctrl+C 를 누르거나 게임 채팅에 !stop 을 입력하세요."
exec npm start

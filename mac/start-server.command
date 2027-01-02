#!/bin/bash
# 로컬 전용 마인크래프트 1.16.1 서버
. "$(dirname "$0")/common.sh"

JAR_SHA1=a412fd69db1f81db3f511c1463fd304675244077
# 1.16.1의 로그 기능에 있는 보안 결함(Log4Shell)을 막는 Mojang의 설정
LOG_SHA1=02937d122c86ce73319ef9975b58896fc1b491d1
JAVA_BASE="https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2"
if [ "$CPU" = arm ]; then
  JAVA_FILE=OpenJDK21U-jre_aarch64_mac_hotspot_21.0.13.1_2.tar.gz
  JAVA_SHA=848feb1906c7de79de4f8391636042193fbd46eff86e26299506c4656f62c260
else
  JAVA_FILE=OpenJDK21U-jre_x64_mac_hotspot_21.0.13.1_2.tar.gz
  JAVA_SHA=10cee6ba4cd83fd4613a3f0bb3ef9dddd68c68d5f3ccfcc7e456707c9e1eafe0
fi

mkdir -p "$SERVER_DIR"
if ! grep -qs '^eula=true' "$SERVER_DIR/eula.txt"; then
  echo "서버를 켜려면 마인크래프트 EULA에 동의해야 합니다: https://aka.ms/MinecraftEULA"
  printf "읽고 동의하면 yes 를 입력하세요: "
  read -r answer || answer=
  [ "$answer" = yes ] || die "동의하지 않아 종료합니다."
  echo "eula=true" > "$SERVER_DIR/eula.txt"
fi

install_runtime java "$JAVA_BASE/$JAVA_FILE" "$JAVA_SHA"
[ -f "$SERVER_DIR/server-$MC.jar" ] || download "서버 $MC" \
  "https://piston-data.mojang.com/v1/objects/$JAR_SHA1/server.jar" 1 "$JAR_SHA1" "$SERVER_DIR/server-$MC.jar"
[ -f "$SERVER_DIR/log4j2.xml" ] || download "로그 보안 설정" \
  "https://launcher.mojang.com/v1/objects/$LOG_SHA1/log4j2_112-116.xml" 1 "$LOG_SHA1" "$SERVER_DIR/log4j2.xml"

# server-ip: 정품 인증이 꺼져 있어 닉네임을 사칭할 수 있으므로 이 맥에서만 접속되게 한다
[ -f "$SERVER_DIR/server.properties" ] || cat > "$SERVER_DIR/server.properties" <<'P'
server-ip=127.0.0.1
server-port=25565
online-mode=false
spawn-protection=0
difficulty=normal
gamemode=survival
motd=MC-BOT
P
echo
echo "서버를 켭니다. 'Done' 이 나오면 준비 완료입니다. 끌 때는 이 창에 stop 을 입력하세요."
echo "처음에 나오는 log4j ERROR 두 줄은 서버 창을 띄우지 않아서 생기는 것이니 무시해도 됩니다."
cd "$SERVER_DIR"
exec "$RUNTIME_DIR/java/Contents/Home/bin/java" -Xmx2G -Dlog4j.configurationFile=log4j2.xml -jar "server-$MC.jar" nogui

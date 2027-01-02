# shellcheck shell=bash disable=SC2034
# start-*.command가 함께 쓰는 함수. macOS 기본 bash 3.2에서 동작해야 한다.
set -eu
MAC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$MAC_DIR/.." && pwd)"
RUNTIME_DIR="$MAC_DIR/runtime"
MC=1.16.1
# 다른 버전에서 만든 월드를 열면 망가지므로 버전마다 폴더를 따로 쓴다
SERVER_DIR="$MAC_DIR/server-$MC"

die() { echo; echo "[오류] $*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || die "macOS 전용입니다."
case "$(uname -m)" in
  arm64) CPU=arm ;;
  x86_64) CPU=intel ;;
  *) die "지원하지 않는 CPU입니다: $(uname -m)" ;;
esac

# download <설명> <주소> <sha 종류> <체크섬> <저장 경로>
download() {
  echo "$1 내려받는 중..."
  mkdir -p "$(dirname "$5")"
  curl -fL --retry 3 --progress-bar -o "$5.part" "$2" || die "$1 다운로드 실패. 인터넷 연결을 확인하세요."
  if [ "$(shasum -a "$3" "$5.part" | cut -d ' ' -f 1)" != "$4" ]; then
    rm -f "$5.part"
    die "$1 파일이 손상되었습니다. 다시 실행해 주세요."
  fi
  mv "$5.part" "$5"
}

# install_runtime <이름> <주소> <sha256> : runtime/<이름>에 압축을 푼다
install_runtime() {
  [ -f "$RUNTIME_DIR/$1/.ready" ] && return 0
  rm -rf "${RUNTIME_DIR:?}/$1"
  download "$1" "$2" 256 "$3" "$RUNTIME_DIR/$1.tar.gz"
  mkdir -p "$RUNTIME_DIR/$1"
  tar -xzf "$RUNTIME_DIR/$1.tar.gz" -C "$RUNTIME_DIR/$1" --strip-components 1 || die "$1 압축 풀기 실패"
  rm -f "$RUNTIME_DIR/$1.tar.gz"
  touch "$RUNTIME_DIR/$1/.ready"
}

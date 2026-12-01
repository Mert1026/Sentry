#!/usr/bin/env bash
# test-linux-host-gate.sh — proves the Ubuntu LTS support boundary with
# fixture os-release files (no Ubuntu desktop host needed, no sudo).
# Run: bash scripts/launcher/tests/test-linux-host-gate.sh   (repo root)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../.." && pwd)
GATE="$REPO/scripts/launcher/linux/lib/host-gate.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
fail() { echo "HOST-GATE-FAIL: $1"; exit 1; }

printf '%s\n' 'NAME="Ubuntu"' 'PRETTY_NAME="Ubuntu 24.04.3 LTS"' 'ID=ubuntu' 'ID_LIKE=debian' 'VERSION_ID="24.04"' > "$T/noble"
printf '%s\n' 'NAME="Ubuntu"' 'PRETTY_NAME="Ubuntu 26.04 LTS"' 'ID=ubuntu' 'ID_LIKE=debian' 'VERSION_ID="26.04"' > "$T/resolute"
printf '%s\n' 'NAME="Ubuntu"' 'PRETTY_NAME="Ubuntu 25.10"' 'ID=ubuntu' 'ID_LIKE=debian' 'VERSION_ID="25.10"' > "$T/interim"
printf '%s\n' 'NAME="Ubuntu"' 'PRETTY_NAME="Ubuntu 22.04.5 LTS"' 'ID=ubuntu' 'ID_LIKE=debian' 'VERSION_ID="22.04"' > "$T/jammy"
printf '%s\n' 'NAME="Ubuntu"' 'PRETTY_NAME="Ubuntu"' 'ID=ubuntu' > "$T/noversion"
printf '%s\n' 'NAME="Linux Mint"' 'PRETTY_NAME="Linux Mint 22"' 'ID=linuxmint' 'ID_LIKE="ubuntu debian"' 'VERSION_ID="22"' > "$T/mint"
printf '%s\n' 'NAME="CachyOS Linux"' 'PRETTY_NAME="CachyOS"' 'ID=cachyos' 'ID_LIKE=arch' > "$T/cachyos"
printf '%s\n' 'NAME="Fedora Linux"' 'PRETTY_NAME="Fedora Linux 43"' 'ID=fedora' 'VERSION_ID=43' > "$T/fedora"
: > "$T/empty"

check() {
  desc="$1"; file="$2"; want_id="$3"; want_version="$4"; want_pretty="$5"
  id=$(SENTRY_OS_RELEASE_PATH="$file" bash -c "source \"$GATE\"; sentry_os_id")
  [ "$id" = "$want_id" ] || fail "$desc id: got [$id] want [$want_id]"
  version=$(SENTRY_OS_RELEASE_PATH="$file" bash -c "source \"$GATE\"; sentry_os_version_id")
  [ "$version" = "$want_version" ] || fail "$desc version: got [$version] want [$want_version]"
  pretty=$(SENTRY_OS_RELEASE_PATH="$file" bash -c "source \"$GATE\"; sentry_os_pretty")
  [ "$pretty" = "$want_pretty" ] || fail "$desc pretty: got [$pretty] want [$want_pretty]"
}
check noble "$T/noble" ubuntu 24.04 "Ubuntu 24.04.3 LTS"
check resolute "$T/resolute" ubuntu 26.04 "Ubuntu 26.04 LTS"
check mint "$T/mint" linuxmint 22 "Linux Mint 22"
check cachyos "$T/cachyos" cachyos "" CachyOS
check empty "$T/empty" "" "" unknown
check missing "$T/no-such-file" "" "" unknown

accepts() {
  SENTRY_OS_RELEASE_PATH="$T/$1" bash -c "source \"$GATE\"; sentry_require_supported_host" >/dev/null \
    || fail "$1 rejected"
}
rejects() {
  if SENTRY_OS_RELEASE_PATH="$2" bash -c "source \"$GATE\"; sentry_require_supported_host" >/dev/null 2>&1; then
    fail "$1 accepted"
  fi
}
accepts noble
accepts resolute
rejects "interim release" "$T/interim"
rejects "older LTS" "$T/jammy"
rejects "missing VERSION_ID" "$T/noversion"
rejects "derivative (ID_LIKE must never suffice)" "$T/mint"
rejects cachyos "$T/cachyos"
rejects fedora "$T/fedora"
rejects "empty os-release" "$T/empty"
rejects "missing os-release" "$T/no-such-file"

code=0
out=$(SENTRY_OS_RELEASE_PATH="$T/fedora" bash -c "source \"$GATE\"; sentry_require_supported_host" 2>&1) || code=$?
[ "$code" -eq 3 ] || fail "unsupported exit code: got [$code] want [3]"
case "$out" in
  *"Native Linux support currently targets Ubuntu 24.04 LTS and 26.04 LTS only."*) ;;
  *) fail "fedora message missing support line" ;;
esac
case "$out" in
  *"Detected: Fedora Linux 43."*) ;;
  *) fail "fedora message missing detected line" ;;
esac
echo HOST-GATE-OK

#!/usr/bin/env bash
# test-package-map-sync.sh — the bash package adapters and the tested
# launcher-logic.mjs decision tables must agree (single source, two forms).
# Run: bash scripts/launcher/tests/test-package-map-sync.sh   (repo root)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../.." && pwd)
fail() { echo "MAPSYNC-FAIL: $1"; exit 1; }
source "$REPO/scripts/launcher/linux/lib/common.sh"
LOGIC_URL="$(sentry_file_url "$REPO/scripts/launcher/launcher-logic.mjs")"
. "$REPO/scripts/launcher/linux/distros/ubuntu.sh"
. "$REPO/scripts/launcher/linux/distros/cachyos.sh"
logic_pkg() {
  node -e 'import(process.argv[1]).then((m) => console.log(m[process.argv[2]][process.argv[3]] ?? ""))' -- "$LOGIC_URL" "$1" "$2"
}
for exe in git curl ca-certificates node npm bwrap socat; do
  bash_pkg=$(sentry_ubuntu_package_for "$exe") || fail "ubuntu bash map missing $exe"
  node_pkg=$(logic_pkg UBUNTU_PACKAGES "$exe")
  [ "$bash_pkg" = "$node_pkg" ] || fail "ubuntu $exe: bash [$bash_pkg] != logic [$node_pkg]"
  bash_pkg=$(sentry_cachyos_package_for "$exe") || fail "cachyos bash map missing $exe"
  node_pkg=$(logic_pkg CACHYOS_PACKAGES "$exe")
  [ "$bash_pkg" = "$node_pkg" ] || fail "cachyos $exe: bash [$bash_pkg] != logic [$node_pkg]"
done
if sentry_ubuntu_package_for nope 2>/dev/null; then fail "ubuntu unknown accepted"; fi
if sentry_cachyos_package_for nope 2>/dev/null; then fail "cachyos unknown accepted"; fi
bash_caps="${SENTRY_UBUNTU_CAPABILITIES[*]}"
node_caps=$(node -e 'import(process.argv[1]).then((m) => console.log(m.UBUNTU_SETUP_CAPABILITIES.join(" ")))' -- "$LOGIC_URL")
[ "$bash_caps" = "$node_caps" ] || fail "ubuntu capabilities: bash [$bash_caps] != logic [$node_caps]"
echo MAPSYNC-OK

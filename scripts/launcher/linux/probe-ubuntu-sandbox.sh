#!/usr/bin/env bash
# probe-ubuntu-sandbox.sh — read-only check of what Ubuntu's AppArmor
# user-namespace restriction blocks for Sentry, on a real Ubuntu host.
# No sudo, no installs, no network, no model contact. Paste the output into
# the Ubuntu beta notes.
# Run: bash scripts/launcher/linux/probe-ubuntu-sandbox.sh [electron-binary]
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib/host-gate.sh"
. "$HERE/lib/apparmor.sh"
ELECTRON="${1:-}"

result() { printf '%-34s %s\n' "$1" "$2"; }
run_check() {
  local name="$1"
  shift
  local out=""
  if out=$(timeout 30 "$@" 2>&1); then
    result "$name" "PASS"
  else
    result "$name" "FAIL $(printf '%s' "$out" | tr '\n' ' ' | head -c 160)"
  fi
}

echo "Sentry Ubuntu sandbox probe"
echo "==========================="
result "host" "$(sentry_os_pretty) (VERSION_ID=$(sentry_os_version_id))"
if sentry_host_supported; then result "supported host" "yes"; else result "supported host" "no"; fi
result "kernel" "$(uname -r)"
result "apparmor enabled" "$(cat /sys/module/apparmor/parameters/enabled 2>/dev/null || echo unknown)"
result "restrict_unprivileged_userns" "$(cat "$(sentry_userns_sysctl_path)" 2>/dev/null || echo absent)"
result "unprivileged_userns_clone" "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null || echo absent)"
echo ""
echo "Plain shell (unconfined)"
if command -v unshare >/dev/null 2>&1; then
  run_check "userns only" unshare --user --map-root-user /bin/true
  run_check "userns + mount namespace" unshare --user --map-root-user --mount /bin/true
else
  result "unshare" "MISSING (util-linux)"
fi
if command -v bwrap >/dev/null 2>&1; then
  result "bwrap" "$(bwrap --version 2>&1 | head -n 1)"
  run_check "bwrap smoke" bwrap --dev-bind / / --proc /proc /bin/true
  run_check "bwrap + nested userns" bwrap --dev-bind / / --proc /proc unshare --user --map-root-user /bin/true
else
  result "bwrap" "MISSING (sudo apt-get install -y bubblewrap)"
fi
echo ""
echo "systemd user units (how Sentry starts each agent run)"
if command -v systemd-run >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  run_check "unit: PrivateNetwork" systemd-run --user --quiet --wait --collect -p PrivateNetwork=yes /bin/true
  run_check "unit: ProtectHome=tmpfs" systemd-run --user --quiet --wait --collect -p ProtectHome=tmpfs /bin/true
  run_check "unit: TemporaryFileSystem=/" systemd-run --user --quiet --wait --collect \
    -p TemporaryFileSystem=/ -p BindReadOnlyPaths=/usr -p BindReadOnlyPaths=/lib \
    -p BindReadOnlyPaths=/lib64 -p BindReadOnlyPaths=/bin /bin/true
  if command -v bwrap >/dev/null 2>&1; then
    run_check "unit: bwrap smoke inside" systemd-run --user --quiet --wait --collect \
      -p ProtectHome=tmpfs -p PrivateNetwork=yes "$(command -v bwrap)" --dev-bind / / --proc /proc /bin/true
  fi
else
  result "systemd user manager" "UNAVAILABLE (log in to a desktop session or enable linger)"
fi
echo ""
echo "Sentry Desktop (Electron)"
if [ -n "$ELECTRON" ]; then
  result "electron path" "$ELECTRON"
  result "AppArmor profile state" "$(sentry_apparmor_state "$ELECTRON")"
  result "profile name" "$(sentry_apparmor_profile_name "$ELECTRON")"
else
  result "electron path" "not given (pass the Electron binary path to check its profile)"
fi

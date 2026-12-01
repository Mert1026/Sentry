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
PROBE_ID="$$-$(date +%s)"
PROBE_N=0
# Run a transient user unit; on failure show systemd-run's own message and
# the unit's last journal lines, which carry the real reason (e.g. 226/NAMESPACE).
run_unit() {
  local name="$1"
  shift
  PROBE_N=$((PROBE_N + 1))
  local unit="sentry-probe-$PROBE_ID-$PROBE_N"
  local out=""
  if out=$(timeout 60 systemd-run --user --wait --collect --unit="$unit" "$@" 2>&1); then
    result "$name" "PASS"
  else
    result "$name" "FAIL"
    printf '%s\n' "$out" | grep -v '^Running as unit\|^Finished with result: success' | sed 's/^/    | /' | head -n 6
    journalctl --user -u "$unit" -n 6 --no-pager -o cat 2>/dev/null | sed 's/^/    journal: /'
  fi
}
if command -v systemd-run >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  manager_pid="$(pgrep -u "$(id -u)" -x systemd 2>/dev/null | head -n 1)"
  result "user manager AppArmor label" "$(cat "/proc/${manager_pid:-0}/attr/apparmor/current" 2>/dev/null || cat "/proc/${manager_pid:-0}/attr/current" 2>/dev/null || echo unknown)"
  run_unit "unit: PrivateNetwork" -p PrivateNetwork=yes /bin/true
  run_unit "unit: ProtectHome=tmpfs" -p ProtectHome=tmpfs /bin/true
  run_unit "unit: TemporaryFileSystem=/ only" -p TemporaryFileSystem=/ -p BindReadOnlyPaths=/usr /usr/bin/true
  # The exact property set Sentry uses for every agent run
  # (packages/run-engine/src/sandbox.ts), with a throwaway workspace.
  work="$HOME/.cache/sentry-probe-$PROBE_ID"
  mkdir -p "$work/ws" "$work/home" "$work/tmp"
  sentry_props=(
    -p TemporaryFileSystem=/ -p ProtectHome=tmpfs -p PrivateNetwork=yes -p NoNewPrivileges=yes
    -p KillMode=control-group -p ProtectControlGroups=yes -p ProtectKernelTunables=yes
    -p ProtectKernelModules=yes -p RestrictSUIDSGID=yes -p "WorkingDirectory=$work/ws"
    -p "ReadWritePaths=$work/ws" -p "ReadWritePaths=$work/home" -p "ReadWritePaths=$work/tmp"
    -p "BindPaths=$work/ws" -p "BindPaths=$work/home" -p "BindPaths=$work/tmp"
    -p "Environment=HOME=$work/home" -p "Environment=TMPDIR=$work/tmp"
  )
  for system_dir in /usr/bin /usr/lib /usr/share /bin /lib /lib64; do
    sentry_props+=(-p "BindReadOnlyPaths=$system_dir")
  done
  run_unit "unit: Sentry agent sandbox" "${sentry_props[@]}" /usr/bin/true
  if command -v bwrap >/dev/null 2>&1; then
    run_unit "unit: bwrap inside Sentry sandbox" "${sentry_props[@]}" \
      "$(command -v bwrap)" --dev-bind / / --proc /proc /usr/bin/true
  fi
  rm -rf "$work"
else
  result "systemd user manager" "UNAVAILABLE (log in to a desktop session or enable linger)"
fi
echo ""
echo "AppArmor profiles Ubuntu ships for bubblewrap / user namespaces"
shipped="$(ls /etc/apparmor.d/ /usr/share/apparmor/extra-profiles/ 2>/dev/null | grep -i -E 'bwrap|userns' | sort -u | tr '\n' ' ')"
result "matching profile files" "${shipped:-none}"
echo ""
echo "Sentry Desktop (Electron)"
if [ -n "$ELECTRON" ]; then
  result "electron path" "$ELECTRON"
  result "AppArmor profile state" "$(sentry_apparmor_state "$ELECTRON")"
  result "profile name" "$(sentry_apparmor_profile_name "$ELECTRON")"
else
  result "electron path" "not given (pass the Electron binary path to check its profile)"
fi

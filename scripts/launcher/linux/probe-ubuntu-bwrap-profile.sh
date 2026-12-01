#!/usr/bin/env bash
# probe-ubuntu-bwrap-profile.sh — proves (or disproves) the Ubuntu sandbox
# design before it is built: a Sentry-owned copy of bubblewrap with its own
# AppArmor profile (unconfined + userns), on a host where Ubuntu restricts
# unprivileged user namespaces.
#
# What it does, with your consent:
#   1. copies /usr/bin/bwrap to ~/.cache/sentry-probe2-<id>/bwrap
#   2. LOADS (does not install) a profile for that one copy:
#        sudo apparmor_parser -r <file in ~/.cache>
#      Nothing is written to /etc; a loaded profile disappears on reboot.
#   3. runs the checks below, then unloads the profile and deletes the copy
#      (also on Ctrl+C or failure).
# No network, no installs, no model contact. Ubuntu's restriction stays on.
# Run in a terminal inside the desktop session:
#   bash scripts/launcher/linux/probe-ubuntu-bwrap-profile.sh
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib/host-gate.sh"
. "$HERE/lib/apparmor.sh"

result() { printf '%-40s %s\n' "$1" "$2"; }
detail() { printf '%s' "$1" | tr '\n' ' ' | head -c 220; }

echo "Sentry Ubuntu probe 2: Sentry-owned bubblewrap with its own AppArmor profile"
echo "============================================================================"
result "host" "$(sentry_os_pretty)"
result "restrict_unprivileged_userns" "$(cat "$(sentry_userns_sysctl_path)" 2>/dev/null || echo absent)"
SYSTEM_BWRAP="$(command -v bwrap || true)"
for tool in bwrap apparmor_parser systemd-run unshare sudo timeout; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Missing $tool. Install it (bubblewrap, apparmor, systemd, util-linux, sudo, coreutils) and rerun."
    exit 1
  fi
done
if [ ! -t 0 ]; then
  echo "Run this in an interactive terminal: it asks before using sudo."
  exit 1
fi

PROBE_ID="$$-$(date +%s)"
DIR="$HOME/.cache/sentry-probe2-$PROBE_ID"
B="$DIR/bwrap"
PROFILE_NAME="sentry-probe2-bwrap"
PROFILE_FILE="$DIR/$PROFILE_NAME.apparmor"
MARKER="$HOME/.cache/sentry-probe2-marker-$PROBE_ID"
LOADED=0

cleanup() {
  if [ "$LOADED" = "1" ]; then
    sudo apparmor_parser -R "$PROFILE_FILE" >/dev/null 2>&1 && echo "Profile unloaded." || echo "Could not unload the profile; it disappears on reboot."
  fi
  rm -rf "$DIR" "$MARKER"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

mkdir -p "$DIR/ws"
cp "$SYSTEM_BWRAP" "$B"
chmod 0755 "$B"
if ! sentry_apparmor_path_ok "$B"; then
  echo "Your home path has characters an AppArmor profile cannot name safely: $B"
  exit 1
fi
cat > "$PROFILE_FILE" <<EOF
abi <abi/4.0>,
include <tunables/global>

profile $PROFILE_NAME "$B" flags=(unconfined) {
  userns,
}
EOF

echo ""
echo "This probe will load a temporary AppArmor profile for one copy of bubblewrap:"
echo "  $B"
echo "  sudo apparmor_parser -r $PROFILE_FILE"
echo "Nothing is written to /etc. The profile is unloaded and the copy deleted at the end."
answer=""
read -r -p "Continue? [y/N] " answer || true
case "$answer" in
  y | Y | yes | YES) ;;
  *) echo "Declined. Nothing was changed."; exit 0 ;;
esac
if ! sudo apparmor_parser -r "$PROFILE_FILE"; then
  echo "Loading the profile failed; nothing else was run."
  exit 1
fi
LOADED=1
echo "marker" > "$MARKER"

# Sentry-like isolation: empty root, read-only system folders, no home,
# no network, a writable workspace, private /tmp, new user/pid/ipc/uts ns.
isolated() {
  local outer="$1"
  shift
  "$outer" --unshare-all --unshare-user --die-with-parent \
    --tmpfs / --ro-bind /usr /usr \
    --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/sbin /sbin \
    --proc /proc --dev /dev --tmpfs /tmp \
    --bind "$DIR/ws" /ws --chdir /ws -- "$@"
}

check() {
  local name="$1"
  shift
  local out=""
  # `timeout` cannot run shell functions; run those directly (they only start
  # short commands such as /usr/bin/true and are bounded by --die-with-parent).
  local runner=(timeout 60)
  if declare -F "$1" >/dev/null; then runner=(); fi
  if out=$("${runner[@]}" "$@" 2>&1); then
    result "$name" "PASS"
  else
    result "$name" "FAIL $(detail "$out")"
  fi
}

echo ""
echo "Sanity"
if out=$(timeout 30 "$SYSTEM_BWRAP" --dev-bind / / --proc /proc /usr/bin/true 2>&1); then
  result "system bwrap (no profile)" "PASS (restriction not active?)"
else
  result "system bwrap (no profile)" "still blocked, as expected"
fi
check "profiled copy: smoke" "$B" --dev-bind / / --proc /proc /usr/bin/true
result "profiled copy: AppArmor label inside" "$(detail "$("$B" --dev-bind / / --proc /proc /usr/bin/cat /proc/self/attr/apparmor/current 2>&1)")"

echo ""
echo "Sentry isolation with the profiled copy"
check "isolated: starts" isolated "$B" /usr/bin/true
check "isolated: home folder hidden" isolated "$B" /usr/bin/test ! -e "$MARKER"
check "isolated: no network (only lo)" isolated "$B" /usr/bin/sh -c '[ "$(grep -c : /proc/net/dev)" = 1 ]'
rm -f "$DIR/ws/written"
check "isolated: workspace writable" isolated "$B" /usr/bin/touch /ws/written
if [ -f "$DIR/ws/written" ]; then result "isolated: write visible outside" "PASS"; else result "isolated: write visible outside" "FAIL"; fi

echo ""
echo "Programs inside the sandbox (what Claude Code does)"
result "nested: AppArmor label of a child" "$(detail "$(isolated "$B" /usr/bin/cat /proc/self/attr/apparmor/current 2>&1)")"
check "nested: unshare --user inside" isolated "$B" /usr/bin/unshare --user --map-root-user /usr/bin/true
check "nested: system bwrap inside" isolated "$B" /usr/bin/bwrap --dev-bind / / --proc /proc /usr/bin/true
check "nested: system bwrap isolating inside" isolated "$B" /usr/bin/bwrap --unshare-all --unshare-user \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --proc /proc --dev /dev --tmpfs /tmp -- /usr/bin/true

echo ""
echo "Inside a systemd user unit without namespace settings (process tracking only)"
if systemctl --user show-environment >/dev/null 2>&1; then
  unit_check() {
    local name="$1"
    shift
    local unit="sentry-probe2-$PROBE_ID-$RANDOM"
    local out=""
    if out=$(timeout 90 systemd-run --user --wait --collect --pipe --quiet --unit="$unit" "$@" 2>&1); then
      result "$name" "PASS"
    else
      result "$name" "FAIL $(detail "$out")"
      journalctl --user -u "$unit" -n 4 --no-pager -o cat 2>/dev/null | sed 's/^/    journal: /'
    fi
  }
  unit_check "unit: isolated start" "$B" --unshare-all --unshare-user --die-with-parent \
    --tmpfs / --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
    --proc /proc --dev /dev --tmpfs /tmp -- /usr/bin/true
  unit_check "unit: isolated + nested system bwrap" "$B" --unshare-all --unshare-user --die-with-parent \
    --tmpfs / --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
    --proc /proc --dev /dev --tmpfs /tmp -- /usr/bin/bwrap --dev-bind / / --proc /proc /usr/bin/true
else
  result "systemd user manager" "UNAVAILABLE (run inside the desktop session)"
fi
echo ""
echo "Done. Paste everything above this line."

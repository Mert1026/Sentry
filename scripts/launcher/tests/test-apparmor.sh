#!/usr/bin/env bash
# test-apparmor.sh — the Sentry Desktop AppArmor profile: when it is needed,
# its exact text, path safety, staleness, consent and the install flow.
# Fixture sysctl/profile directories and stub sudo/apparmor_parser only;
# nothing touches /etc or the kernel.
# Run: bash scripts/launcher/tests/test-apparmor.sh   (repo root)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../.." && pwd)
fail() { echo "APPARMOR-FAIL: $1"; exit 1; }
. "$REPO/scripts/launcher/linux/distros/ubuntu.sh"
. "$REPO/scripts/launcher/linux/lib/apparmor.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/apparmor.d" "$T/bin"
export SENTRY_APPARMOR_DIR="$T/apparmor.d"
export SENTRY_USERNS_SYSCTL_PATH="$T/restrict"
EXE="/home/fixture user/.local/share/sentry/distributions/abc123/desktop/sentry"

# Not restricted (0 or missing sysctl): nothing to do, no sudo.
printf '0\n' > "$T/restrict"
[ "$(sentry_apparmor_state "$EXE")" = "not-needed" ] || fail "sysctl 0 not treated as not-needed"
rm "$T/restrict"
[ "$(sentry_apparmor_state "$EXE")" = "not-needed" ] || fail "missing sysctl not treated as not-needed"
sentry_apparmor_ensure "$EXE" >/dev/null || fail "ensure failed when not needed"

# Restricted without a profile: missing.
printf '1\n' > "$T/restrict"
[ "$(sentry_apparmor_state "$EXE")" = "missing" ] || fail "restricted host without profile not missing"

# Profile text: one exact path, unconfined + userns only, AppArmor 4 ABI.
name=$(sentry_apparmor_profile_name "$EXE")
case "$name" in
  sentry-desktop-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
  *) fail "profile name shape: [$name]" ;;
esac
[ "$name" != "$(sentry_apparmor_profile_name /opt/other/sentry)" ] || fail "different paths share a profile name"
text=$(sentry_apparmor_profile_text "$EXE")
printf '%s\n' "$text" | grep -qx 'abi <abi/4.0>,' || fail "missing abi 4.0 line"
printf '%s\n' "$text" | grep -qx "profile $name \"$EXE\" flags=(unconfined) {" || fail "attachment line: [$text]"
printf '%s\n' "$text" | grep -qx '  userns,' || fail "missing userns rule"
rules=$(printf '%s\n' "$text" | sed -n '/^profile /,/^}/p' | grep -v '^profile \|^}\|^ *$\|include if exists')
[ "$rules" = "  userns," ] || fail "profile grants more than userns: [$rules]"

# Installed and identical: current. Edited: missing again.
sentry_apparmor_profile_text "$EXE" > "$T/apparmor.d/$name"
[ "$(sentry_apparmor_state "$EXE")" = "current" ] || fail "matching profile not current"
sentry_apparmor_ensure "$EXE" >/dev/null || fail "ensure failed with a current profile"
printf '# edited\n' >> "$T/apparmor.d/$name"
[ "$(sentry_apparmor_state "$EXE")" = "missing" ] || fail "edited profile treated as current"
rm "$T/apparmor.d/$name"

# Paths AppArmor would read as globs, escapes or quotes are refused.
for bad in "relative/sentry" "/opt/sen*try" "/opt/sen?try" "/opt/{a,b}/sentry" '/opt/a"b/sentry' "/opt/[x]/sentry" '/opt/back\slash/sentry'; do
  [ "$(sentry_apparmor_state "$bad")" = "bad-path" ] || fail "unsafe path accepted: [$bad]"
done
if sentry_apparmor_ensure "/opt/sen*try" >/dev/null 2>&1; then fail "ensure accepted an unsafe path"; fi

# Consent: non-interactive prints the command and never calls sudo.
printf '#!/bin/sh\necho SUDO "$@" >> "%s/sudo.log"\n' "$T" > "$T/bin/sudo"
chmod +x "$T/bin/sudo"
OLD_PATH="$PATH"
PATH="$T/bin:$PATH"
out=$(SENTRY_NON_INTERACTIVE=1 sentry_apparmor_ensure "$EXE" 2>&1) && fail "non-interactive ensure returned 0"
PATH="$OLD_PATH"
[ ! -e "$T/sudo.log" ] || fail "sudo ran without consent"
case "$out" in
  *"sudo install -m 0644 <profile> $T/apparmor.d/$name && sudo apparmor_parser -r $T/apparmor.d/$name"*) ;;
  *) fail "non-interactive ensure did not print the command: [$out]" ;;
esac

# After a yes: installs the exact text, loads it, and verifies it.
printf '#!/bin/sh\necho SUDO "$@" >> "%s/sudo.log"\nexec "$@"\n' "$T" > "$T/bin/sudo"
printf '#!/bin/sh\necho PARSER "$@" >> "%s/parser.log"\n' "$T" > "$T/bin/apparmor_parser"
chmod +x "$T/bin/sudo" "$T/bin/apparmor_parser"
sentry_ubuntu_confirm() { return 0; }
OLD_PATH="$PATH"
PATH="$T/bin:$PATH"
sentry_apparmor_ensure "$EXE" >/dev/null || { PATH="$OLD_PATH"; fail "ensure failed after consent"; }
PATH="$OLD_PATH"
[ "$(sentry_apparmor_state "$EXE")" = "current" ] || fail "installed profile not current"
grep -q "^PARSER -r $T/apparmor.d/$name\$" "$T/parser.log" || fail "profile not loaded with apparmor_parser -r"
grep -q "^SUDO install -m 0644 " "$T/sudo.log" || fail "profile not installed through sudo"
echo APPARMOR-OK

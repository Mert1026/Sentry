#!/usr/bin/env bash
# test-ubuntu-packages.sh — the Ubuntu apt adapter: capability keys, missing
# packages, install commands, Node source choice and consent. Fixture PATH
# and stub apt-cache/dpkg-query/sudo only; nothing is installed.
# Run: bash scripts/launcher/tests/test-ubuntu-packages.sh   (repo root)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../.." && pwd)
fail() { echo "UBUNTU-PACKAGES-FAIL: $1"; exit 1; }
. "$REPO/scripts/launcher/linux/distros/ubuntu.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/tools"
# Fixture PATH: wrappers for the utilities the adapter needs plus git, so
# bwrap/socat/apt-cache/dpkg-query exist only when a case adds a stub.
for tool in git sed head grep tr rm cat mktemp; do
  printf '#!/bin/sh\nexec "%s" "$@"\n' "$(command -v "$tool")" > "$T/tools/$tool"
  chmod +x "$T/tools/$tool"
done

# The setup capability list never carries Node (own phase) or package names.
for cap in "${SENTRY_UBUNTU_CAPABILITIES[@]}"; do
  case "$cap" in
    node | nodejs | npm | bubblewrap) fail "capability list carries [$cap]" ;;
  esac
done

# Missing tools map to apt packages; present tools map to nothing.
# NOTE: VAR= assignments preceding a function call persist in bash — save
# and restore PATH explicitly instead of relying on prefix scoping.
printf '#!/bin/sh\necho "install ok installed"\n' > "$T/tools/dpkg-query"
chmod +x "$T/tools/dpkg-query"
OLD_PATH="$PATH"
PATH="$T/tools"
got=$(sentry_ubuntu_missing git bwrap socat ca-certificates | tr '\n' ' ')
PATH="$OLD_PATH"
[ "$got" = "bubblewrap socat " ] || fail "missing packages: [$got]"
rm "$T/tools/dpkg-query"
OLD_PATH="$PATH"
PATH="$T/tools"
got=$(sentry_ubuntu_missing ca-certificates)
PATH="$OLD_PATH"
[ "$got" = "ca-certificates" ] || fail "unverifiable ca-certificates not reported: [$got]"

cmd=$(sentry_ubuntu_install_cmd bubblewrap socat)
[ "$cmd" = "sudo apt-get install -y bubblewrap socat" ] || fail "install command: [$cmd]"

# Node source: the archive only when its candidate is Node >= 22.
policy() {
  printf '#!/bin/sh\nprintf "nodejs:\n  Installed: (none)\n  Candidate: %s\n"\n' "$1" > "$T/tools/apt-cache"
  chmod +x "$T/tools/apt-cache"
}
node_source_with() {
  policy "$1"
  OLD_PATH="$PATH"
  PATH="$T/tools"
  got=$(sentry_ubuntu_node_source)
  PATH="$OLD_PATH"
  [ "$got" = "$2" ] || fail "candidate [$1]: got [$got] want [$2]"
}
node_source_with "18.19.1+dfsg-6ubuntu5" nodesource
node_source_with "22.20.0+dfsg-1ubuntu1" archive
node_source_with "1:24.3.0-1" archive
node_source_with "(none)" nodesource
rm "$T/tools/apt-cache"
OLD_PATH="$PATH"
PATH="$T/tools"
got=$(sentry_ubuntu_node_source)
hint=$(sentry_ubuntu_node_install_cmd)
PATH="$OLD_PATH"
[ "$got" = "nodesource" ] || fail "no apt-cache: got [$got]"
case "$hint" in
  *"https://deb.nodesource.com/setup_22.x"*"sudo apt-get install -y nodejs") ;;
  *) fail "nodesource hint: [$hint]" ;;
esac
policy "22.20.0+dfsg-1ubuntu1"
OLD_PATH="$PATH"
PATH="$T/tools"
hint=$(sentry_ubuntu_node_install_cmd)
PATH="$OLD_PATH"
[ "$hint" = "sudo apt-get install -y nodejs npm" ] || fail "archive hint: [$hint]"

# Consent: non-interactive runs print the command and never call sudo.
printf '#!/bin/sh\necho SUDO-CALLED >> "%s/sudo.log"\n' "$T" > "$T/tools/sudo"
chmod +x "$T/tools/sudo"
OLD_PATH="$PATH"
PATH="$T/tools:$PATH"
out=$(SENTRY_NON_INTERACTIVE=1 sentry_ubuntu_install bubblewrap 2>&1) && fail "non-interactive install returned 0"
out_node=$(SENTRY_NON_INTERACTIVE=1 sentry_ubuntu_install_node 2>&1) && fail "non-interactive node install returned 0"
PATH="$OLD_PATH"
[ ! -e "$T/sudo.log" ] || fail "sudo ran without consent"
case "$out" in
  *"sudo apt-get update && sudo apt-get install -y bubblewrap"*) ;;
  *) fail "non-interactive install did not print the command: [$out]" ;;
esac
case "$out_node" in
  *"sudo apt-get install -y nodejs npm"*) ;;
  *) fail "non-interactive node install did not print the command: [$out_node]" ;;
esac
echo UBUNTU-PACKAGES-OK

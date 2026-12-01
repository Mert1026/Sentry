#!/usr/bin/env bash
# lib/apparmor.sh — Ubuntu AppArmor support for Sentry Desktop.
#
# Since Ubuntu 23.10, kernel.apparmor_restrict_unprivileged_userns=1 stops
# unconfined programs from creating user namespaces. Electron's Chromium
# sandbox needs one, so Sentry Desktop cannot start without an AppArmor
# profile that allows it. This file writes that profile for ONE exact
# Electron binary path (never a glob, never bwrap or other programs) and
# installs it only after the person says yes. The restriction itself is
# never turned off.
#
# Test seams: SENTRY_USERNS_SYSCTL_PATH, SENTRY_APPARMOR_DIR.
set -u

sentry_userns_sysctl_path() {
  printf '%s\n' "${SENTRY_USERNS_SYSCTL_PATH:-/proc/sys/kernel/apparmor_restrict_unprivileged_userns}"
}

sentry_apparmor_dir() {
  printf '%s\n' "${SENTRY_APPARMOR_DIR:-/etc/apparmor.d}"
}

# Exit 0 when this host restricts unprivileged user namespaces.
sentry_userns_restricted() {
  local path="$(sentry_userns_sysctl_path)"
  [ -r "$path" ] && [ "$(tr -d '[:space:]' < "$path" 2>/dev/null)" = "1" ]
}

# Exit 0 when the path is safe to put in a profile attachment: absolute,
# no AppArmor glob/escape characters, quotes or newlines.
sentry_apparmor_path_ok() {
  case "$1" in
    /*) ;;
    *) return 1 ;;
  esac
  printf '%s' "$1" | grep -Eq '^/[A-Za-z0-9._/+@ -]+$'
}

# Profile name for one Electron path: sentry-desktop-<12 hex of its sha256>,
# so the source checkout and a release archive can each have their own.
sentry_apparmor_profile_name() {
  local hash=""
  hash=$(printf '%s' "$1" | sha256sum 2>/dev/null | cut -c1-12)
  [ -n "$hash" ] || return 1
  printf 'sentry-desktop-%s\n' "$hash"
}

sentry_apparmor_profile_file() {
  local name=""
  name="$(sentry_apparmor_profile_name "$1")" || return 1
  printf '%s/%s\n' "$(sentry_apparmor_dir)" "$name"
}

# Print the profile text for one Electron binary. Same shape as the
# profiles Ubuntu ships for Chromium-based apps: unconfined, plus `userns`.
sentry_apparmor_profile_text() {
  local exe="$1"
  local name=""
  name="$(sentry_apparmor_profile_name "$exe")" || return 1
  local file="$(sentry_apparmor_dir)/$name"
  cat <<EOF
# Managed by Sentry setup. Lets Sentry Desktop (Electron) create the user
# namespace its Chromium sandbox needs on Ubuntu 24.04 and later.
# Applies only to: $exe
# Remove: sudo apparmor_parser -R $file && sudo rm $file
abi <abi/4.0>,
include <tunables/global>

profile $name "$exe" flags=(unconfined) {
  userns,

  include if exists <local/$name>
}
EOF
}

# Exit 0 when the installed profile for this path matches what setup writes.
sentry_apparmor_profile_current() {
  local exe="$1"
  local file=""
  file="$(sentry_apparmor_profile_file "$exe")" || return 1
  [ -f "$file" ] || return 1
  [ "$(cat "$file")" = "$(sentry_apparmor_profile_text "$exe")" ]
}

# One word for setup/doctor: not-needed | current | missing | bad-path.
sentry_apparmor_state() {
  local exe="$1"
  sentry_userns_restricted || { printf '%s\n' "not-needed"; return 0; }
  sentry_apparmor_path_ok "$exe" || { printf '%s\n' "bad-path"; return 0; }
  if sentry_apparmor_profile_current "$exe"; then
    printf '%s\n' "current"
  else
    printf '%s\n' "missing"
  fi
}

# Exact commands that install the profile (for prompts and hints).
sentry_apparmor_install_cmd() {
  local file=""
  file="$(sentry_apparmor_profile_file "$1")" || return 1
  printf 'sudo install -m 0644 <profile> %s && sudo apparmor_parser -r %s\n' "$file" "$file"
}

# Ensure Sentry Desktop can start: no-op when the host does not restrict
# user namespaces or the profile is already current; otherwise ask, then
# install and load the profile. Never silent sudo. Returns non-zero when the
# Desktop would not be able to start.
sentry_apparmor_ensure() {
  local exe="$1"
  local state="$(sentry_apparmor_state "$exe")"
  case "$state" in
    not-needed | current) return 0 ;;
    bad-path)
      echo "Sentry Desktop is at a path AppArmor profiles cannot name safely: $exe"
      echo "Move Sentry to a path with only letters, digits, spaces and . _ / + @ -, then rerun setup."
      return 1
      ;;
  esac
  local file=""
  file="$(sentry_apparmor_profile_file "$exe")" || return 1
  echo "Ubuntu blocks the user namespace Sentry Desktop's sandbox needs."
  echo "Setup can install an AppArmor profile that allows it for this one program:"
  echo "  $exe"
  if ! declare -F sentry_ubuntu_confirm >/dev/null; then
    echo "Install it with: $(sentry_apparmor_install_cmd "$exe")"
    return 1
  fi
  sentry_ubuntu_confirm "AppArmor profile $file" "$(sentry_apparmor_install_cmd "$exe")" || return 1
  local tmp=""
  tmp="$(mktemp)" || return 1
  sentry_apparmor_profile_text "$exe" > "$tmp"
  local status=0
  sudo install -m 0644 "$tmp" "$file" && sudo apparmor_parser -r "$file" || status=$?
  rm -f "$tmp"
  if [ "$status" -ne 0 ]; then
    echo "Installing or loading the AppArmor profile failed (exit $status)."
    return 1
  fi
  sentry_apparmor_profile_current "$exe" || { echo "The installed profile does not match; rerun setup."; return 1; }
  return 0
}

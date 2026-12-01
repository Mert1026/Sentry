#!/usr/bin/env bash
# lib/host-gate.sh — Ubuntu LTS support boundary for the native launcher.
# Reads ${SENTRY_OS_RELEASE_PATH:-/etc/os-release}; the env override is the
# test seam so fixtures prove routing without an Ubuntu desktop host.
# Product support requires ID=ubuntu and a VERSION_ID listed in
# SENTRY_SUPPORTED_UBUNTU_VERSIONS. ID_LIKE is never sufficient.
# Mirrors scripts/launcher/launcher-logic.mjs and
# apps/desktop/src/main/platform/linux/linux-host-info.ts.
set -u

SENTRY_SUPPORTED_UBUNTU_VERSIONS="24.04 26.04"
SENTRY_SUPPORTED_HOST_LABEL="Ubuntu 24.04 LTS and 26.04 LTS"

sentry_os_release_path() {
  if [ -n "${SENTRY_OS_RELEASE_PATH:-}" ]; then
    printf '%s\n' "$SENTRY_OS_RELEASE_PATH"
  else
    printf '%s\n' "/etc/os-release"
  fi
}

# Raw value of one os-release field (quotes removed), or empty.
sentry_os_field() {
  local path="$(sentry_os_release_path)"
  local value=""
  if [ -f "$path" ]; then
    value=$(sed -n "s/^$1=//p" "$path" 2>/dev/null | head -n 1 | sed 's/^"//;s/"$//')
  fi
  printf '%s\n' "$value"
}

# Lower-cased ID field, or empty when unreadable.
sentry_os_id() {
  sentry_os_field ID | tr '[:upper:]' '[:lower:]'
}

# VERSION_ID field (e.g. 24.04), or empty when unreadable.
sentry_os_version_id() {
  sentry_os_field VERSION_ID
}

# Human-readable distro name for diagnostics (never a secret).
sentry_os_pretty() {
  local name="$(sentry_os_field PRETTY_NAME)"
  if [ -z "$name" ]; then name="$(sentry_os_field NAME)"; fi
  if [ -z "$name" ]; then name="unknown"; fi
  printf '%s\n' "$name" | head -c 200
}

# Exit 0 only on a supported Ubuntu LTS host. Prints nothing.
sentry_host_supported() {
  [ "$(sentry_os_id)" = "ubuntu" ] || return 1
  local version="$(sentry_os_version_id)" supported
  for supported in $SENTRY_SUPPORTED_UBUNTU_VERSIONS; do
    if [ "$version" = "$supported" ]; then return 0; fi
  done
  return 1
}

# Fail closed unless this host is supported. Prints the exact support message.
sentry_require_supported_host() {
  if sentry_host_supported; then return 0; fi
  echo "Native Linux support currently targets $SENTRY_SUPPORTED_HOST_LABEL only."
  echo "Detected: $(sentry_os_pretty)."
  return 3
}

#!/usr/bin/env bash
# distros/ubuntu.sh — Ubuntu LTS (apt) package adapter.
# The ONLY apt knowledge in the launcher lives here. Generic checks stay in
# check-*.sh; the executable->package table mirrors UBUNTU_PACKAGES in
# scripts/launcher/launcher-logic.mjs (see test-package-map-sync.sh).
# Nothing here runs sudo without the person saying yes at a prompt.
set -u

# Capability list for the system-packages phase: executable/capability
# tokens (NOT package names). Node is not here: Ubuntu 24.04 ships Node 18,
# so the Node phase decides between the Ubuntu archive and NodeSource
# (sentry_ubuntu_install_node). ca-certificates has no executable and is
# package-checked by design.
SENTRY_UBUNTU_CAPABILITIES=(git curl ca-certificates bwrap socat)

# Map a probed executable/capability to its apt package. Returns 1 when unknown.
sentry_ubuntu_package_for() {
  case "$1" in
    git) printf '%s\n' "git" ;;
    curl) printf '%s\n' "curl" ;;
    ca-certificates) printf '%s\n' "ca-certificates" ;;
    node) printf '%s\n' "nodejs" ;;
    npm) printf '%s\n' "npm" ;;
    bwrap) printf '%s\n' "bubblewrap" ;;
    socat) printf '%s\n' "socat" ;;
    *) return 1 ;;
  esac
}

# Exit 0 when the apt package is installed.
sentry_ubuntu_package_installed() {
  dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'install ok installed'
}

# Print missing apt packages (one per line) for needed executables.
# 'ca-certificates' has no executable: it is checked via dpkg-query.
sentry_ubuntu_missing() {
  local miss=()
  local name pkg
  for name in "$@"; do
    pkg="$(sentry_ubuntu_package_for "$name")" || continue
    if [ "$name" = "ca-certificates" ]; then
      sentry_ubuntu_package_installed "$pkg" || miss+=("$pkg")
    else
      command -v "$name" >/dev/null 2>&1 || miss+=("$pkg")
    fi
  done
  if [ "${#miss[@]}" -gt 0 ]; then printf '%s\n' "${miss[@]}"; fi
  return 0
}

# Print the exact privileged command that would install the packages.
sentry_ubuntu_install_cmd() {
  printf 'sudo apt-get install -y'
  local pkg
  for pkg in "$@"; do printf ' %s' "$pkg"; done
  printf '\n'
}

# Ask before running a privileged step. Never silent sudo: with
# SENTRY_NON_INTERACTIVE=1 (or no TTY) the command is printed and the step
# fails closed instead of prompting. $1 = what is missing, $2 = command text.
sentry_ubuntu_confirm() {
  echo "Missing: $1"
  if [ "${SENTRY_NON_INTERACTIVE:-0}" = "1" ] || [ ! -t 0 ]; then
    echo "Run this yourself, then rerun: sentry setup"
    echo "  $2"
    return 1
  fi
  local answer=""
  read -r -p "Run '$2' with sudo now? [y/N] " answer || true
  case "$answer" in
    y | Y | yes | YES) return 0 ;;
  esac
  echo "Declined. Run this yourself, then rerun: sentry setup"
  echo "  $2"
  return 1
}

# Install packages with explicit consent (apt-get update first, nothing removed).
sentry_ubuntu_install() {
  local cmd="sudo apt-get update && $(sentry_ubuntu_install_cmd "$@")"
  sentry_ubuntu_confirm "system packages $*" "$cmd" || return 1
  sudo apt-get update && sudo apt-get install -y "$@"
}

# Major version of the nodejs package apt would install (empty when unknown).
# Reads `apt-cache policy nodejs`, e.g. "Candidate: 18.19.1+dfsg-6ubuntu5".
sentry_ubuntu_apt_node_major() {
  command -v apt-cache >/dev/null 2>&1 || return 0
  apt-cache policy nodejs 2>/dev/null |
    sed -n 's/^ *Candidate: *//p' | head -n 1 |
    sed 's/^[0-9]*://' | sed -n 's/^\([0-9]\{1,\}\)\..*/\1/p'
}

# Where Node >= 22 comes from on this host: "archive" when the Ubuntu
# archive already carries it, otherwise "nodesource" (official NodeSource
# Node 22 repository, the same source the Windows WSL setup uses).
sentry_ubuntu_node_source() {
  local major="$(sentry_ubuntu_apt_node_major)"
  if [ -n "$major" ] && [ "$major" -ge 22 ]; then
    printf '%s\n' "archive"
  else
    printf '%s\n' "nodesource"
  fi
}

SENTRY_NODESOURCE_SETUP_URL="https://deb.nodesource.com/setup_22.x"

# Print the exact commands that install Node >= 22 with npm.
sentry_ubuntu_node_install_cmd() {
  if [ "$(sentry_ubuntu_node_source)" = "archive" ]; then
    printf '%s\n' "sudo apt-get install -y nodejs npm"
  else
    printf '%s\n' "curl -fsSL $SENTRY_NODESOURCE_SETUP_URL -o /tmp/nodesource_setup.sh && sudo bash /tmp/nodesource_setup.sh && sudo apt-get install -y nodejs"
  fi
}

# Install Node >= 22 with explicit consent. NodeSource's nodejs package
# includes npm and replaces Ubuntu's older nodejs/npm packages.
sentry_ubuntu_install_node() {
  local source="$(sentry_ubuntu_node_source)"
  local cmd="$(sentry_ubuntu_node_install_cmd)"
  sentry_ubuntu_confirm "Node.js 22 or newer" "$cmd" || return 1
  if [ "$source" = "archive" ]; then
    local archive_status=0
    sudo apt-get install -y nodejs npm || archive_status=$?
    hash -r 2>/dev/null || true
    return "$archive_status"
  fi
  local script=""
  script="$(mktemp)" || return 1
  if ! curl -fsSL "$SENTRY_NODESOURCE_SETUP_URL" -o "$script"; then
    rm -f "$script"
    echo "Could not download the NodeSource setup script. Check the internet connection."
    return 1
  fi
  local status=0
  sudo bash "$script" && sudo apt-get install -y nodejs || status=$?
  rm -f "$script"
  hash -r 2>/dev/null || true
  return "$status"
}

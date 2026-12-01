#!/usr/bin/env bash
# commands/doctor.sh — non-destructive native diagnostics (Ubuntu LTS).
# Never prints secrets: versions/paths/presence only. Exit 1 on any FAIL.
set -u

# Node >= 22 install hint from the Ubuntu adapter (generic when unloaded).
sentry_doctor_node_hint() {
  if declare -F sentry_ubuntu_node_install_cmd >/dev/null; then
    sentry_ubuntu_node_install_cmd
  else
    printf '%s\n' "install Node.js 22 or newer, then rerun: sentry setup"
  fi
}

cmd_doctor() {
  local repo="$REPO_ROOT"
  local linux_dir="$repo/scripts/launcher/linux"
  local results_file="$(mktemp)"
  trap 'rm -f "$results_file"' RETURN
  doctor_add() { printf '%s|%s|%s\n' "$1" "$2" "${3:-}" >> "$results_file"; }

  echo ""
  echo "Sentry doctor (Ubuntu)"

  echo "Host"
  echo "----"
  local gated_ok=1
  if sentry_require_supported_host >/dev/null 2>&1; then
    doctor_add "Supported Ubuntu host" PASS "$(sentry_os_pretty)"
  else
    doctor_add "Supported Ubuntu host" FAIL "$(sentry_os_pretty): native support targets ${SENTRY_SUPPORTED_HOST_LABEL:-supported Ubuntu LTS releases} only"
    gated_ok=0
  fi

  echo "Repository"
  echo "----------"
  local gitver=""
  gitver=$(git --version 2>/dev/null || true)
  if [ -n "$gitver" ]; then doctor_add "Git" PASS "$gitver"; else doctor_add "Git" FAIL "not on PATH"; fi
  local top=""
  top=$(git -C "$repo" rev-parse --show-toplevel 2>/dev/null || true)
  if [ -n "$top" ]; then doctor_add "Repository" PASS "$top"; else doctor_add "Repository" FAIL "not a git checkout"; fi
  local porcelain=""
  porcelain=$(git -C "$repo" status --porcelain 2>/dev/null || true)
  if [ -z "$porcelain" ]; then doctor_add "Working tree" PASS "clean"; else doctor_add "Working tree" WARN "local changes present"; fi

  echo "Runtime"
  echo "-------"
  local node_bin="$(sentry_preferred_node)"
  if [ -n "$node_bin" ]; then
    local nver=""
    nver=$("$node_bin" --version 2>/dev/null || true)
    local nmajor="$(printf '%s' "$nver" | sed -n 's/^v\{0,1\}\([0-9]\{1,\}\)\..*/\1/p' | head -n 1)"
    if [ -n "$nmajor" ] && [ "$nmajor" -ge 22 ]; then
      doctor_add "Node" PASS "$nver ($node_bin)"
    else
      doctor_add "Node" FAIL "$nver (< 22): $(sentry_doctor_node_hint)"
    fi
  else
    doctor_add "Node" FAIL "missing: $(sentry_doctor_node_hint)"
  fi
  local entry="$HOME/.local/share/sentry/runtime/current/apps/runtime/dist/host.js"
  if [ -f "$entry" ]; then
    doctor_add "Runtime entry" PASS "$entry"
    local hello_out=""
    if hello_out=$(sentry_verify_runtime "$entry" "${node_bin:-node}" "$repo" 2>/dev/null) && printf '%s\n' "$hello_out" | grep -q '^RUNTIME_HELLO_OK'; then
      doctor_add "runtime.hello handshake" PASS "$(printf '%s\n' "$hello_out" | head -n 1)"
    else
      doctor_add "runtime.hello handshake" FAIL "handshake failed"
    fi
  else
    doctor_add "Runtime entry" FAIL "none deployed (run: sentry setup)"
  fi
  local current="$(readlink "$HOME/.local/share/sentry/runtime/current" 2>/dev/null || echo NONE)"
  doctor_add "Deployed runtime" "$([ "$current" != "NONE" ] && echo PASS || echo FAIL)" "$current"

  echo "System"
  echo "------"
  if [ "$gated_ok" = "1" ]; then
    local sys_state="$(bash "$linux_dir/check-systemd.sh" | tail -n 1)"
    case "$sys_state" in
      SYSTEMD_OK) doctor_add "systemd user manager" PASS "ready" ;;
      SYSTEMD_BIN_MISSING) doctor_add "systemd user manager" FAIL "systemd binaries missing" ;;
      *)
        doctor_add "systemd user manager" FAIL "not responding ($sys_state): sudo loginctl enable-linger $USER, then rerun"
        ;;
    esac
    local sandbox_out="$(bash "$linux_dir/check-sandbox.sh")"
    if printf '%s\n' "$sandbox_out" | grep -q '^HAVE-socat$'; then
      doctor_add "socat" PASS "$(printf '%s\n' "$sandbox_out" | grep '^SOCAT_VERSION=' | head -n 1)"
    else
      doctor_add "socat" FAIL "not installed (GLM sandbox requires it): sudo apt-get install -y socat"
    fi
    if printf '%s\n' "$sandbox_out" | grep -q '^HAVE-bubblewrap$'; then
      doctor_add "bubblewrap" PASS "$(printf '%s\n' "$sandbox_out" | grep '^BWRAP_VERSION=' | head -n 1)"
    else
      doctor_add "bubblewrap" FAIL "not installed (GLM sandbox requires it): sudo apt-get install -y bubblewrap"
    fi
    if printf '%s\n' "$sandbox_out" | grep -q '^SANDBOX_INIT_OK$'; then
      doctor_add "Sandbox init" PASS "bubblewrap smoke passed (no model contact)"
    else
      local restricted_note=""
      if declare -F sentry_userns_restricted >/dev/null && sentry_userns_restricted; then
        restricted_note=" (Ubuntu's AppArmor user-namespace restriction is on: kernel.apparmor_restrict_unprivileged_userns=1)"
      fi
      doctor_add "Sandbox init" FAIL "bubblewrap cannot initialize: $(printf '%s\n' "$sandbox_out" | grep '^SANDBOX_INIT_FAIL' | head -n 1)$restricted_note"
    fi
  else
    doctor_add "systemd user manager" WARN "skipped: unsupported host"
    doctor_add "sandbox" WARN "skipped: unsupported host"
  fi

  echo "Agents"
  echo "------"
  if [ "$gated_ok" = "1" ] && [ -n "$node_bin" ]; then
    local pinned_oc="$(sentry_logic_pin "$repo" PINNED_OPENCODE_VERSION || true)"
    local oc_out="$(bash "$linux_dir/check-opencode.sh")"
    if [ -n "$pinned_oc" ] && printf '%s\n' "$oc_out" | grep -q "$pinned_oc"; then
      doctor_add "OpenCode executable" PASS "$pinned_oc preflight-probed"
    elif printf '%s\n' "$oc_out" | grep -q 'ABSENT'; then
      doctor_add "OpenCode executable" FAIL "not installed (run: sentry setup)"
    else
      doctor_add "OpenCode executable" WARN "untested version"
    fi
    local expected_ds="$(sed -n "s/.*DEEPSEEK_SDK_VERSION = '\([^']*\)'.*/\1/p" "$repo/packages/harness-deepseek/src/sdk.ts" | head -n 1)"
    local ds_out="$(bash "$linux_dir/check-deepseek.sh" "$expected_ds")"
    if printf '%s\n' "$ds_out" | grep -q 'DSH_OK'; then
      doctor_add "DeepSeek runtime" PASS "$expected_ds managed, preflight-probed"
    elif printf '%s\n' "$ds_out" | grep -q 'DSH_DRIFT'; then
      doctor_add "DeepSeek runtime" FAIL "managed binary version drift"
    elif printf '%s\n' "$ds_out" | grep -q 'DSH_BROKEN'; then
      doctor_add "DeepSeek runtime" FAIL "managed binary does not execute"
    else
      doctor_add "DeepSeek runtime" FAIL "managed dsh executable missing"
    fi
    local pinned_cc="$(sentry_logic_pin "$repo" PINNED_CLAUDE_CODE_VERSION || true)"
    local cl_out="$(bash "$linux_dir/check-claude.sh" "$pinned_cc")"
    if printf '%s\n' "$cl_out" | grep -q 'MANAGED_OK'; then
      doctor_add "Claude Code" PASS "$pinned_cc Sentry-managed native Linux"
    elif printf '%s\n' "$cl_out" | grep -q 'PATH_OK' && printf '%s\n' "$cl_out" | grep -q 'PATH_NATIVE=linux'; then
      doctor_add "Claude Code" PASS "$pinned_cc existing native install (global untouched)"
    elif printf '%s\n' "$cl_out" | grep -q '2.1.276'; then
      doctor_add "Claude Code" FAIL "known-incompatible 2.1.276; Sentry-managed $pinned_cc required"
    elif printf '%s\n' "$cl_out" | grep -q 'windows-mount'; then
      doctor_add "Claude Code" FAIL "Windows mount on PATH; Sentry-managed native binary required"
    else
      doctor_add "Claude Code" FAIL "no usable $pinned_cc binary"
    fi
    local br_out="$(bash "$linux_dir/check-browser.sh")"
    if printf '%s\n' "$br_out" | grep -q '^BROWSER_OK'; then
      doctor_add "Headless browser" PASS "Chrome $(printf '%s\n' "$br_out" | sed -n 's/^BROWSER_OK //p' | head -n 1) rendered a test page (agents use it for browser checks)"
    elif printf '%s\n' "$br_out" | grep -q '^BROWSER_MISSING'; then
      doctor_add "Headless browser" WARN "not installed: agents report browser checks as inconclusive (run: sentry setup)"
    elif printf '%s\n' "$br_out" | grep -q '^BROWSER_BROKEN'; then
      doctor_add "Headless browser" WARN "installed but unusable: $(printf '%s\n' "$br_out" | sed -n 's/^BROWSER_BROKEN //p' | head -n 1) (run: sentry setup)"
    else
      doctor_add "Headless browser" WARN "could not check (run: sentry setup)"
    fi
    local tm_out="$(bash "$linux_dir/check-terminal.sh")"
    if printf '%s\n' "$tm_out" | grep -q '^TERMINAL_OK'; then
      doctor_add "Claude sign-in terminal" PASS "script provides a terminal (Claude account sign-in can run)"
    elif printf '%s\n' "$tm_out" | grep -q '^TERMINAL_MISSING'; then
      doctor_add "Claude sign-in terminal" WARN "script (util-linux) not found: the Claude account sign-in cannot run; the API key sign-in still works"
    elif printf '%s\n' "$tm_out" | grep -q '^TERMINAL_BROKEN'; then
      doctor_add "Claude sign-in terminal" WARN "script did not provide a terminal: $(printf '%s\n' "$tm_out" | sed -n 's/^TERMINAL_BROKEN //p' | head -n 1); the API key sign-in still works"
    else
      doctor_add "Claude sign-in terminal" WARN "could not check (run: sentry setup)"
    fi
  else
    doctor_add "Agent tools" WARN "skipped: unsupported host or missing node"
  fi

  echo "Desktop"
  echo "-------"
  if [ -f "$repo/apps/desktop/dist/main/index.js" ] && [ -f "$repo/apps/desktop/dist/renderer/index.html" ]; then
    doctor_add "Desktop build" PASS "dist present"
  else
    doctor_add "Desktop build" FAIL "run: sentry setup"
  fi
  local exe="$(sentry_electron_binary "$repo")"
  if [ -n "$exe" ]; then doctor_add "Electron binary" PASS "present"; else doctor_add "Electron binary" FAIL "missing"; fi
  if [ -n "$exe" ] && declare -F sentry_apparmor_state >/dev/null; then
    case "$(sentry_apparmor_state "$exe")" in
      not-needed) doctor_add "Desktop sandbox (AppArmor)" PASS "user namespaces are not restricted on this host" ;;
      current) doctor_add "Desktop sandbox (AppArmor)" PASS "profile $(sentry_apparmor_profile_name "$exe") installed" ;;
      bad-path) doctor_add "Desktop sandbox (AppArmor)" FAIL "Electron path cannot be named in a profile: $exe" ;;
      *) doctor_add "Desktop sandbox (AppArmor)" FAIL "profile missing: Desktop cannot start (run: sentry setup)" ;;
    esac
  fi

  echo "CLI broker"
  echo "----------"
  local sock="$(sentry_broker_socket 2>/dev/null || true)"
  if [ -n "$sock" ]; then
    if sentry_broker_probe "$sock" >/dev/null 2>&1; then
      doctor_add "CLI broker" PASS "running ($sock)"
    else
      doctor_add "CLI broker" INFO "not running (sentry open to start)"
    fi
  else
    doctor_add "CLI broker" INFO "socket path unavailable"
  fi

  echo "Credentials"
  echo "-----------"
  # Presence-only credential signal (values never printed, never stored).
  local cred_present="" 
  if [ -n "$exe" ]; then
    cred_present=$( (cd "$repo/apps/desktop" && timeout 120 "$exe" . --sentry-credential-status 2>/dev/null || true) | grep -m 1 -c 'SENTRY_CREDENTIAL_STATUS=' || true)
  fi
  if [ "$cred_present" = "1" ]; then
    doctor_add "Provider credentials" INFO "Desktop reports presence; manage values in Settings -> Providers"
  else
    doctor_add "Provider credentials" INFO "verify in Desktop -> Settings -> Providers"
  fi

  echo ""
  echo "Sentry doctor"
  local line name level detail fails=0 warns=0
  while IFS='|' read -r name level detail; do
    [ -n "$name" ] || continue
    if [ "$level" = "PASS" ]; then echo "  [PASS] $name — $detail";
    elif [ "$level" = "WARN" ]; then echo "  [WARN] $name — $detail"; warns=$((warns + 1));
    elif [ "$level" = "INFO" ]; then echo "  [INFO] $name — $detail";
    else echo "  [FAIL] $name — $detail"; fails=$((fails + 1)); fi
  done < "$results_file"
  echo ""
  if [ "$fails" -eq 0 ]; then
    echo "Doctor result: READY (core infrastructure)"
    if [ "$warns" -gt 0 ]; then echo "Configuration: some provider credentials are missing — configure them in Desktop Settings -> Providers."; fi
    return 0
  fi
  echo "Doctor result: NOT READY"
  echo "See docs/setup/cachyos-launcher.md. Never paste API keys into bug reports."
  return 1
}


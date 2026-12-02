#!/usr/bin/env bash
set -euo pipefail

SOURCE="${BASH_SOURCE[0]}"
while [ -L "$SOURCE" ]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  TARGET="$(readlink "$SOURCE")"
  if [[ "$TARGET" == /* ]]; then
    SOURCE="$TARGET"
  else
    SOURCE="$DIR/$TARGET"
  fi
done

CLI_DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
APP_DIR="$(cd -P "$CLI_DIR/../../.." && pwd)"
APP_BIN="$APP_DIR/Contents/MacOS/Sentry"
CLI_JS="$CLI_DIR/sentry-cli.cjs"
LIMACTL="$APP_DIR/Contents/Resources/lima/bin/limactl"
BUILD_ID="$APP_DIR/Contents/Resources/app/build-identity.json"
LIMA_HOME_DEFAULT="$HOME/Library/Application Support/Sentry/lima"
INSTANCE="${SENTRY_LIMA_INSTANCE:-sentry-linux}"

if [ ! -x "$APP_BIN" ]; then
  echo "Packaged Sentry.app binary unavailable at $APP_BIN" >&2
  exit 1
fi
if [ ! -f "$CLI_JS" ]; then
  echo "Packaged Sentry CLI entrypoint unavailable at $CLI_JS" >&2
  exit 1
fi

COMMAND="${1:-help}"
if [ $# -gt 0 ]; then shift; fi

case "$COMMAND" in
  help|--help|-h)
    echo 'Usage: sentry <open|stop|status|doctor|version|cli|help> [args...]'
    echo "Bundle: $APP_DIR"
    echo ''
    echo 'Run "sentry cli --help" for full project, run, provider, and automation commands.'
    exit 0 ;;
  version|--version|-V)
    if [ -f "$BUILD_ID" ]; then
      cat "$BUILD_ID"
    else
      exec "$APP_BIN" --sentry-version
    fi
    exit 0 ;;
  cli)
    exec env ELECTRON_RUN_AS_NODE=1 "$APP_BIN" "$CLI_JS" "$@" ;;
  open)
    exec /usr/bin/open -a "$APP_DIR" ;;
  stop)
    exec "$APP_BIN" --sentry-control=stop ;;
  doctor|status)
    [ -f "$BUILD_ID" ] && cat "$BUILD_ID"
    if [ -x "$LIMACTL" ]; then
      echo "Bundled limactl: $("$LIMACTL" --version)"
    else
      echo "Bundled limactl: MISSING" >&2
      exit 1
    fi
    LIMA_HOME="${SENTRY_LIMA_HOME:-$LIMA_HOME_DEFAULT}" "$LIMACTL" list --format json "$INSTANCE" 2>/dev/null || echo "Lima instance '$INSTANCE' not yet provisioned (created automatically on first open)."
    exit 0 ;;
  *)
    echo "Unknown command: $COMMAND (run 'sentry cli <command>' or 'sentry help')" >&2
    exit 1 ;;
esac

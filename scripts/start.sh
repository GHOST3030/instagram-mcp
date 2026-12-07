#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Instagram MCP Server — Cross-Platform Start Script (Termux & Zorin OS)
# Supports: stdio (foreground), http (foreground | --daemon), oauth (foreground | --daemon)
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
DATA_DIR="${REPO_ROOT}/.data"
PID_FILE="${DATA_DIR}/instagram-mcp.pid"
LOG_FILE="${DATA_DIR}/instagram-mcp.log"
ENTRYPOINT="${REPO_ROOT}/dist/index.js"

usage() {
  cat >&2 <<EOF
Usage: $(basename "$0") [stdio|http|oauth] [--daemon]

Modes:
  stdio            Run MCP server over STDIO (foreground only; for local Antigravity)
  http             Run Streamable HTTP MCP server (supports --daemon)
  oauth            Run OAuth callback / token onboarding server (supports --daemon)

Options:
  --daemon, -d     Run in background (http and oauth modes only)
                   PID file: ${PID_FILE}
                   Log file: ${LOG_FILE}
  --help, -h       Show this help message
EOF
}

MODE="${MCP_TRANSPORT:-stdio}"
DAEMON=0
MODE_SET=0

for arg in "$@"; do
  case "$arg" in
    stdio|http|oauth)
      if [[ "$MODE_SET" -eq 1 ]]; then
        printf '[ERROR] Multiple modes specified.\n' >&2
        usage
        exit 1
      fi
      MODE="$arg"
      MODE_SET=1
      ;;
    --daemon|-d)
      DAEMON=1
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      printf '[ERROR] Unknown argument: %s\n' "$arg" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ "$MODE" != "stdio" && "$MODE" != "http" && "$MODE" != "oauth" ]]; then
  printf '[ERROR] Invalid mode "%s". Expected one of: stdio, http, oauth.\n' "$MODE" >&2
  exit 1
fi

if [[ "$MODE" == "stdio" && "$DAEMON" -eq 1 ]]; then
  printf '[ERROR] --daemon is not supported in stdio mode (MCP clients require foreground stdin/stdout).\n' >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  printf '[ERROR] node is not installed or not in PATH.\n' >&2
  exit 1
fi

cd "$REPO_ROOT"

# Ensure dist/index.js exists (build automatically if missing)
if [[ ! -f "$ENTRYPOINT" ]]; then
  printf '[INFO]  %s not found; running npm run build...\n' "$ENTRYPOINT" >&2
  if [[ ! -d "${REPO_ROOT}/node_modules" ]]; then
    printf '[ERROR] node_modules is missing. Run ./scripts/setup-termux.sh or ./scripts/setup-zorin.sh (or npm install) first.\n' >&2
    exit 1
  fi
  if [[ "$MODE" == "stdio" ]]; then
    # Keep stdout completely clean in stdio mode so MCP JSON-RPC is never polluted
    npm run build >&2
  else
    npm run build
  fi
fi

if [[ ! -f "$ENTRYPOINT" ]]; then
  printf '[ERROR] Build completed but %s still does not exist.\n' "$ENTRYPOINT" >&2
  exit 1
fi

mkdir -p "$DATA_DIR"

if [[ "$DAEMON" -eq 0 ]]; then
  if [[ "$MODE" != "stdio" ]]; then
    printf '[INFO]  Starting instagram-mcp in %s mode (foreground)...\n' "$MODE" >&2
  fi
  export MCP_TRANSPORT="$MODE"
  exec node "$ENTRYPOINT"
fi

# Daemon mode (http or oauth)
if [[ -f "$PID_FILE" ]]; then
  EXISTING_PID="$(tr -d '[:space:]' < "$PID_FILE" || true)"
  if [[ "$EXISTING_PID" =~ ^[0-9]+$ ]] && kill -0 "$EXISTING_PID" 2>/dev/null; then
    printf '[ERROR] instagram-mcp is already running in daemon mode (PID %s).\n' "$EXISTING_PID" >&2
    printf '        Run ./scripts/stop.sh first if you want to restart it.\n' >&2
    exit 1
  else
    printf '[WARN]  Removing stale PID file (%s).\n' "$PID_FILE" >&2
    rm -f "$PID_FILE"
  fi
fi

printf '[INFO]  Starting instagram-mcp in %s mode (daemon)...\n' "$MODE"
MCP_TRANSPORT="$MODE" nohup node "$ENTRYPOINT" >> "$LOG_FILE" 2>&1 < /dev/null &
SERVER_PID=$!
printf '%s\n' "$SERVER_PID" > "$PID_FILE"

# Brief grace check to verify the process did not crash immediately on startup
sleep 1
if ! kill -0 "$SERVER_PID" 2>/dev/null; then
  printf '[ERROR] instagram-mcp exited immediately after startup (PID %s).\n' "$SERVER_PID" >&2
  rm -f "$PID_FILE"
  if [[ -f "$LOG_FILE" ]]; then
    printf '[ERROR] Last 20 lines of %s:\n' "$LOG_FILE" >&2
    tail -n 20 "$LOG_FILE" >&2 || true
  fi
  exit 1
fi

printf '[INFO]  instagram-mcp started (mode=%s, PID=%s).\n' "$MODE" "$SERVER_PID"
printf '[INFO]  PID file: %s\n' "$PID_FILE"
printf '[INFO]  Log file: %s\n' "$LOG_FILE"
printf '[INFO]  Stop with: ./scripts/stop.sh\n'

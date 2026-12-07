#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Instagram MCP Server — Cross-Platform Stop Script (Termux & Zorin OS)
# Gracefully stops a background daemon tracked in .data/instagram-mcp.pid
# using SIGTERM with wait + SIGKILL fallback. No sudo, no systemd.
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
PID_FILE="${REPO_ROOT}/.data/instagram-mcp.pid"
GRACE_SECONDS=10

info()  { printf '[INFO]  %s\n' "$*"; }
warn()  { printf '[WARN]  %s\n' "$*" >&2; }
error() { printf '[ERROR] %s\n' "$*" >&2; }

if [[ ! -f "$PID_FILE" ]]; then
  info "No PID file found at ${PID_FILE}. Server does not appear to be running in daemon mode."
  exit 0
fi

PID="$(tr -d '[:space:]' < "$PID_FILE" || true)"

if ! [[ "$PID" =~ ^[0-9]+$ ]]; then
  warn "Invalid PID content in ${PID_FILE}; removing file."
  rm -f "$PID_FILE"
  exit 0
fi

if ! kill -0 "$PID" 2>/dev/null; then
  warn "Process ${PID} is not running. Cleaning up stale PID file."
  rm -f "$PID_FILE"
  exit 0
fi

info "Sending SIGTERM to instagram-mcp (PID ${PID})..."
kill -TERM "$PID" 2>/dev/null || true

ELAPSED=0
while kill -0 "$PID" 2>/dev/null; do
  if [[ "$ELAPSED" -ge "$GRACE_SECONDS" ]]; then
    warn "Process ${PID} did not exit within ${GRACE_SECONDS}s; sending SIGKILL..."
    kill -KILL "$PID" 2>/dev/null || true
    sleep 1
    break
  fi
  sleep 1
  ELAPSED=$((ELAPSED + 1))
done

if kill -0 "$PID" 2>/dev/null; then
  error "Failed to stop process ${PID}."
  exit 1
fi

rm -f "$PID_FILE"
info "instagram-mcp (PID ${PID}) stopped cleanly and PID file removed."

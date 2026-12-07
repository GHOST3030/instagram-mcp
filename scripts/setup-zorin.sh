#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Instagram MCP Server — Zorin OS (Linux) Setup Script
# Strictly Node.js / TypeScript / POSIX shell. No sudo, no systemd, no Python.
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MIN_NODE_MAJOR=20

info()  { printf '[INFO]  %s\n' "$*"; }
warn()  { printf '[WARN]  %s\n' "$*" >&2; }
error() { printf '[ERROR] %s\n' "$*" >&2; }

# 1. Check required tools without reinstalling Node if already present
MISSING_TOOLS=()
for cmd in git node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    MISSING_TOOLS+=("$cmd")
  fi
done

if [[ ${#MISSING_TOOLS[@]} -gt 0 ]]; then
  error "Missing required command(s): ${MISSING_TOOLS[*]}"
  cat >&2 <<EOF

Install Node.js LTS (>= ${MIN_NODE_MAJOR}) without requiring system-wide changes via nvm or fnm,
or install via your preferred package manager, then re-run this script.
  Example (nvm):
    nvm install --lts
    nvm use --lts
EOF
  exit 1
fi

NODE_VERSION_RAW="$(node -v)"
NODE_MAJOR="${NODE_VERSION_RAW#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"

if ! [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || [[ "$NODE_MAJOR" -lt "$MIN_NODE_MAJOR" ]]; then
  error "Node.js >= ${MIN_NODE_MAJOR} is required, but found ${NODE_VERSION_RAW}."
  printf 'Switch to Node.js LTS (>= %d) using nvm/fnm or your package manager and re-run.\n' "$MIN_NODE_MAJOR" >&2
  exit 1
fi

info "Using existing Node.js ${NODE_VERSION_RAW}, npm $(npm -v), git $(git --version | awk '{print $3}')."

# 2. Install dependencies and build
cd "$REPO_ROOT"
info "Installing npm dependencies in ${REPO_ROOT}..."
npm install

info "Building TypeScript project..."
npm run build

# 3. Prepare runtime directories and .env
mkdir -p "${REPO_ROOT}/.data"

if [[ ! -f "${REPO_ROOT}/.env" ]]; then
  if [[ -f "${REPO_ROOT}/.env.example" ]]; then
    cp "${REPO_ROOT}/.env.example" "${REPO_ROOT}/.env"
    chmod 600 "${REPO_ROOT}/.env" 2>/dev/null || true
    info "Created .env from .env.example (permissions set to 600)."
  else
    warn ".env.example not found; skipping .env creation."
  fi
else
  info ".env already exists; leaving it untouched."
fi

# 4. Generate random secret hints using Node.js crypto
GENERATED_ENC_KEY="$(node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log(randomBytes(32).toString('hex'))")"
GENERATED_AUTH_TOKEN="$(node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log(randomBytes(32).toString('hex'))")"

cat <<EOF

=============================================================================
Zorin OS Setup Complete
=============================================================================

Generated random secret values you can paste into ${REPO_ROOT}/.env:
  TOKEN_ENCRYPTION_KEY=${GENERATED_ENC_KEY}
  MCP_HTTP_AUTH_TOKEN=${GENERATED_AUTH_TOKEN}

(Keep these values private. Never commit .env to Git.)

Next Steps:
  1. Edit ${REPO_ROOT}/.env with your Meta / Instagram App credentials:
       INSTAGRAM_APP_ID=...
       INSTAGRAM_APP_SECRET=...
       INSTAGRAM_REDIRECT_URI=https://<your-tunnel-domain>/auth/instagram/callback
       TOKEN_ENCRYPTION_KEY=<64-char hex key above>
       MCP_HTTP_AUTH_TOKEN=<strong bearer token above>

  2. Verify health:
       npm run health

  3. Start modes:
       STDIO (local Antigravity):  ./scripts/start.sh stdio
       HTTP (foreground):          ./scripts/start.sh http
       HTTP (background daemon):   ./scripts/start.sh http --daemon
       OAuth helper server:        ./scripts/start.sh oauth
       Stop background daemon:     ./scripts/stop.sh

  4. Google Antigravity CLI/IDE Integration (local STDIO example):
     Add to your Antigravity MCP config JSON:
     {
       "mcpServers": {
         "instagram": {
           "command": "node",
           "args": ["${REPO_ROOT}/dist/index.js"],
           "env": {
             "MCP_TRANSPORT": "stdio"
           }
         }
       }
     }

See docs/ZORIN_SETUP.md for full Zorin OS, Antigravity, and OAuth tunnel instructions.
EOF

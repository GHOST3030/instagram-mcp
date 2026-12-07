#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Instagram MCP Server — Termux (Android) Setup Script
# Strictly Node.js / TypeScript / POSIX shell. No sudo, no systemd, no Python.
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MIN_NODE_MAJOR=20

info()  { printf '[INFO]  %s\n' "$*"; }
warn()  { printf '[WARN]  %s\n' "$*" >&2; }
error() { printf '[ERROR] %s\n' "$*" >&2; }

# 1. Detect Termux environment
IS_TERMUX=0
if [[ -n "${PREFIX:-}" && "${PREFIX}" == *"com.termux"* ]] || command -v termux-info >/dev/null 2>&1; then
  IS_TERMUX=1
  info "Termux environment detected (PREFIX=${PREFIX:-unknown})."
else
  warn "Termux environment not detected (\$PREFIX does not point to Termux and termux-info was not found)."
  warn "Continuing anyway — this script is portable and does not require sudo or systemd."
fi

# 2. Check required tools: git, node (>= 20), npm
MISSING_TOOLS=()
for cmd in git node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    MISSING_TOOLS+=("$cmd")
  fi
done

if [[ ${#MISSING_TOOLS[@]} -gt 0 ]]; then
  error "Missing required command(s): ${MISSING_TOOLS[*]}"
  if [[ "$IS_TERMUX" -eq 1 ]]; then
    printf '\nInstall them in Termux with:\n' >&2
    printf '  pkg update && pkg upgrade -y\n' >&2
    printf '  pkg install -y nodejs-lts git\n\n' >&2
  else
    printf '\nPlease install Git and Node.js LTS (>= %d) and re-run this script.\n\n' "$MIN_NODE_MAJOR" >&2
  fi
  exit 1
fi

NODE_VERSION_RAW="$(node -v)"
NODE_MAJOR="${NODE_VERSION_RAW#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"

if ! [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || [[ "$NODE_MAJOR" -lt "$MIN_NODE_MAJOR" ]]; then
  error "Node.js >= ${MIN_NODE_MAJOR} is required, but found ${NODE_VERSION_RAW}."
  if [[ "$IS_TERMUX" -eq 1 ]]; then
    printf '\nUpgrade Node.js LTS in Termux with:\n' >&2
    printf '  pkg update && pkg upgrade -y && pkg install -y nodejs-lts\n\n' >&2
  fi
  exit 1
fi

info "Node.js ${NODE_VERSION_RAW}, npm $(npm -v), git $(git --version | awk '{print $3}')."

# 3. Install dependencies and build
cd "$REPO_ROOT"
info "Installing npm dependencies in ${REPO_ROOT}..."
npm install

info "Building TypeScript project..."
npm run build

# 4. Prepare runtime directories and .env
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

# 5. Generate random secret hints using Node.js crypto
GENERATED_ENC_KEY="$(node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log(randomBytes(32).toString('hex'))")"
GENERATED_AUTH_TOKEN="$(node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log(randomBytes(32).toString('hex'))")"

cat <<EOF

=============================================================================
Termux Setup Complete
=============================================================================

Generated random secret values you can paste into ${REPO_ROOT}/.env:
  TOKEN_ENCRYPTION_KEY=${GENERATED_ENC_KEY}
  MCP_HTTP_AUTH_TOKEN=${GENERATED_AUTH_TOKEN}

(Keep these values private. Never commit .env to Git.)

Next Steps:
  1. Edit .env and configure your Meta App credentials:
       INSTAGRAM_APP_ID=...
       INSTAGRAM_APP_SECRET=...
       INSTAGRAM_REDIRECT_URI=https://<your-tunnel-domain>/auth/instagram/callback
       TOKEN_ENCRYPTION_KEY=<64-char hex key above>
       MCP_HTTP_AUTH_TOKEN=<strong bearer token above>

  2. Keep Termux awake while running the server (optional, recommended):
       termux-wake-lock

  3. Start the MCP server in HTTP mode (for remote Antigravity access):
       ./scripts/start.sh http
     Or run in the background (daemon mode, no systemd required):
       ./scripts/start.sh http --daemon
     Stop the background server with:
       ./scripts/stop.sh

  4. Run a health check:
       npm run health

  5. OAuth Callback Tunnel (Meta requires a public HTTPS redirect URI):
     - Cloudflare Tunnel:
         cloudflared tunnel --url http://127.0.0.1:8000
     - Or ngrok:
         ngrok http 8000
     Copy the resulting HTTPS URL into INSTAGRAM_REDIRECT_URI in .env and
     into your Meta App Dashboard -> Instagram API with Instagram Login.

See docs/TERMUX_SETUP.md for the full Termux guide.
EOF

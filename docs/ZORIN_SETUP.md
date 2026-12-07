# Zorin OS (Linux) Setup Guide

This guide walks through verifying Node.js LTS, building **Instagram MCP Server**, configuring `.env`, and integrating it with **Google Antigravity CLI/IDE** on Zorin OS (or any standard Linux desktop). No Python, `sudo`, or `systemd` is required.

---

## 1. Verify Prerequisites

Check that Node.js LTS (>= 20), `npm`, and `git` are installed:

```bash
node -v
npm -v
git --version
```

If Node.js >= 20 is already present, **do not reinstall it**. If you need to install or switch to Node.js LTS without `sudo`, use `nvm` or `fnm`:

```bash
# Example using nvm
nvm install --lts
nvm use --lts
```

---

## 2. Clone and Build

```bash
git clone <your-repo-url> instagram-mcp
cd instagram-mcp
./scripts/setup-zorin.sh
```

What `./scripts/setup-zorin.sh` does:
1. Verifies existing `node` (>= 20), `npm`, and `git` without reinstalling Node.js.
2. Runs `npm install` and `npm run build` to compile TypeScript into `dist/index.js`.
3. Copies `.env.example` to `.env` (with `chmod 600`) if `.env` does not already exist.
4. Generates random hex hints for `TOKEN_ENCRYPTION_KEY` and `MCP_HTTP_AUTH_TOKEN`.

---

## 3. Configure `.env`

Edit `.env` in the repository root:

```dotenv
# Default for local Antigravity integration
MCP_TRANSPORT=stdio
NODE_ENV=development
LOG_LEVEL=info

# HTTP / OAuth binding
HTTP_HOST=127.0.0.1
HTTP_PORT=8000
MCP_ALLOWED_HOSTS=127.0.0.1,localhost
MCP_HTTP_AUTH_TOKEN=<paste-64-char-hex-from-setup-script>

# Meta / Instagram API with Instagram Login
INSTAGRAM_APP_ID=<your-meta-app-id>
INSTAGRAM_APP_SECRET=<your-meta-app-secret>
INSTAGRAM_GRAPH_API_VERSION=v22.0
INSTAGRAM_REDIRECT_URI=https://<your-tunnel-domain>/auth/instagram/callback

# 64-char hex (32 bytes) AES-256-GCM key for encrypted token storage
TOKEN_ENCRYPTION_KEY=<paste-64-char-hex-from-setup-script>

# Keep write operations safe by default
DRY_RUN_DEFAULT=true
```

Verify environment and build readiness (no secrets are printed):

```bash
npm run health
```

---

## 4. Local STDIO Integration with Google Antigravity CLI / IDE

For local desktop usage on Zorin OS, **STDIO mode** is the simplest and most secure transport because Antigravity spawns the server process directly over stdin/stdout without opening a network port.

Add the following to your Antigravity MCP configuration JSON (replacing `/path/to/instagram-mcp` with your actual repository path):

```json
{
  "mcpServers": {
    "instagram": {
      "command": "node",
      "args": ["/path/to/instagram-mcp/dist/index.js"],
      "env": {
        "MCP_TRANSPORT": "stdio"
      }
    }
  }
}
```

Alternatively, you can point Antigravity to the portable start script (which automatically builds `dist/index.js` if missing and keeps stdout clean for MCP JSON-RPC):

```json
{
  "mcpServers": {
    "instagram": {
      "command": "/path/to/instagram-mcp/scripts/start.sh",
      "args": ["stdio"]
    }
  }
}
```

---

## 5. Running in Streamable HTTP Mode

If you want to run the server as a persistent HTTP endpoint (for HTTP-capable MCP clients, webhooks, or testing):

### Foreground

```bash
./scripts/start.sh http
```

### Background Daemon (No `systemd` Required)

```bash
./scripts/start.sh http --daemon
```

- PID file: `.data/instagram-mcp.pid`
- Log file: `.data/instagram-mcp.log`

Check health (including the `/health` endpoint):

```bash
node scripts/health-check.mjs --http
```

Stop the background daemon cleanly:

```bash
./scripts/stop.sh
```

### Connecting Antigravity over Local HTTP

```json
{
  "mcpServers": {
    "instagram-http": {
      "url": "http://127.0.0.1:8000/mcp",
      "headers": {
        "Authorization": "Bearer <your-MCP_HTTP_AUTH_TOKEN>"
      }
    }
  }
}
```

---

## 6. OAuth Setup with HTTPS Tunnel

Meta requires a **public HTTPS redirect URI** for the Instagram Login OAuth callback.

1. Start an HTTPS tunnel pointing to local port `8000`:
   - **Cloudflare Tunnel**:
     ```bash
     cloudflared tunnel --url http://127.0.0.1:8000
     ```
   - **ngrok**:
     ```bash
     ngrok http 8000
     ```
2. Set `INSTAGRAM_REDIRECT_URI` in `.env` to:
   ```dotenv
   INSTAGRAM_REDIRECT_URI=https://<your-tunnel-domain>/auth/instagram/callback
   ```
3. Register that exact callback URL in **Meta App Dashboard -> Instagram API with Instagram Login -> OAuth Redirect URIs**.
4. Start the OAuth helper server:
   ```bash
   ./scripts/start.sh oauth
   ```
5. Visit `http://127.0.0.1:8000/auth/instagram/start` (or the tunnel equivalent) in your browser, approve the permissions, and let the server encrypt and save your token locally (`~/.config/instagram-mcp/tokens.enc.json` by default).
6. Once authorized, stop the OAuth helper (`Ctrl+C` or `./scripts/stop.sh`) and use the MCP server in `stdio` or `http` mode.

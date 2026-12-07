# Termux (Android) Setup Guide

This guide walks through installing, configuring, and running **Instagram MCP Server** on Android via **Termux** using strictly Node.js LTS, TypeScript, and POSIX shell scripts (no Python, no `sudo`, no `systemd`).

---

## 1. Prerequisites

Install Termux from F-Droid or GitHub Releases (avoid the outdated Play Store build).

Update Termux packages and install **Node.js LTS** and **Git**:

```bash
pkg update && pkg upgrade -y
pkg install nodejs-lts git -y
```

Verify versions (Node.js >= 20 is required):

```bash
node -v
npm -v
git --version
```

---

## 2. Clone and Build

Clone the repository and run the Termux setup script:

```bash
git clone <your-repo-url> instagram-mcp
cd instagram-mcp
./scripts/setup-termux.sh
```

What `./scripts/setup-termux.sh` does:
1. Verifies the Termux environment (`$PREFIX` / `termux-info`), `node` (>= 20), `npm`, and `git`.
2. Runs `npm install` and `npm run build` to compile TypeScript into `dist/index.js`.
3. Copies `.env.example` to `.env` (with `chmod 600`) if `.env` does not already exist.
4. Prints freshly generated random hex values for `TOKEN_ENCRYPTION_KEY` and `MCP_HTTP_AUTH_TOKEN`.

---

## 3. Configure `.env`

Open `.env` with `nano` or `vi`:

```bash
nano .env
```

Set at minimum:

```dotenv
# Transport mode
MCP_TRANSPORT=http

# Bind to 0.0.0.0 ONLY when MCP_HTTP_AUTH_TOKEN is set to a strong random secret
HTTP_HOST=0.0.0.0
HTTP_PORT=8000

# Allow your Termux LAN IP / Tailscale IP / Tunnel hostname (comma-separated)
MCP_ALLOWED_HOSTS=127.0.0.1,localhost,192.168.1.50

# Required Bearer token for Streamable HTTP (/mcp)
MCP_HTTP_AUTH_TOKEN=<paste-64-char-hex-from-setup-script>

# Meta / Instagram API with Instagram Login
INSTAGRAM_APP_ID=<your-meta-app-id>
INSTAGRAM_APP_SECRET=<your-meta-app-secret>
INSTAGRAM_GRAPH_API_VERSION=v22.0
INSTAGRAM_REDIRECT_URI=https://<your-tunnel-domain>/auth/instagram/callback

# 64-char hex (32 bytes) AES-256-GCM key for encrypted token storage
TOKEN_ENCRYPTION_KEY=<paste-64-char-hex-from-setup-script>
```

> **Security note:** Never commit `.env` to Git. Never expose `HTTP_HOST=0.0.0.0` without setting a strong `MCP_HTTP_AUTH_TOKEN`.

---

## 4. Keep Termux Awake (`termux-wake-lock`)

Android aggressively suspends background processes. Before starting the server for extended sessions:

```bash
termux-wake-lock
```

Also disable Android battery optimization for the Termux app in **Android Settings -> Apps -> Termux -> Battery -> Unrestricted**.

When you are finished running the server, you can release the wake lock with:

```bash
termux-wake-unlock
```

---

## 5. Run the Server in HTTP Mode

### Foreground (interactive)

```bash
./scripts/start.sh http
```

### Background daemon (no `systemd` required)

```bash
./scripts/start.sh http --daemon
```

- PID file: `.data/instagram-mcp.pid`
- Log file: `.data/instagram-mcp.log`

Tail logs at any time:

```bash
tail -f .data/instagram-mcp.log
```

Stop the background server cleanly:

```bash
./scripts/stop.sh
```

Verify server health:

```bash
npm run health
# Or explicitly force an HTTP /health probe:
node scripts/health-check.mjs --http
```

---

## 6. OAuth Callback Tunnel (Meta HTTPS Requirement)

Meta's Instagram Login OAuth flow requires a **public HTTPS redirect URI**. Never hardcode temporary tunnel URLs in source code—always set `INSTAGRAM_REDIRECT_URI` in `.env`.

### Option A: Cloudflare Tunnel (Recommended)

Install `cloudflared` in Termux (or run it on a host forwarding to Termux):

```bash
pkg install cloudflared -y
cloudflared tunnel --url http://127.0.0.1:8000
```

### Option B: ngrok

If you have the Linux ARM64 `ngrok` binary installed in Termux:

```bash
ngrok http 8000
```

### Completing OAuth

1. Copy the HTTPS URL printed by Cloudflare Tunnel or ngrok (e.g. `https://example.trycloudflare.com`).
2. Update `.env`:
   ```dotenv
   INSTAGRAM_REDIRECT_URI=https://example.trycloudflare.com/auth/instagram/callback
   ```
3. Add the exact same URL under **Meta App Dashboard -> Instagram API with Instagram Login -> OAuth Redirect URIs**.
4. Start the OAuth helper or HTTP server (`./scripts/start.sh oauth` or `./scripts/start.sh http`) and open the `/auth/instagram/start` URL in your browser to authorize your Instagram Business/Creator account.

---

## 7. Connecting Remotely from Zorin OS Antigravity

Once the server is running on Termux in HTTP mode (`HTTP_HOST=0.0.0.0`, `MCP_HTTP_AUTH_TOKEN` set, and your Termux device reachable over LAN, Tailscale, or a tunnel):

1. Find your Termux IP address (e.g. `ip addr show wlan0` or your Tailscale IP) and ensure it is listed in `MCP_ALLOWED_HOSTS` in Termux's `.env`.
2. On your **Zorin OS** machine, add a remote Streamable HTTP entry to your Google Antigravity MCP configuration:

```json
{
  "mcpServers": {
    "instagram-termux": {
      "url": "http://<termux-lan-or-tailscale-ip>:8000/mcp",
      "headers": {
        "Authorization": "Bearer <your-MCP_HTTP_AUTH_TOKEN>"
      }
    }
  }
}
```

> If connecting over the public internet instead of LAN/Tailscale, always front the Termux server with HTTPS (e.g. Cloudflare Tunnel) so the Bearer token is encrypted in transit.

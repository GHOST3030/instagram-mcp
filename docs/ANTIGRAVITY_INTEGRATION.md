# Integrating `instagram-mcp` with Google Antigravity

This guide explains how to connect the **Instagram MCP Server** (`instagram-mcp`) to **Google Antigravity** using either:

1. **Local STDIO transport** (recommended when running Antigravity and `instagram-mcp` on the same Zorin OS / Linux machine).
2. **Remote Streamable HTTP transport** (recommended when hosting `instagram-mcp` on Termux / Android or a LAN server and connecting from Antigravity on Zorin OS).

---

## Prerequisites

1. Build the TypeScript server so `dist/index.js` exists:
   ```bash
   cd /home/ghost/Mywork/instagram-mcp
   npm install
   npm run build
   ```
2. Configure `.env` with your Meta Instagram App credentials (`INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `TOKEN_ENCRYPTION_KEY`, etc.).
3. Find the absolute path to your Node.js 20+ binary (Antigravity launches MCP servers without loading interactive shell profiles like `~/.bashrc` or `nvm`):
   ```bash
   which node
   # Example output: /usr/bin/node or /home/ghost/.nvm/versions/node/v22.14.0/bin/node
   ```

---

## Option 1: Local STDIO Transport (Same Machine)

Add the `instagram` server entry to either:
- Global Antigravity config: `~/.gemini/config/mcp_config.json`
- Project-scoped config: `.agents/mcp_config.json`

```json
{
  "mcpServers": {
    "instagram": {
      "command": "/usr/bin/node",
      "args": ["/home/ghost/Mywork/instagram-mcp/dist/index.js"],
      "env": {
        "MCP_TRANSPORT": "stdio",
        "LOG_LEVEL": "info",
        "DRY_RUN_DEFAULT": "true",
        "INSTAGRAM_APP_ID": "YOUR_INSTAGRAM_APP_ID",
        "INSTAGRAM_APP_SECRET": "YOUR_INSTAGRAM_APP_SECRET",
        "INSTAGRAM_REDIRECT_URI": "http://127.0.0.1:8000/auth/instagram/callback",
        "TOKEN_ENCRYPTION_KEY": "YOUR_64_HEX_CHAR_AES256_KEY"
      }
    }
  }
}
```

> **Note:** Replace `/usr/bin/node` with the exact output of `which node`. In STDIO mode, `instagram-mcp` writes **zero** logs to `stdout` (all Pino logs go to `stderr`) so the JSON-RPC stream stays clean.

### Completing OAuth While Using STDIO Mode

Because STDIO mode does not open an HTTP port, run the lightweight OAuth helper once to authorize your Instagram Professional account:

```bash
npm run start:oauth
```

Then open `http://127.0.0.1:8000/auth/instagram/start?redirect=true` in your browser (or call the `instagram_get_auth_url` MCP tool from Antigravity). Once authorized, stop the OAuth helper—the encrypted 60-day token is saved at `~/.config/instagram-mcp/tokens.enc.json` and automatically used by the STDIO server.

---

## Option 2: Remote Streamable HTTP Transport (Termux <-> Zorin OS)

Use this mode when running `instagram-mcp` on an Android phone (Termux) or another host on your LAN/Tailscale network and connecting from Antigravity on Zorin OS.

### 1. Start the Server in Streamable HTTP Mode

Generate a strong Bearer token:
```bash
openssl rand -hex 32
```

Set the following in `.env` on the host running `instagram-mcp` (e.g., Termux at `192.168.1.50` or a Tailscale IP):
```env
MCP_TRANSPORT=http
HTTP_HOST=0.0.0.0
HTTP_PORT=8000
MCP_ALLOWED_HOSTS=127.0.0.1,localhost,192.168.1.50
MCP_HTTP_AUTH_TOKEN=YOUR_GENERATED_BEARER_TOKEN
DRY_RUN_DEFAULT=true
```

> **Security Guardrail:** `instagram-mcp` refuses to bind to non-loopback addresses (`0.0.0.0`, LAN IPs, etc.) unless `MCP_HTTP_AUTH_TOKEN` is set. Every `/mcp` request is validated with constant-time Bearer token comparison and `Host` header allowlisting (DNS rebinding protection).

Start the server:
```bash
npm run start:http
```

### 2. Configure Antigravity to Connect via Streamable HTTP

Add the remote server entry to `~/.gemini/config/mcp_config.json` (or `.agents/mcp_config.json`):

```json
{
  "mcpServers": {
    "instagram": {
      "serverUrl": "http://192.168.1.50:8000/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_GENERATED_BEARER_TOKEN"
      }
    }
  }
}
```

*(For production internet-facing deployments, terminate TLS in front of `instagram-mcp` using Caddy, Nginx, or Tailscale Serve and use `https://...` for `serverUrl`.)*

---

## Verification Steps

1. **Check HTTP Health (HTTP mode only):**
   ```bash
   curl -s http://127.0.0.1:8000/health | jq .
   ```
   Expected response:
   ```json
   {
     "status": "ok",
     "service": "instagram-mcp",
     "version": "1.0.0",
     "transport": "http",
     "authenticated": false
   }
   ```

2. **Restart / Reload Antigravity** so it loads the updated `mcp_config.json`.

3. **Verify Tool Discovery & Auth Status in Antigravity:**
   Ask Antigravity:
   > "Call `instagram_auth_status` and `instagram_get_webhook_status` to check my Instagram MCP connection."

4. **Verify Safe Dry-Run Behavior on Write Tools:**
   Ask Antigravity:
   > "Preview publishing an image with `instagram_publish_image` using `https://example.com/photo.jpg`."

   All write tools (`instagram_publish_*`, `instagram_reply_to_comment`, `instagram_hide_comment`, `instagram_send_message`, `instagram_refresh_token`, `instagram_disconnect`) default to **dry-run mode** and will return a preview payload without mutating Instagram until explicitly called with both `execute: true` and `approval_confirmed: true`.

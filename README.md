# Instagram MCP Server (TypeScript)

Production-minded **Model Context Protocol (MCP)** server for the official **Instagram Platform API with Instagram Login** (`graph.instagram.com`), built with **Node.js LTS + TypeScript + Official MCP SDK + Fastify + Zod + Pino + Vitest**.

Runs from the **same TypeScript codebase** on:
- **Android Termux**
- **Zorin OS (Linux)**
- **Google Antigravity CLI & IDE** (local STDIO or authenticated remote Streamable HTTP)

> **Zero Python**: 100% TypeScript / Node.js / POSIX shell.

## Architecture

```text
instagram-mcp/
├── src/
│   ├── index.ts                 # CLI entrypoint (stdio | http | oauth) + signal handling
│   ├── config/env.ts            # Zod-validated environment configuration
│   ├── auth/                    # Instagram Login OAuth 2.0, CSRF state, AES-256-GCM token storage
│   ├── api/                     # graph.instagram.com client, account, media, publishing, comments, messaging, insights
│   ├── mcp/
│   │   ├── server.ts            # McpServer factory
│   │   ├── tools/               # 21 validated MCP tools (write tools dry-run by default)
│   │   └── transports/          # STDIO + authenticated Streamable HTTP (Fastify)
│   ├── webhooks/                # Meta hub verification + X-Hub-Signature-256 HMAC verification
│   └── utils/                   # Errors, stderr Pino logger, SSRF/path security, dry-run approval gate
├── scripts/                     # Cross-platform Termux/Zorin setup, start, stop, health-check
├── tests/                       # Vitest unit & integration test suite (mocked Meta API)
└── docs/                        # Setup guides, OAuth security, API capability matrix, security audit
```

## Quick Start

### Zorin OS (Linux)
```bash
./scripts/setup-zorin.sh
cp -n .env.example .env
# Edit .env with your Meta App ID, App Secret, Redirect URI, and TOKEN_ENCRYPTION_KEY
npm run build
npm test
```

### Android Termux
```bash
pkg update && pkg upgrade -y
pkg install nodejs-lts git -y
./scripts/setup-termux.sh
```

## Transports

- **STDIO (local Antigravity)**: `npm run start:stdio` or `./scripts/start.sh stdio`
- **Streamable HTTP (remote Termux ↔ Zorin)**: `npm run start:http` or `./scripts/start.sh http --daemon`
- **OAuth-only helper**: `npm run start:oauth` or `./scripts/start.sh oauth`
- **Stop daemon**: `./scripts/stop.sh`
- **Health check**: `npm run health`

## Safety & Dry-Run Approval

All write tools (`instagram_publish_*`, `instagram_reply_to_comment`, `instagram_hide_comment`, `instagram_send_message`, `instagram_disconnect`) default to **dry-run mode** and require explicit `execute: true` and `approval_confirmed: true` before mutating Instagram state.

## Documentation

- [Zorin OS Setup](docs/ZORIN_SETUP.md)
- [Termux Setup](docs/TERMUX_SETUP.md)
- [OAuth & Security Guide](docs/OAUTH_SECURITY.md)
- [API Capability Matrix](docs/API_CAPABILITY_MATRIX.md)
- [Antigravity Integration](docs/ANTIGRAVITY_INTEGRATION.md)
- [Security Audit](docs/SECURITY_AUDIT.md)
- [Final Engineering Report](FINAL_REPORT.md)

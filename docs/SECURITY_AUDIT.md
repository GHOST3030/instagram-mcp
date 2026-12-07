# Security Audit Report — Instagram MCP Server

**Project:** `instagram-mcp` (TypeScript / Node.js 20+)  
**Audit Scope:** Full static code review and automated Vitest security verification across `src/config`, `src/auth`, `src/api`, `src/webhooks`, `src/mcp`, `src/utils`, and `scripts/`.  
**Status:** **PASS** (with operational hardening recommendations noted below for internet-facing deployments).

---

## 1. Executive Summary

The `instagram-mcp` server implements a defense-in-depth security posture suitable for local developer workstations (Zorin OS / Linux, Android Termux) and controlled Streamable HTTP deployments:

- **Zero live credentials required for testing** and **zero Python dependencies**.
- **Strict Instagram Login OAuth 2.0 scope isolation** (`instagram_business_*` only) with mandatory single-use, constant-time CSRF `state` validation.
- **Always-on AES-256-GCM encryption at rest** for persisted tokens with `0600` file permissions and `0700` parent directories.
- **STDIO protocol safety** via Pino logging strictly to `stderr` (`fd 2`) with comprehensive secret redaction paths.
- **Dry-run by default** on every state-mutating MCP tool (`execute: true` AND `approval_confirmed: true` required).
- **SSRF and Graph ID injection protections** on all media URLs and Graph API object identifiers.
- **Mandatory HMAC-SHA256 webhook signature verification** (`X-Hub-Signature-256`) using `crypto.timingSafeEqual` and zero PII retention.
- **Streamable HTTP hardening**: loopback-only default, non-loopback refusal without `MCP_HTTP_AUTH_TOKEN`, `Host` header DNS-rebinding allowlist, strict non-wildcard CORS, and 1 MiB body limit.

---

## 2. Detailed Control-by-Control Audit

### 2.1 OAuth 2.0 CSRF State & Scope Coherency
- **Files:** `src/config/env.ts`, `src/auth/oauth.ts`, `src/auth/callback.ts`
- **Controls Verified:**
  - `loadConfig()` and `InstagramOAuthService.resolveValidatedScopes()` strictly enforce the coherent **Instagram API with Instagram Login** scope family (`instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_comments`, `instagram_business_manage_messages`, `instagram_business_manage_insights`). Mixed Facebook Login scopes (`instagram_basic`, `pages_show_list`, etc.) are rejected immediately.
  - `createAuthorizationUrl()` sets `enable_fb_login=0` and `force_authentication=1`, and generates a 256-bit cryptographically random `state` (`crypto.randomBytes(32).toString('base64url')`).
  - `validateAndConsumeState()` cannot be disabled, uses `timingSafeCompare()` across pending states, enforces a 10-minute TTL, bounds pending state memory (`MAX_PENDING_STATES = 1000`), and deletes each state immediately upon validation (single-use; replay rejected with `OAuthStateError`).
  - Trailing `#_` fragments appended by Instagram to authorization codes are stripped cleanly via `stripTrailingInstagramCodeFragment()`.
  - HTML callback responses escape all dynamic values via `escapeHtml()` and apply `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`.

### 2.2 Token Encryption at Rest & Lifecycle Management
- **Files:** `src/auth/token-storage.ts`, `src/auth/token-manager.ts`
- **Controls Verified:**
  - `TokenStorage.save()` encrypts the serialized token payload using **AES-256-GCM** with a fresh 96-bit random IV per write and stores `{ version, algorithm, iv, authTag, ciphertext }`. Plaintext access tokens and user IDs never appear on disk.
  - Files are written atomically (temp file + rename) with `0o600` permissions inside `0o700` directories.
  - When `TOKEN_ENCRYPTION_KEY` is omitted, a 32-byte random key is created exclusively (`flag: 'wx'`) at `<filePath>.key` with `0o600` permissions.
  - Tampered ciphertext, wrong keys, or corrupted envelopes fail GCM authentication and throw `SecurityError`.
  - `TokenManager` enforces Meta's 24-hour minimum token age (`MIN_REFRESH_AGE_MS`) before refreshing, deduplicates concurrent refreshes (`refreshInFlight`), and never returns raw access tokens from `getStatus()` (only `redactTokenPreview()`).

### 2.3 Secrets Handling & Log Redaction
- **Files:** `src/utils/logger.ts`, `src/utils/security.ts`, `src/api/client.ts`, `.gitignore`
- **Controls Verified:**
  - `createLogger()` writes exclusively to `pino.destination(2)` (`stderr`), preventing stdout corruption under MCP STDIO transport.
  - Pino `redact` strips `accessToken`, `access_token`, `clientSecret`, `client_secret`, `appSecret`, `INSTAGRAM_APP_SECRET`, `TOKEN_ENCRYPTION_KEY`, `MCP_HTTP_AUTH_TOKEN`, `authorization`, `Authorization`, and wildcard nested fields (`*.token`, `*.secret`, `*.password`).
  - `InstagramApiClient` transmits tokens strictly via `Authorization: Bearer <token>`, strips any accidental `access_token` query parameter in `buildUrl()`, and strips `access_token` from Meta's `paging.next` / `paging.previous` URLs before returning results to MCP callers.
  - `.gitignore` excludes `.env`, `.env.local`, `.env.*.local`, `*.key`, `*.pem`, `*.enc.json`, and `tokens.json`.

### 2.4 Write-Operation Dry-Run & Approval Gates
- **Files:** `src/utils/approval.ts`, `src/mcp/tools/publishing.ts`, `src/mcp/tools/comments.ts`, `src/mcp/tools/messaging.ts`, `src/mcp/tools/auth.ts`
- **Controls Verified:**
  - All 9 state-mutating MCP tools (`instagram_publish_image`, `instagram_publish_video`, `instagram_publish_reel`, `instagram_publish_carousel`, `instagram_reply_to_comment`, `instagram_hide_comment`, `instagram_send_message`, `instagram_refresh_token`, `instagram_disconnect`) include `writeApprovalFields` (`execute: false`, `approval_confirmed: false` by default).
  - `evaluateWriteApproval()` requires **both** `execute === true` AND `approval_confirmed === true` before any live Instagram API write or local token deletion is executed. Otherwise it returns `{ status: "dry_run", action, message, required_to_execute, preview }` without making any outbound Meta API call.

### 2.5 SSRF, Graph ID Injection & Path Traversal Defenses
- **Files:** `src/utils/security.ts`, `src/api/*.ts`
- **Controls Verified:**
  - `assertPublicHttpsUrl()` enforces `https:` protocol, rejects embedded credentials (`user:pass@host`), blocks loopback/metadata/internal hostnames (`localhost`, `metadata.google.internal`, `*.local`, `*.internal`), and blocks RFC1918/link-local/loopback IP ranges (`127.0.0.0/8`, `10.0.0.0/8`, `192.168.0.0/16`, `172.16.0.0/12`, `169.254.0.0/16`, `0.0.0.0/8`, `::1`, `fc00::/7`, `fe80::/10`).
  - `assertSafeGraphId()` restricts all Graph API IDs (`userId`, `mediaId`, `commentId`, `conversationId`, `recipientId`, `creationId`, `locationId`) to `/^[a-zA-Z0-9_.-]{1,128}$/` and rejects `.` and `..`, preventing path traversal (`../`) and query injection (`?access_token=...`).
  - `assertPathWithinBase()` is provided to prevent directory traversal for file path checks.

### 2.6 Webhook HMAC-SHA256 Verification
- **Files:** `src/webhooks/instagram-webhook.ts`
- **Controls Verified:**
  - `GET /webhooks/instagram` verifies `hub.mode === 'subscribe'` and compares `hub.verify_token` using `timingSafeCompare()`. Returns `503` if unconfigured and `403` on mismatch.
  - `POST /webhooks/instagram` captures the exact raw request `Buffer` via a scoped Fastify content-type parser, verifies `X-Hub-Signature-256` (`sha256=<hmac-sha256>`) using `crypto.timingSafeEqual` against `INSTAGRAM_APP_SECRET`, and rejects missing or invalid signatures with `401`.
  - `WebhookRegistry` records only sanitized event type names (e.g., `comments`, `messaging`) and counts; no PII, sender IDs, or message/comment bodies are stored.

### 2.7 Streamable HTTP Transport Security
- **Files:** `src/mcp/transports/http.ts`
- **Controls Verified:**
  - Default bind address is `127.0.0.1`. `startHttpServer()` throws `ConfigurationError` and refuses to start if `HTTP_HOST` is non-loopback and `MCP_HTTP_AUTH_TOKEN` is empty.
  - Global `onRequest` hook validates `Host` against `MCP_ALLOWED_HOSTS` (returning `403` on mismatch to mitigate DNS rebinding) and validates `Origin` against `MCP_ALLOWED_ORIGINS` (disallowing wildcard `*`, returning `403` for untrusted origins).
  - All `/mcp` routes (`POST`, `GET`, `DELETE`) and `POST /auth/instagram/disconnect` enforce constant-time Bearer token comparison when `MCP_HTTP_AUTH_TOKEN` is configured.
  - Request payloads are capped at `1 MiB` (`bodyLimit: 1024 * 1024`).

---

## 3. Automated QA & Security Verification Summary

All tests run completely offline with mocked `fetch` — zero live Meta network calls or credentials required:

| Test Suite | Tests | Scope Verified |
| --- | :---: | --- |
| `tests/oauth.test.ts` | 10 | Scope allowlist, mixed Facebook scope rejection, CSRF state uniqueness/single-use/replay/expiry, `#_` stripping, short→long exchange, Fastify `/auth/instagram/*` routes |
| `tests/token-storage.test.ts` | 7 | AES-256-GCM ciphertext opacity, `0600` permissions, auto-generated `.key` fallback, tamper/wrong-key detection, `TokenManager` expiry & 24h refresh rules |
| `tests/api-client.test.ts` | 14 | Bearer header (never token in URL), code 190 `TokenExpiredError`, 429/code 4 `RateLimitError`, 5xx retries, timeouts, `paging.next` token sanitization, all domain modules, SSRF & Graph ID protections |
| `tests/webhooks.test.ts` | 4 | HMAC-SHA256 signature verification, `GET` challenge verification, `POST` signed vs unsigned rejection, zero-PII event recording |
| `tests/mcp-and-transports.test.ts` | 5 | 22 MCP tools registered, dry-run enforcement on write tools, non-loopback refusal without auth token, `/health`, DNS-rebinding `403`, CORS `403`, Bearer `401`, live loopback MCP `initialize` over `/mcp` |
| `tests/cross-platform.test.ts` | 4 | Zero Python files, executable shell scripts passing `bash -n`, `scripts/health-check.mjs` passing `node --check`, `.gitignore` secret coverage |

- `npm test`: **6/6 files, 44/44 tests passed**
- `npm run typecheck`: **0 errors**
- `npm run lint`: **0 errors, 0 warnings**
- `npm run build`: **0 errors**

---

## 4. Operational Hardening Notes (Recommendations for Production / Remote Deployments)

While the current implementation is solid and well-hardened for local and controlled deployments, operators exposing HTTP/OAuth/Webhook endpoints beyond localhost should consider the following hardening items:

1. **TLS Termination & Public Callback URL:** Meta requires HTTPS for production OAuth redirect URIs and Webhook endpoints. Terminate TLS in a reverse proxy (Caddy, Nginx, Cloudflare Tunnel, or Tailscale Funnel) and keep `instagram-mcp` bound to `127.0.0.1` whenever possible.
2. **Protect `/auth/instagram/start` and `/auth/instagram/status` on Shared Networks:** Currently `POST /auth/instagram/disconnect` and `/mcp` enforce `MCP_HTTP_AUTH_TOKEN`, while `GET /auth/instagram/start` and `GET /auth/instagram/status` do not require Bearer auth (convenient for local browser OAuth initiation). If exposing the server on a LAN or public host, restrict `/auth/instagram/start` and `/auth/instagram/status` at the reverse proxy or add Bearer/session auth.
3. **Key Management (`TOKEN_ENCRYPTION_KEY`):** For production servers, explicitly inject a 64-hex-char `TOKEN_ENCRYPTION_KEY` via a secret manager or environment variable rather than relying on the auto-generated sibling `.key` file on the same filesystem as the encrypted token file.
4. **IPv4-Mapped IPv6 & DNS-Rebinding SSRF Edge Cases:** `assertPublicHttpsUrl()` blocks common IPv4/IPv6 private literals, but Node's `URL` parser normalizes IPv4-mapped IPv6 addresses (e.g., `https://[::ffff:127.0.0.1]/`) and cannot detect public hostnames that resolve via DNS to private IPs. Note that the server itself does **not** fetch user-supplied media URLs (it only passes them to Meta's Graph API, which fetches them from Meta's infrastructure), significantly reducing local SSRF blast radius. Still, adding an IPv4-mapped IPv6 check (`^\[?::ffff:`) is a lightweight future improvement.
5. **HTTP Rate Limiting & Session Limits:** For internet-facing Streamable HTTP deployments, place rate limiting (e.g., `@fastify/rate-limit` or reverse-proxy limits) in front of `/mcp`, `/auth/instagram/*`, and `/webhooks/instagram`, and consider adding an idle-timeout / max-session cap on the in-memory `sessions` map in `src/mcp/transports/http.ts`.
6. **OAuth Token Query Parameters (Meta Protocol Constraint):** Meta's `graph.instagram.com/access_token` and `refresh_access_token` endpoints currently require `access_token` and `client_secret` as query parameters on `GET` requests. Ensure upstream reverse proxies or network appliances do not log outbound query strings, and note that `src/auth/oauth.ts` deliberately never logs the constructed URLs.

# Instagram OAuth 2.0 & Token Security Architecture

This document describes the OAuth 2.0 authentication flow, token lifecycle management, and security controls implemented in `instagram-mcp`.

---

## 1. Coherent API Model: Instagram API with Instagram Login

`instagram-mcp` strictly implements **Instagram API with Instagram Login** (not the legacy Facebook Login for Instagram Graph API).

### Endpoints Used

| Step | Method & Endpoint | Purpose |
| --- | --- | --- |
| Authorization | `GET https://www.instagram.com/oauth/authorize` | User consent screen (`enable_fb_login=0`, `force_authentication=1`) |
| Short-Lived Exchange | `POST https://api.instagram.com/oauth/access_token` | Exchanges `code` (`application/x-www-form-urlencoded`) for a ~1-hour User token |
| Long-Lived Upgrade | `GET https://graph.instagram.com/access_token?grant_type=ig_exchange_token` | Upgrades short-lived token to a ~60-day long-lived token |
| Long-Lived Refresh | `GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token` | Refreshes an unexpired long-lived token for another ~60 days |

### Allowed Scopes (`instagram_business_*` Only)

Only the Instagram Login scope family is permitted:

- `instagram_business_basic`
- `instagram_business_content_publish`
- `instagram_business_manage_comments`
- `instagram_business_manage_messages`
- `instagram_business_manage_insights`

**Never mix Facebook Login scopes** (such as `instagram_basic`, `pages_show_list`, or `instagram_content_publish`) with Instagram Login. Both `loadConfig()` and `InstagramOAuthService.createAuthorizationUrl()` reject any scope outside `INSTAGRAM_LOGIN_SCOPES`.

---

## 2. Meta App Dashboard Setup

1. Create or open your app in the [Meta App Dashboard](https://developers.facebook.com/apps/).
2. Add the **Instagram** product and choose **API setup with Instagram login** (Business / Creator professional accounts).
3. Copy your **Instagram App ID** (`INSTAGRAM_APP_ID`) and **Instagram App Secret** (`INSTAGRAM_APP_SECRET`).
   - Note: Use the *Instagram* App ID/Secret from the Instagram product panel, not the top-level Facebook App ID/Secret if they differ.
4. Under **Instagram -> API setup with Instagram login -> Business login settings**, add your exact **OAuth Redirect URI**, e.g.:
   ```text
   https://<your-public-domain>/auth/instagram/callback
   ```
   This must match `INSTAGRAM_REDIRECT_URI` character-for-character.
5. Ensure the Instagram account you authorize is a **Professional account** (Business or Creator). Add it under **App Roles -> Instagram Testers** while your app is in Development Mode.

---

## 3. Why Public HTTPS Is Typically Required for OAuth Callbacks

Meta's Instagram Login OAuth redirect validation generally requires a **publicly reachable HTTPS redirect URI** (plain `http://127.0.0.1` callbacks are often rejected by Meta's OAuth redirect validator).

For local development on Zorin OS or Termux, expose only the local OAuth callback port using an HTTPS tunnel:

### Cloudflare Tunnel (recommended, no interstitial warning)

```bash
cloudflared tunnel --url http://127.0.0.1:8000
```

Set `INSTAGRAM_REDIRECT_URI=https://<random>.trycloudflare.com/auth/instagram/callback` in `.env` and register the same URL in the Meta App Dashboard.

### ngrok

```bash
ngrok http 8000
```

Set `INSTAGRAM_REDIRECT_URI=https://<subdomain>.ngrok-free.app/auth/instagram/callback`.

> **Tip:** Once the initial OAuth handshake completes and the encrypted 60-day token is saved, you can close the tunnel and run `instagram-mcp` over local STDIO (`MCP_TRANSPORT=stdio`) with zero public exposure.

---

## 4. Token Lifecycle (1h -> 60d -> Refresh)

1. **Authorization Code**: Returned to `/auth/instagram/callback`. Instagram often appends a trailing `#_` fragment to the code; `InstagramOAuthService` strips `#_` automatically before exchange.
2. **Short-Lived Token (~1 hour)**: Immediately exchanged in memory for a long-lived token and never persisted to disk.
3. **Long-Lived Token (~60 days)**: Persisted encrypted at rest with `issuedAt` and `expiresAt` ISO-8601 timestamps.
4. **Automatic & Manual Refresh Rules**:
   - Meta requires a long-lived token to be **at least 24 hours old** before it can be refreshed, and **not yet expired**.
   - `TokenManager.getValidAccessToken()` automatically refreshes the token when it is **>= 24 hours old** AND **within 7 days of expiration**. Concurrent callers share a single in-flight refresh promise.
   - `TokenManager.refreshNow()` allows explicit refresh when eligible (>= 24h old and unexpired) and throws a clear `AuthenticationError` if called earlier than 24 hours after issuance/last refresh.
   - If a token expires, `TokenExpiredError` is thrown and the user must re-authenticate via OAuth.

---

## 5. Encrypted Token Storage (AES-256-GCM)

`TokenStorage` (`src/auth/token-storage.ts`) guarantees that tokens are **always encrypted at rest**:

- **Cipher**: `aes-256-gcm` with a fresh random 96-bit IV (`12` bytes) per write and 128-bit authentication tag.
- **Key Management**:
  - **Recommended (Production / Shared Hosts)**: Set `TOKEN_ENCRYPTION_KEY` in `.env` to a 64-character hex string (`openssl rand -hex 32`).
  - **Zero-Config Local Mode (Termux / Desktop)**: If `TOKEN_ENCRYPTION_KEY` is omitted, `TokenStorage` automatically generates a cryptographically random 32-byte key and writes it to a sibling `<token-file>.key` file with `0o600` permissions (using `wx` exclusive creation to avoid race conditions).
- **Filesystem Hardening**:
  - Parent directory created with `0o700` permissions (owner-only access).
  - Atomic writes via temporary file (`<filePath>.<random>.tmp`) with `0o600` permissions followed by `rename()`.
  - Default storage location: `$XDG_CONFIG_HOME/instagram-mcp/tokens.enc.json` (or `~/.config/instagram-mcp/tokens.enc.json`).

---

## 6. CSRF State Protection

`InstagramOAuthService` enforces strict CSRF protection on every OAuth flow:

- **Entropy**: 256-bit cryptographically random state via `crypto.randomBytes(32).toString('base64url')`.
- **TTL**: States expire after 10 minutes (`600_000 ms`) and expired entries are automatically pruned.
- **Bounded Memory**: Pending state map is capped (max 1,000 entries) to prevent memory exhaustion.
- **Single-Use**: Every state is deleted immediately upon validation; replay attempts throw `OAuthStateError`.
- **Constant-Time Verification**: State lookup uses `timingSafeCompare()` (`crypto.timingSafeEqual`).
- **Non-Bypassable**: State validation cannot be disabled via configuration or query parameters.

---

## 7. HTTP Endpoint & Logging Security

- **Zero Secret Leakage**:
  - `/auth/instagram/status` returns only safe metadata and a redacted `tokenPreview` (e.g., `IGAA...9f2a`). Raw tokens are never returned.
  - `/auth/instagram/callback` renders HTML with strict output escaping (`escapeHtml`), `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`.
  - Pino logger (`src/utils/logger.ts`) redacts all secret/token fields and writes exclusively to `stderr`.
- **Disconnect Protection**:
  - `POST /auth/instagram/disconnect` enforces `Authorization: Bearer <MCP_HTTP_AUTH_TOKEN>` using constant-time comparison whenever `MCP_HTTP_AUTH_TOKEN` is configured.

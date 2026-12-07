import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { INSTAGRAM_LOGIN_SCOPES } from '../../config/env.js';
import { evaluateWriteApproval, writeApprovalFields } from '../../utils/approval.js';
import { redactTokenPreview } from '../../utils/security.js';
import { errorToolResult, jsonToolResult, type McpToolDependencies } from './index.js';

export function registerAuthTools(server: McpServer, deps: McpToolDependencies): string[] {
  const registered: string[] = [];

  server.tool(
    'instagram_auth_status',
    'Check the current Instagram OAuth authentication status, token expiry, granted scopes, and refresh eligibility. Never returns raw access tokens. Read-only.',
    {},
    async () => {
      try {
        const status = await deps.tokenManager.getStatus();
        return jsonToolResult(status);
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_auth_status');

  server.tool(
    'instagram_get_auth_url',
    'Generate a fresh Instagram Login OAuth 2.0 authorization URL with a single-use CSRF state token. Open the returned URL in a browser to connect your Instagram Professional account. Read-only.',
    {
      scopes: z
        .array(z.enum(INSTAGRAM_LOGIN_SCOPES))
        .min(1)
        .optional()
        .describe('Optional subset of Instagram Login scopes (instagram_business_*).'),
    },
    async (args) => {
      try {
        const auth = deps.oauthService.createAuthorizationUrl(
          args.scopes ? { scopes: args.scopes } : undefined,
        );
        return jsonToolResult({
          authorization_url: auth.url,
          redirect_uri: auth.redirectUri,
          scopes: auth.scopes,
          state_expires_at: auth.expiresAt,
          instructions: [
            '1. Ensure the local OAuth callback listener is running (e.g. `npm run start:oauth` or `npm run start:http`).',
            '2. Open authorization_url in your browser and approve access for your Instagram Professional account.',
            '3. After Meta redirects back to the callback URL, your long-lived token is encrypted and saved automatically.',
            '4. Call instagram_auth_status to verify authentication.',
          ],
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_get_auth_url');

  server.tool(
    'instagram_refresh_token',
    'Manually refresh the stored 60-day long-lived Instagram access token (Meta requires the token to be at least 24 hours old and not expired). WRITE operation: defaults to dry-run preview unless execute=true and approval_confirmed=true.',
    {
      ...writeApprovalFields,
    },
    async (args) => {
      try {
        const currentStatus = await deps.tokenManager.getStatus();
        const decision = evaluateWriteApproval(
          'instagram_refresh_token',
          args,
          {
            authenticated: currentStatus.authenticated,
            user_id: currentStatus.userId ?? null,
            expires_at: currentStatus.expiresAt ?? null,
            can_refresh_now: currentStatus.canRefreshNow,
            needs_refresh: currentStatus.needsRefresh,
          },
          deps.config.safety.dryRunDefault,
        );

        if (!decision.approved) {
          return jsonToolResult(decision.dryRunResponse);
        }

        const refreshed = await deps.tokenManager.refreshNow();
        return jsonToolResult({
          status: 'refreshed',
          userId: refreshed.userId,
          issuedAt: refreshed.issuedAt,
          expiresAt: refreshed.expiresAt,
          lastRefreshedAt: refreshed.lastRefreshedAt,
          isLongLived: refreshed.isLongLived,
          tokenPreview: redactTokenPreview(refreshed.accessToken),
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_refresh_token');

  server.tool(
    'instagram_disconnect',
    'Clear and delete the locally stored encrypted Instagram OAuth token. WRITE operation: defaults to dry-run preview unless execute=true and approval_confirmed=true.',
    {
      ...writeApprovalFields,
    },
    async (args) => {
      try {
        const currentStatus = await deps.tokenManager.getStatus();
        const decision = evaluateWriteApproval(
          'instagram_disconnect',
          args,
          {
            authenticated: currentStatus.authenticated,
            user_id: currentStatus.userId ?? null,
            token_preview: currentStatus.tokenPreview ?? null,
            action_effect: 'Deletes the encrypted Instagram token file from local storage.',
          },
          deps.config.safety.dryRunDefault,
        );

        if (!decision.approved) {
          return jsonToolResult(decision.dryRunResponse);
        }

        await deps.tokenManager.disconnect();
        return jsonToolResult({
          status: 'disconnected',
          message: 'Stored Instagram access token has been cleared.',
        });
      } catch (error) {
        return errorToolResult(error);
      }
    },
  );
  registered.push('instagram_disconnect');

  return registered;
}

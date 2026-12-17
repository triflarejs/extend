import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { apiRequest, isValidToken, resolveApiUrl, MarketplaceError } from '../api.ts';
import { clearCredentials, readCredentials } from '../credentials.ts';
import { remoteFlags } from './flags.ts';
import type { ExtendProduct } from '../types.ts';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function logoutCommand(product: ExtendProduct): Command {
  const remote = remoteFlags();
  return defineCommand({
    name: 'logout',
    description: 'Sign out on this machine',
    flags: {
      api: remote.api,
      token: remote.token,
    },
    run: async (ctx) => {
      let credentials;
      try {
        credentials = readCredentials(product);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_LOGOUT_READ', message: errorMessage(error) });
        return 1;
      }
      if (!credentials) {
        ctx.log.info("You're not signed in, so there's nothing to sign out of.");
        return 0;
      }

      let apiUrl: string;
      try {
        apiUrl = credentials.apiUrl
          ? resolveApiUrl(product, credentials.apiUrl)
          : resolveApiUrl(product, ctx.flags.api);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_LOGOUT_URL', message: errorMessage(error) });
        return 1;
      }

      if (typeof credentials.token === 'string' && isValidToken(credentials.token)) {
        const path = credentials.kind === 'token' ? '/tokens/current' : '/sessions/current';
        try {
          await apiRequest(apiUrl, path, { method: 'DELETE', token: credentials.token });
        } catch (error) {
          if (!(error instanceof MarketplaceError && error.status === 401)) {
            ctx.diagnostic({
              severity: 'warning',
              code: 'W_LOGOUT_API',
              message: `We couldn't end the sign-in on the server: ${errorMessage(error)}`,
            });
          }
        }
      }

      clearCredentials(product);
      ctx.log.ok('Signed out. The saved sign-in is gone from this machine.');
      return 0;
    },
  });
}

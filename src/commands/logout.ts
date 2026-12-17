import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { apiRequest, isValidToken, resolveApiUrl, MarketplaceError } from '../api.ts';
import { clearCredentialsIfUnchanged, readCredentials } from '../credentials.ts';
import type { ExtendProduct } from '../types.ts';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function logoutCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'logout',
    description: 'Sign out on this machine',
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
        apiUrl = resolveApiUrl(product, credentials.apiUrl ?? null);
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
              severity: 'error',
              code: 'E_LOGOUT_API',
              message: `We couldn't end the sign-in on the server: ${errorMessage(error)}. Your saved sign-in is still on this machine; run 'extend logout' again to retry.`,
            });
            return 1;
          }
        }
      }

      let outcome: 'removed' | 'changed';
      try {
        outcome = clearCredentialsIfUnchanged(product, credentials);
      } catch (error) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_LOGOUT_READ',
          message: `We couldn't re-read your saved sign-in, so it was left on this machine: ${errorMessage(error)}`,
        });
        return 1;
      }
      if (outcome === 'changed') {
        ctx.log.info('A newer sign-in was saved while signing out, so the new sign-in was kept.');
        return 0;
      }

      ctx.log.ok('Signed out. The saved sign-in is gone from this machine.');
      return 0;
    },
  });
}

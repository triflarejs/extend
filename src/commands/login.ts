import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { apiRequest, isValidToken, resolveApiUrl, savedCredentials, MarketplaceError } from '../api.ts';
import { isValidNamespace } from '../remote.ts';
import { recordPendingRevocation, updatePendingRevocations, writeCredentials } from '../credentials.ts';
import { remoteFlags } from './flags.ts';
import type { ExtendProduct } from '../types.ts';

const CLIENT_NAME_MAX = 80;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface DeviceCode {
  verificationUriComplete?: string;
  verificationUri?: string;
  userCode: string;
  expiresIn: number;
  interval?: number;
  deviceCode: string;
}

interface TokenResponse {
  token: string;
  user: { namespace: string };
  session?: { expiresAt?: string | null };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function forgetPendingRevocation(product: ExtendProduct, apiUrl: string, token: string): void {
  try {
    updatePendingRevocations(product, (current) =>
      current.filter((entry) => entry.apiUrl !== apiUrl || entry.token !== token),
    );
  } catch {
    // A leftover record is harmless; logout retries it and clears it.
  }
}

export function loginCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'login',
    description: 'Sign in by approving a code in your browser',
    flags: remoteFlags(),
    run: async (ctx) => {
      if (ctx.mode === 'quiet') {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_LOGIN_QUIET',
          message: "Sign-in needs to show the approval link and code, so it can't run with --quiet.",
        });
        return 1;
      }
      let apiUrl: string;
      const previousCredentials = savedCredentials(product);
      try {
        apiUrl = resolveApiUrl(product, ctx.flags.api, previousCredentials, ctx.flags.token);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_LOGIN_URL', message: errorMessage(error) });
        return 1;
      }

      const clientName = product.name.slice(0, CLIENT_NAME_MAX);

      const spinner = ctx.spinner({ text: `Asking ${apiUrl} for a sign-in code...` });
      spinner.start();
      let pending: DeviceCode;
      try {
        const response = await apiRequest<DeviceCode>(apiUrl, '/auth/device/code', {
          method: 'POST',
          body: { clientName },
          timeoutMs: 15000,
        });
        pending = response.data;
      } catch (error) {
        spinner.fail('Could not get a sign-in code.');
        if (error instanceof MarketplaceError && error.status === 404) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_LOGIN_UNSUPPORTED',
            message: `${apiUrl} doesn't offer device sign-in, so this can't sign you in.`,
          });
          return 1;
        }
        ctx.diagnostic({ severity: 'error', code: 'E_LOGIN_CODE', message: errorMessage(error) });
        return 1;
      }
      spinner.succeed('Got a sign-in code.');

      const verificationUrl = pending.verificationUriComplete ?? pending.verificationUri ?? apiUrl;
      const minutes = Math.max(1, Math.round(pending.expiresIn / 60));
      ctx.log.info('Approve sign-in:', { meta: { verificationUrl, userCode: pending.userCode } });
      ctx.log.info(`Open: ${verificationUrl}`);
      ctx.log.info(`Code: ${pending.userCode}`);
      ctx.log.info(`Expires in ${minutes} minute${minutes === 1 ? '' : 's'}.`);

      const deadline = Date.now() + pending.expiresIn * 1000;
      let wait = Math.max(1, Number(pending.interval) || 5) * 1000;
      while (Date.now() < deadline) {
        await sleep(wait);
        try {
          const response = await apiRequest<TokenResponse>(apiUrl, '/auth/device/token', {
            method: 'POST',
            body: { deviceCode: pending.deviceCode },
            timeoutMs: 15000,
          });
          const { token, user, session } = response.data;
          const namespace = user?.namespace;
          const expiresAt = session?.expiresAt ?? null;
          const validExpiresAt =
            expiresAt === null ||
            (typeof expiresAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(expiresAt));
          if (
            typeof token !== 'string' ||
            !isValidToken(token) ||
            typeof namespace !== 'string' ||
            !isValidNamespace(namespace) ||
            !validExpiresAt
          ) {
            ctx.diagnostic({
              severity: 'error',
              code: 'E_LOGIN_TOKEN',
              message: 'The marketplace sent an invalid sign-in response. Nothing was saved.',
            });
            return 1;
          }
          const displaced =
            previousCredentials &&
            previousCredentials.token !== token &&
            typeof previousCredentials.token === 'string' &&
            isValidToken(previousCredentials.token)
              ? {
                  apiUrl: previousCredentials.apiUrl ?? apiUrl,
                  token: previousCredentials.token,
                  kind: previousCredentials.kind === 'token' ? ('token' as const) : ('session' as const),
                }
              : null;
          let path: string;
          try {
            if (displaced) recordPendingRevocation(product, displaced);
            recordPendingRevocation(product, { apiUrl, token, kind: 'session' });
            path = writeCredentials(product, {
              apiUrl,
              token,
              kind: 'session',
              namespace,
              issuedAt: new Date().toISOString(),
              expiresAt,
            });
          } catch (saveError) {
            let cleanup: string;
            try {
              await apiRequest(apiUrl, '/sessions/current', { method: 'DELETE', token });
              forgetPendingRevocation(product, apiUrl, token);
              cleanup = 'The new sign-in was ended on the server.';
            } catch (revokeError) {
              if (revokeError instanceof MarketplaceError && revokeError.status === 401) {
                forgetPendingRevocation(product, apiUrl, token);
                cleanup = 'The new sign-in was already ended on the server.';
              } else {
                try {
                  recordPendingRevocation(product, { apiUrl, token, kind: 'session' });
                  cleanup =
                    "We couldn't end the new sign-in on the server, so this machine saved it for a later 'extend logout' retry.";
                } catch (pendingError) {
                  cleanup = `We couldn't end the new sign-in on the server, and we couldn't save a retry record: ${errorMessage(pendingError)}`;
                }
              }
            }
            ctx.diagnostic({
              severity: 'error',
              code: 'E_LOGIN_SAVE',
              message: `We signed in as @${namespace}, but we couldn't save your sign-in: ${errorMessage(saveError)} ${cleanup}`,
            });
            return 1;
          }
          forgetPendingRevocation(product, apiUrl, token);
          ctx.log.ok(`Signed in as @${namespace} (${product.name}).`);
          ctx.log.info(`Your sign-in is saved at ${path}.`);
          return 0;
        } catch (error) {
          const reason = error instanceof MarketplaceError ? error.problem?.error : undefined;
          if (reason === 'authorization_pending') continue;
          if (reason === 'slow_down') {
            wait += 5000;
            continue;
          }
          if (reason === 'access_denied') {
            ctx.diagnostic({
              severity: 'error',
              code: 'E_LOGIN_DENIED',
              message: 'That sign-in was declined. Nothing was saved.',
            });
            return 1;
          }
          if (reason === 'expired_token') {
            ctx.diagnostic({
              severity: 'error',
              code: 'E_LOGIN_EXPIRED',
              message: 'That code is no longer valid. Run the sign-in again for a fresh one.',
            });
            return 1;
          }
          ctx.diagnostic({ severity: 'error', code: 'E_LOGIN_TOKEN', message: errorMessage(error) });
          return 1;
        }
      }

      ctx.diagnostic({
        severity: 'error',
        code: 'E_LOGIN_EXPIRED',
        message: 'The code expired before it was approved. Run the sign-in again for a fresh one.',
      });
      return 1;
    },
  });
}

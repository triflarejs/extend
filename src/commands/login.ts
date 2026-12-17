import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { apiRequest, resolveApiUrl, savedCredentials, MarketplaceError } from '../api.ts';
import { writeCredentials } from '../credentials.ts';
import { logLayoutWidth } from '../layout.ts';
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

export function loginCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'login',
    description: 'Sign in by approving a code in your browser',
    flags: remoteFlags(),
    run: async (ctx) => {
      let apiUrl: string;
      try {
        apiUrl = resolveApiUrl(product, ctx.flags.api, savedCredentials(product));
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_LOGIN_URL', message: errorMessage(error) });
        return 1;
      }

      const clientName = (product.marketplace.clientName ?? product.name ?? 'extend').slice(0, CLIENT_NAME_MAX);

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
      ctx.log.info(
        ctx.box({
          title: 'Approve sign-in',
          content: [
            `Open: ${verificationUrl}`,
            `Code: ${pending.userCode}`,
            `Expires in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
          ],
          maxWidth: logLayoutWidth(),
        }),
      );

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
          const path = writeCredentials(product, {
            apiUrl,
            token,
            kind: 'session',
            namespace: user.namespace,
            issuedAt: new Date().toISOString(),
            expiresAt: session?.expiresAt ?? null,
          });
          ctx.log.ok(`Signed in as @${user.namespace} (${product.name}).`);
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

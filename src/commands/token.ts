import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { apiRequest } from '../api.ts';
import { remoteContext } from '../remote.ts';
import { remoteFlags } from './flags.ts';
import type { ExtendProduct } from '../types.ts';

const DEFAULT_NAME = 'extend CLI';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface CreatedToken {
  name: string;
  scopes: string[];
  token: string;
}

export function tokenCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'token',
    description: 'Make a token for publishing from CI',
    args: {
      action: { type: 'string', description: 'Action to run', required: true },
    },
    flags: {
      ...remoteFlags(),
      scopes: { type: 'string', description: 'Scopes for the new token, such as publish,yank' },
      expires: { type: 'number', description: 'Days until the new token expires', min: 1 },
      name: { type: 'string', description: 'Label for the new token' },
    },
    run: async (ctx) => {
      if (ctx.mode === 'quiet') {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_TOKEN_QUIET',
          message: 'Creating a token shows its one-time secret, so it cannot run with --quiet.',
        });
        return 1;
      }
      if (ctx.args.action !== 'create') {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_TOKEN_ACTION',
          message: "Try 'extend token create --scopes publish,yank'.",
        });
        return 1;
      }

      const scopes = (ctx.flags.scopes ?? '')
        .split(',')
        .map((scope) => scope.trim())
        .filter(Boolean);
      if (scopes.length === 0) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_TOKEN_SCOPES',
          message: 'Name at least one scope, for example --scopes publish,yank.',
        });
        return 1;
      }

      const expiresInDays = ctx.flags.expires;
      if (expiresInDays !== undefined && !Number.isInteger(expiresInDays)) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_TOKEN_EXPIRES',
          message: '--expires takes a whole number of days.',
        });
        return 1;
      }

      let context;
      try {
        context = await remoteContext(product, ctx.flags);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_TOKEN_AUTH', message: errorMessage(error) });
        return 1;
      }
      const { apiUrl, token } = context;

      let created: CreatedToken;
      try {
        const response = await apiRequest<CreatedToken>(apiUrl, '/tokens', {
          method: 'POST',
          token,
          body: {
            name: ctx.flags.name ?? DEFAULT_NAME,
            scopes,
            ...(expiresInDays !== undefined && { expiresInDays }),
          },
          timeoutMs: 15000,
        });
        created = response.data;
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_TOKEN_API', message: errorMessage(error) });
        return 1;
      }

      ctx.log.ok(`Created the token "${created.name}" (${created.scopes.join(', ')}).`);
      ctx.log.info('Token secret:');
      ctx.log.info(created.token, { meta: { token: created.token, name: created.name, scopes: created.scopes } });
      ctx.log.warn('That secret is shown once. Store it somewhere safe, such as TRIFLARE_TOKEN in CI.');
      return 0;
    },
  });
}

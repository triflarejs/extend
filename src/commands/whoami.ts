import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { apiRequest, resolveApiUrl, savedCredentials, tokenFor, MarketplaceError } from '../api.ts';
import { signInMessage, type Whoami } from '../remote.ts';
import { logLayoutWidth } from '../layout.ts';
import { remoteFlags } from './flags.ts';
import type { ExtendProduct } from '../types.ts';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface AccountRow {
  field: string;
  value: string;
  [key: string]: string;
}

export function whoamiCommand(product: ExtendProduct): Command {
  const remote = remoteFlags();
  return defineCommand({
    name: 'whoami',
    description: "See which account you're signed in as",
    flags: {
      api: remote.api,
      token: remote.token,
    },
    run: async (ctx) => {
      const credentials = savedCredentials(product);
      let apiUrl: string;
      try {
        apiUrl = resolveApiUrl(product, ctx.flags.api, credentials, ctx.flags.token);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_WHOAMI_URL', message: errorMessage(error) });
        return 1;
      }

      const { token, expired } = tokenFor(product, ctx.flags, apiUrl, credentials);
      if (!token) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_WHOAMI_AUTH',
          message: signInMessage({ ...(expired !== undefined && { expired }), credentials }, apiUrl),
        });
        return 1;
      }

      let user: Whoami;
      try {
        ({ data: user } = await apiRequest<Whoami>(apiUrl, '/me', { token }));
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_WHOAMI_API', message: errorMessage(error) });
        return 1;
      }

      const rows: AccountRow[] = [
        { field: 'Namespace', value: `@${user.namespace}` },
        { field: 'Name', value: user.displayName ?? '' },
        { field: 'Marketplace', value: apiUrl },
      ];
      if (user.role === 'admin') rows.push({ field: 'Role', value: 'admin' });

      ctx.log.ok(`Signed in as @${user.namespace}.`, {
        meta: { namespace: user.namespace, displayName: user.displayName ?? '', apiUrl, role: user.role ?? 'user' },
      });
      ctx.log.info(
        ctx.table({
          width: logLayoutWidth(),
          columns: [
            { key: 'field', header: 'Field' },
            { key: 'value', header: 'Value' },
          ],
          rows,
        }),
        { meta: { namespace: user.namespace, displayName: user.displayName ?? '', apiUrl, role: user.role ?? 'user' } },
      );

      let termsVersion: string | null = null;
      try {
        const terms = await apiRequest<{ version?: string }>(apiUrl, '/terms', { token });
        termsVersion = terms.data?.version ?? null;
      } catch (error) {
        if (!(error instanceof MarketplaceError && error.status === 404)) {
          ctx.diagnostic({
            severity: 'warning',
            code: 'W_WHOAMI_TERMS',
            message: `We couldn't read the Terms: ${errorMessage(error)}`,
          });
        }
      }
      if (termsVersion !== null && user.termsAcceptedVersion !== termsVersion) {
        ctx.diagnostic({
          severity: 'warning',
          code: 'W_WHOAMI_TERMS',
          message: `Accept the Terms (version ${termsVersion}) before you publish.`,
        });
      }
      return 0;
    },
  });
}

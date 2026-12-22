import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { apiRequest } from '../api.ts';
import { readProjectConfig, resolveConfigPath } from '../project.ts';
import { extensionIdFrom, remoteContext } from '../remote.ts';
import { configFlag, remoteFlags } from './flags.ts';
import type { ExtendProduct } from '../types.ts';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function unpublishCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'unpublish',
    description: 'Hide a published version from listings',
    args: {
      version: { type: 'string', description: 'Version to hide', required: true },
    },
    flags: {
      config: configFlag(product),
      ...remoteFlags(),
    },
    run: async (ctx) => {
      const configPath = resolveConfigPath(product, ctx.flags.config);
      const version = ctx.args.version;
      let config;
      try {
        config = readProjectConfig(configPath);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_UNPUBLISH_CONFIG', message: errorMessage(error) });
        return 1;
      }

      let id: string;
      let context;
      try {
        id = extensionIdFrom(config);
        context = await remoteContext(product, ctx.flags);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_UNPUBLISH_AUTH', message: errorMessage(error) });
        return 1;
      }
      const { apiUrl, token, namespace } = context;

      try {
        await apiRequest(
          apiUrl,
          `/@${encodeURIComponent(namespace)}/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`,
          { method: 'DELETE', token },
        );
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_UNPUBLISH_API', message: errorMessage(error) });
        return 1;
      }

      ctx.log.ok(`Yanked @${namespace}/${id}@${version}.`);
      ctx.log.info("It's hidden from listings and search, but projects already using it still load.");
      return 0;
    },
  });
}

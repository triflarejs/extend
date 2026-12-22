import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { apiRequest } from '../api.ts';
import { readProjectConfig, resolveConfigPath } from '../project.ts';
import { extensionIdFrom, remoteContext } from '../remote.ts';
import { logLayoutWidth } from '../layout.ts';
import { configFlag, remoteFlags } from './flags.ts';
import type { ExtendProduct } from '../types.ts';

function formatDate(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

interface VersionRow {
  version: string;
  status: string;
  publishedAt?: string | null;
  downloads?: number;
  rejectionReason?: string | null;
  deprecation?: string | null;
}

interface VersionTableRow {
  version: string;
  status: string;
  published: string;
  downloads: number;
  notes: string;
  [key: string]: string | number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function versionsCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'versions',
    description: 'List the versions that are published',
    flags: {
      config: configFlag(product),
      ...remoteFlags(),
      status: {
        type: 'string',
        description: 'Show versions in one state',
        choices: ['staging', 'pending', 'published', 'rejected', 'yanked', 'deprecated'],
      },
    },
    run: async (ctx) => {
      const configPath = resolveConfigPath(product, ctx.flags.config);
      let config;
      try {
        config = readProjectConfig(configPath);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_VERSIONS_CONFIG', message: errorMessage(error) });
        return 1;
      }

      let id: string;
      let context;
      try {
        id = extensionIdFrom(config);
        context = await remoteContext(product, ctx.flags);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_VERSIONS_AUTH', message: errorMessage(error) });
        return 1;
      }
      const { apiUrl, token, namespace } = context;

      const query = ctx.flags.status ? `?status=${encodeURIComponent(ctx.flags.status)}` : '';
      let versions: { data?: VersionRow[] };
      try {
        ({ data: versions } = await apiRequest<{ data?: VersionRow[] }>(
          apiUrl,
          `/@${encodeURIComponent(namespace)}/${encodeURIComponent(id)}/versions${query}`,
          { token },
        ));
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_VERSIONS_API', message: errorMessage(error) });
        return 1;
      }

      const rows = versions.data ?? [];
      if (rows.length === 0) {
        ctx.log.info(
          ctx.flags.status
            ? `@${namespace}/${id} has no versions marked ${ctx.flags.status}.`
            : `@${namespace}/${id} has no published versions yet.`,
          { meta: { namespace, id, versions: [] } },
        );
        return 0;
      }

      const tableRows: VersionTableRow[] = rows.map((row) => ({
        version: row.version,
        status: row.status,
        published: formatDate(row.publishedAt),
        downloads: row.downloads ?? 0,
        notes: [row.rejectionReason, row.deprecation].filter(Boolean).join(' — '),
      }));
      ctx.log.info(`@${namespace}/${id}`);
      ctx.log.info(
        ctx.table({
          width: logLayoutWidth(),
          columns: [
            { key: 'version', header: 'Version' },
            { key: 'status', header: 'Status' },
            { key: 'published', header: 'Published' },
            { key: 'downloads', header: 'Downloads', align: 'right' },
            { key: 'notes', header: 'Notes', wrap: true },
          ],
          rows: tableRows,
        }),
        { meta: { namespace, id, versions: rows } },
      );
      return 0;
    },
  });
}

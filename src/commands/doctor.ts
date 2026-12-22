import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { apiRequest, extensionPath, MarketplaceError } from '../api.ts';
import { compileExtension } from '../compile.ts';
import { issue, reportError, reportIssues } from '../issues.ts';
import { manifestFromProject } from '../manifest.ts';
import { readProjectConfig, resolveConfigPath } from '../project.ts';
import { collectFiles, projectRoot, publishTargets, readPackSettings } from '../project-files.ts';
import { riskyPatternWarnings } from '../risky-patterns.ts';
import { extensionIdFrom, remoteContext } from '../remote.ts';
import { validateProject } from '../validate.ts';
import { logLayoutWidth } from '../layout.ts';
import { configFlag, remoteFlags } from './flags.ts';
import type { ExtendProduct } from '../types.ts';

interface CheckRow {
  check: string;
  result: string;
  details: string;
  [key: string]: string;
}

interface RemoteVersionRow {
  version: string;
  status: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function doctorCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'doctor',
    description: "Run the registry's publish checks locally",
    flags: {
      config: configFlag(product),
      remote: { type: 'boolean', description: 'Also check the extension and version on the marketplace' },
      ...remoteFlags(),
    },
    run: async (ctx) => {
      const configPath = resolveConfigPath(product, ctx.flags.config);
      const started = Date.now();
      const rows: CheckRow[] = [];
      let config;
      let settings;
      try {
        config = readProjectConfig(configPath);
        settings = readPackSettings(config);
      } catch (error) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_DOCTOR_CONFIG',
          message: errorMessage(error),
        });
        return 1;
      }

      const manifest = manifestFromProject(config);
      if (manifest.errors.length > 0) {
        ctx.log.error('The manifest has problems:');
        for (const message of manifest.errors) {
          ctx.diagnostic({ severity: 'error', code: 'E_MANIFEST', message });
        }
        return 1;
      }
      rows.push({
        check: 'Manifest',
        result: 'ok',
        details: `${manifest.manifest?.id ?? 'unknown'}@${manifest.manifest?.version ?? 'unknown'}`,
      });

      const result = await validateProject(configPath);
      const warnings = [...result.warnings];
      reportIssues(ctx, 'warning', 'W_VALIDATE', result.warningIssues);
      if (!result.ok || !result.project) {
        ctx.log.error('We found a few things to fix:');
        reportIssues(ctx, 'error', 'E_VALIDATE', result.errorIssues);
        return 1;
      }
      rows.push({
        check: 'Validation',
        result: warnings.length > 0 ? 'warnings' : 'ok',
        details: `${warnings.length} warning${warnings.length === 1 ? '' : 's'}`,
      });

      let compiled: string;
      try {
        compiled = compileExtension(result.project, product);
      } catch (error) {
        reportError(ctx, 'E_DOCTOR_COMPILE', error);
        return 1;
      }
      rows.push({ check: 'Compile', result: 'ok', details: `${compiled.length} bytes` });

      const risky = riskyPatternWarnings(compiled);
      reportIssues(
        ctx,
        'warning',
        'W_RISKY',
        risky.map((message) => issue(message)),
      );
      rows.push({
        check: 'Scanner',
        result: risky.length > 0 ? 'warnings' : 'ok',
        details: `${risky.length} warning${risky.length === 1 ? '' : 's'}`,
      });

      const root = projectRoot(configPath);
      const { files, errors } = collectFiles(root, publishTargets(config, settings, root, configPath));
      if (errors.length > 0) {
        ctx.log.error('Some pack targets are missing:');
        for (const message of errors) {
          ctx.diagnostic({ severity: 'error', code: 'E_DOCTOR_PACK', message });
        }
        return 1;
      }
      rows.push({ check: 'Pack', result: 'ok', details: `${files.size} files` });

      let remoteError: string | null = null;
      let remoteInfo: { namespace: string; extension: string; version: string; exists: boolean } | null = null;
      if (ctx.flags.remote) {
        ctx.log.step('Checking the marketplace');
        let id = '';
        try {
          id = extensionIdFrom(config);
        } catch (error) {
          remoteError = errorMessage(error);
        }
        if (!remoteError) {
          let context;
          try {
            context = await remoteContext(product, ctx.flags);
          } catch (error) {
            remoteError = errorMessage(error);
          }
          if (context) {
            const { apiUrl, token, namespace } = context;
            const version = manifest.manifest?.version ?? 'unknown';
            let versions: RemoteVersionRow[] | null = null;
            try {
              const response = await apiRequest<{ data?: RemoteVersionRow[] }>(
                apiUrl,
                `${extensionPath(namespace, id)}/versions`,
                { token },
              );
              versions = response.data.data ?? [];
            } catch (error) {
              if (error instanceof MarketplaceError && error.status === 404) {
                versions = [];
              } else {
                remoteError = `We couldn't check the marketplace: ${errorMessage(error)}`;
              }
            }
            if (versions !== null) {
              const existing = versions.find((row) => row.version === version);
              remoteInfo = { namespace, extension: id, version, exists: versions.length > 0 };
              if (existing) {
                rows.push({
                  check: 'Marketplace',
                  result: 'conflict',
                  details: `@${namespace}/${id}@${version} already exists (${existing.status})`,
                });
                remoteError = `@${namespace}/${id}@${version} is already on the marketplace as ${existing.status}. Use "extend publish --bump patch" to publish a new version.`;
              } else {
                rows.push({
                  check: 'Marketplace',
                  result: 'ok',
                  details: `@${namespace}/${id}@${version} is available to publish`,
                });
              }
            }
          }
        }
        if (remoteError && !rows.some((row) => row.check === 'Marketplace')) {
          rows.push({ check: 'Marketplace', result: 'error', details: remoteError });
        }
      }

      ctx.log.step('Running publish checks');
      ctx.log.info(
        ctx.table({
          width: logLayoutWidth(),
          columns: [
            { key: 'check', header: 'Check' },
            { key: 'result', header: 'Result' },
            { key: 'details', header: 'Details' },
          ],
          rows,
        }),
        { meta: { checks: rows } },
      );
      if (files.has('README.md')) {
        ctx.log.info('README.md is included and will be shown on the extension page.');
      }
      if (files.has('CHANGELOG.md')) {
        ctx.log.info('CHANGELOG.md is included and will be attached as release notes.');
      }
      const checked = manifest.manifest;
      if (remoteError) {
        ctx.diagnostic({ severity: 'error', code: 'E_DOCTOR_REMOTE', message: remoteError });
        ctx.summary({
          durationMs: Date.now() - started,
          files: files.size,
          errors: 1,
          warnings: warnings.length + risky.length,
          ok: false,
          message: `Doctor checked ${checked?.id}@${checked?.version} and found a marketplace problem.`,
          meta: { checks: rows, ...(remoteInfo && { remote: remoteInfo }) },
        });
        return 1;
      }
      ctx.summary({
        durationMs: Date.now() - started,
        files: files.size,
        errors: 0,
        warnings: warnings.length + risky.length,
        message: `Doctor checked ${checked?.id}@${checked?.version}: ${compiled.length} bytes compiled, ${files.size} files packed, ${risky.length} scanner warning${risky.length === 1 ? '' : 's'}.`,
        meta: { checks: rows, ...(remoteInfo && { remote: remoteInfo }) },
      });
      return 0;
    },
  });
}

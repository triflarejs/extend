import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { readProjectConfig } from '../project.ts';
import { collectFiles, display, packTargets, readPackSettings } from '../project-files.ts';
import { createTarGzip } from '../tar.ts';
import { formatBytes } from '../format.ts';
import { logLayoutWidth } from '../layout.ts';
import { configFlag, outFlag } from './flags.ts';
import type { ArchiveEntry, ExtendProduct, ProjectConfig } from '../types.ts';

function archiveFilename(config: ProjectConfig): string {
  const raw = config.name ?? config.extension?.id ?? 'extension';
  const safe = String(raw)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return `${safe || 'extension'}.tar.gz`;
}

export function packCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'pack',
    description: "Share your project's source as a tar.gz",
    flags: {
      config: configFlag(product),
      out: outFlag,
      overwrite: { type: 'boolean', description: 'Replace an existing archive' },
      'dry-run': { type: 'boolean', description: 'List files and size without writing an archive' },
    },
    run: (ctx) => {
      const configPath = resolve(ctx.flags.config);
      const outOverride = ctx.flags.out === undefined ? null : resolve(ctx.flags.out);
      const overwrite = ctx.flags.overwrite ?? false;
      const dryRun = ctx.flags['dry-run'] ?? false;
      const root = dirname(configPath);
      let config: ProjectConfig;
      let settings;
      try {
        config = readProjectConfig(configPath);
        settings = readPackSettings(config);
      } catch (error) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PACK_CONFIG',
          message: error instanceof Error ? error.message : String(error),
        });
        return 1;
      }
      const started = Date.now();

      const targetOutput =
        outOverride ??
        resolve(root, settings.outputPath ?? join(product.defaults.outputDirectory ?? 'dist', archiveFilename(config)));
      const targets = packTargets(config, settings, root, configPath);

      const spinner = ctx.spinner({ text: `Packing ${config.extension?.name ?? config.name ?? 'your project'}...` });
      spinner.start();
      const { files, errors, outputCollision } = collectFiles(root, targets, targetOutput);
      if (errors.length > 0) {
        spinner.fail('Pack failed.');
        ctx.log.error("We couldn't pack your project. Here's what we noticed:");
        for (const message of errors) {
          ctx.diagnostic({ severity: 'error', code: 'E_PACK_FILES', message });
        }
        return 1;
      }

      if (outputCollision) {
        spinner.fail('Pack failed.');
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PACK_COLLISION',
          message: `The output file is one of the files being packed: ${display(targetOutput)}. Pick a different output path.`,
        });
        return 1;
      }
      if (!dryRun && !overwrite && existsSync(targetOutput)) {
        spinner.fail('Pack failed.');
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PACK_EXISTS',
          message: `${display(targetOutput)} already exists. Run this again with --overwrite to replace it.`,
        });
        return 1;
      }

      let entries: ArchiveEntry[];
      try {
        entries = [...files.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([name, file]) => ({
            name,
            data: readFileSync(file.path),
            mtime: file.mtime,
            ...(file.executable ? { executable: true } : {}),
          }));
      } catch (error) {
        spinner.fail('Pack failed.');
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PACK_READ',
          message: `We couldn't read your project files: ${error instanceof Error ? error.message : String(error)}`,
        });
        return 1;
      }

      if (dryRun) {
        let archiveBytes: number;
        try {
          archiveBytes = createTarGzip(entries).length;
        } catch (error) {
          spinner.fail('Pack failed.');
          ctx.diagnostic({
            severity: 'error',
            code: 'E_PACK_WRITE',
            message: `We couldn't build the archive: ${error instanceof Error ? error.message : String(error)}`,
          });
          return 1;
        }
        const fileRows = entries.map((entry) => ({
          file: entry.name,
          size: formatBytes(entry.data.length),
        }));
        const fileBytes = entries.reduce((total, entry) => total + entry.data.length, 0);
        spinner.succeed(`Checked ${files.size} files.`);
        ctx.log.info(`Files to pack (${files.size}):`, {
          meta: { files: entries.map((entry) => ({ name: entry.name, bytes: entry.data.length })) },
        });
        ctx.log.info(
          ctx.table({
            width: logLayoutWidth(),
            columns: [
              { key: 'file', header: 'File' },
              { key: 'size', header: 'Size', align: 'right' },
            ],
            rows: fileRows,
          }),
        );
        ctx.log.info(
          `Total: ${files.size} file${files.size === 1 ? '' : 's'}, ${formatBytes(fileBytes)} of files, ${formatBytes(archiveBytes)} archive.`,
        );
        ctx.log.ok('Dry run: nothing was written.');
        ctx.summary({
          durationMs: Date.now() - started,
          files: files.size,
          errors: 0,
          warnings: 0,
          message: `Dry run: would write ${targetOutput}.`,
          meta: { dryRun: true, output: targetOutput, files: files.size, fileBytes, archiveBytes },
        });
        return 0;
      }

      let archiveBytes: number;
      try {
        const data = createTarGzip(entries);
        archiveBytes = data.length;
        mkdirSync(dirname(targetOutput), { recursive: true });
        if (overwrite) writeFileSync(targetOutput, data);
        else writeFileSync(targetOutput, data, { flag: 'wx' });
      } catch (error) {
        if (!overwrite && (error as NodeJS.ErrnoException).code === 'EEXIST') {
          spinner.fail('Pack failed.');
          ctx.diagnostic({
            severity: 'error',
            code: 'E_PACK_EXISTS',
            message: `${display(targetOutput)} already exists. Run this again with --overwrite to replace it.`,
          });
          return 1;
        }
        spinner.fail('Pack failed.');
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PACK_WRITE',
          message: `We couldn't write your archive: ${error instanceof Error ? error.message : String(error)}`,
        });
        return 1;
      }

      spinner.succeed(`Packed ${files.size} files.`);
      ctx.summary({
        durationMs: Date.now() - started,
        files: files.size,
        errors: 0,
        warnings: 0,
        message: `Done! Your project is ready to share at ${targetOutput}.`,
        meta: { output: targetOutput, files: files.size, archiveBytes },
      });
      return 0;
    },
  });
}

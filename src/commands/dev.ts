import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, watch } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineCommand } from '@triflarejs/libconsole';
import { reportIssues } from '../issues.ts';
import type { Command } from '@triflarejs/libconsole';
import { readProjectConfig, resolveOutputPath } from '../project.ts';
import { buildProduct } from './build.ts';
import { configFlag, outFlag } from './flags.ts';
import { startDevServer, type DevServer } from '../dev-server.ts';
import type { ExtendProduct, ProjectConfig } from '../types.ts';

const builtCliPath = fileURLToPath(new URL('../cli.js', import.meta.url));
const sourceCliPath = fileURLToPath(new URL('../cli.ts', import.meta.url));
const cliPath = existsSync(builtCliPath) ? builtCliPath : sourceCliPath;
const SERVED_PATH = '/extension.js';
const DEBOUNCE_MS = 50;

const SOURCE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.json', '.yml', '.yaml']);

function fileDigest(path: string): string | null {
  try {
    return createHash('sha1').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

function snapshotDigests(
  root: string,
  skipDirectory: (dir: string) => boolean,
  skipFile: (path: string) => boolean,
): Map<string, string> {
  const digests = new Map<string, string>();
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirectory(path)) walk(path);
        continue;
      }
      if (!entry.isFile() || skipFile(path)) continue;
      const digest = fileDigest(path);
      if (digest) digests.set(path, digest);
    }
  };
  walk(root);
  return digests;
}

function mergeDigests(before: Map<string, string>, after: Map<string, string>): Map<string, string> {
  const merged = new Map(after);
  for (const [path, digest] of before) {
    if (after.has(path) && after.get(path) !== digest) merged.set(path, digest);
  }
  return merged;
}

function buildInChildProcess(configPath: string, output: string): Promise<{ ok: boolean; stderr: string }> {
  return new Promise((finish) => {
    const child = spawn(process.execPath, [cliPath, 'build', '--config', configPath, '--out', output], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    child.stdout?.on('data', () => {});
    child.on('error', (err) => finish({ ok: false, stderr: err.message }));
    child.on('close', (code) => finish({ ok: code === 0, stderr }));
  });
}

function watchTree(
  root: string,
  skipDirectory: (dir: string) => boolean,
  skipFile: (path: string) => boolean,
  onChange: (path: string) => void,
): () => void {
  const watchers = new Map<string, ReturnType<typeof watch>>();
  const add = (dir: string): void => {
    if (skipDirectory(dir) || watchers.has(dir)) return;
    try {
      watchers.set(
        dir,
        watch(dir, (_event, filename) => {
          if (!filename) {
            onChange(dir);
            return;
          }
          const path = join(dir, filename.toString());
          if (existsSync(path) && statSync(path).isDirectory()) {
            add(path);
            return;
          }
          if (!skipFile(path)) onChange(path);
        }),
      );
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) add(join(dir, entry.name));
      }
    } catch {
      watchers.get(dir)?.close();
      watchers.delete(dir);
    }
  };
  add(root);
  return () => {
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  };
}

export function devCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'dev',
    description: 'Preview your extension as you make changes',
    flags: {
      config: configFlag(product),
      out: outFlag,
      port: {
        type: 'number',
        alias: 'p',
        description: 'Choose a port for preview',
        default: product.defaults.devPort,
        min: 0,
        max: 65535,
      },
    },
    run: async (ctx) => {
      const configPath = resolve(ctx.flags.config);
      const root = dirname(configPath);
      let config: ProjectConfig;
      try {
        config = readProjectConfig(configPath);
      } catch (error) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_DEV_CONFIG',
          message: error instanceof Error ? error.message : String(error),
        });
        return 1;
      }

      const listenPort = ctx.flags.port;
      const out = ctx.flags.out ? resolve(ctx.flags.out) : null;
      let source: string | null = null;
      let digests: Map<string, string> | null = null;
      let title = product.name;
      let outputPath = '';
      let outputRel = '';
      let outputDirRel = '';
      const readSettings = (latest: ProjectConfig): void => {
        outputPath = resolveOutputPath(product, latest, root, out);
        outputRel = relative(root, outputPath);
        outputDirRel = relative(root, dirname(outputPath));
        title = latest.extension?.name ?? latest.name ?? product.name;
      };
      readSettings(config);

      const hidden = (rel: string): boolean =>
        rel.split(sep).some((part) => part.startsWith('.') || part === 'node_modules');
      const inside = (rel: string, base: string): boolean =>
        base !== '' && (rel === base || rel.startsWith(`${base}${sep}`));
      const skipDirectory = (dir: string): boolean => {
        const rel = relative(root, dir);
        return rel !== '' && !rel.startsWith('..') && (inside(rel, outputDirRel) || hidden(rel));
      };
      const skipFile = (path: string): boolean => {
        const rel = relative(root, path);
        if (rel === '' || rel.startsWith('..')) return true;
        if (rel === outputRel || inside(rel, outputDirRel)) return true;
        return hidden(rel) || !SOURCE_EXTENSIONS.has(extname(path).toLowerCase());
      };

      const compileInProcess = async (): Promise<boolean> => {
        const result = await buildProduct(product, configPath, out, {
          onHook: (phase, command) => ctx.log.step(`Running the ${phase} build hook: ${command}`),
        });
        digests = snapshotDigests(root, skipDirectory, skipFile);
        if (!result.ok || !result.output) {
          ctx.log.error("We found a few things to fix. Here's what we noticed:");
          reportIssues(ctx, 'error', 'E_DEV_BUILD', result.errorIssues);
          return false;
        }
        reportIssues(ctx, 'warning', 'W_DEV', result.warningIssues);
        if (result.config) readSettings(result.config);
        source = readFileSync(result.output, 'utf8');
        ctx.log.ok(`Ready to preview at ${relative(process.cwd(), result.output) || result.output}`);
        return true;
      };

      const compile = async (): Promise<boolean> => {
        try {
          readSettings(readProjectConfig(configPath));
        } catch (error) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_DEV_CONFIG',
            message: error instanceof Error ? error.message : String(error),
          });
          return false;
        }
        const before = snapshotDigests(root, skipDirectory, skipFile);
        const result = await buildInChildProcess(configPath, outputPath);
        digests = mergeDigests(before, snapshotDigests(root, skipDirectory, skipFile));
        if (!result.ok) {
          ctx.log.error(
            "We hit a problem while building. Here's what we found:",
            result.stderr.trim() ? { details: result.stderr.trimEnd().split('\n') } : undefined,
          );
          return false;
        }
        source = readFileSync(outputPath, 'utf8');
        ctx.log.ok(`Ready to preview at ${relative(process.cwd(), outputPath) || outputPath}`);
        return true;
      };

      const built = await compileInProcess();

      let server: DevServer;
      try {
        server = await startDevServer({
          host: '127.0.0.1',
          port: listenPort,
          extensionPath: SERVED_PATH,
          getSource: () => source,
          getTitle: () => title,
          buildErrorMessage: () =>
            `Something went wrong while building. See the ${product.command} output for details.\n`,
        });
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        ctx.diagnostic({
          severity: 'error',
          code: 'E_DEV_SERVER',
          message:
            err.code === 'EADDRINUSE' ? 'That port is already in use. Try a different one with --port.' : err.message,
        });
        return 1;
      }

      ctx.log.ok(`Preview ready at ${server.extensionUrl}`);
      if (!built) {
        ctx.diagnostic({
          severity: 'warning',
          code: 'W_DEV',
          message: "Nothing to preview yet — fix the error and we'll pick up the change.",
        });
      }
      ctx.log.step("Watching for changes. Press Ctrl+C when you're done.");

      let timer: ReturnType<typeof setTimeout> | null = null;
      let pending: string | null = null;
      let building = false;
      const queuedPaths = new Set<string>();

      async function rebuild(): Promise<void> {
        if (building) return;
        building = true;
        const changed = pending;
        pending = null;
        try {
          if (changed) ctx.log.step(`We noticed a change in ${changed} and updated your preview.`);
          await compile();
        } finally {
          building = false;
          if (queuedPaths.size > 0) {
            const paths = [...queuedPaths];
            queuedPaths.clear();
            const changedPath = paths.find((path) => digests?.get(path) !== fileDigest(path));
            if (changedPath !== undefined) {
              pending ??= relative(process.cwd(), changedPath);
              void rebuild();
            }
          }
        }
      }

      const stopWatching = watchTree(root, skipDirectory, skipFile, (path) => {
        if (digests?.get(path) === fileDigest(path)) return;
        pending ??= relative(process.cwd(), path);
        if (building) {
          queuedPaths.add(path);
          return;
        }
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          void rebuild();
        }, DEBOUNCE_MS);
      });

      await new Promise<void>((stopped) => {
        process.once('SIGINT', stopped);
        process.once('SIGTERM', stopped);
      });
      if (timer) clearTimeout(timer);
      stopWatching();
      await server.close();
      return 0;
    },
  });
}

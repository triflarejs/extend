import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, watch } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineCommand } from '@triflarejs/libconsole';
import { reportIssues } from '../issues.ts';
import type { Command } from '@triflarejs/libconsole';
import { readProjectConfig, resolveConfigPath, resolveOutputPath } from '../project.ts';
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

function buildInChildProcess(
  configPath: string,
  output: string,
  onChild?: (child: ChildProcess) => void,
  onHookState?: (active: boolean) => void,
): Promise<{ ok: boolean; stderr: string }> {
  return new Promise((finish) => {
    const child = spawn(process.execPath, [cliPath, 'build', '--config', configPath, '--out', output], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, EXTEND_DEV_HOOK_IPC: '1' },
    });
    onChild?.(child);
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    child.stdout?.on('data', () => {});
    child.on('message', (message: unknown) => {
      const value = message as { type?: unknown; active?: unknown } | null;
      if (value && value.type === 'extend-build-hook' && typeof value.active === 'boolean') {
        onHookState?.(value.active);
      }
    });
    child.on('error', (err) => finish({ ok: false, stderr: err.message }));
    child.on('close', (code) => finish({ ok: code === 0, stderr }));
  });
}

interface WatchedDirectory {
  watcher: ReturnType<typeof watch>;
  dev: number;
  ino: number;
}

function watchTree(
  root: string,
  skipDirectory: (dir: string) => boolean,
  skipFile: (path: string) => boolean,
  onChange: (path: string) => void,
): () => void {
  const watchers = new Map<string, WatchedDirectory>();
  const identity = (dir: string): { dev: number; ino: number } | null => {
    try {
      const stats = statSync(dir);
      return stats.isDirectory() ? { dev: stats.dev, ino: stats.ino } : null;
    } catch {
      return null;
    }
  };
  const isCurrent = (dir: string, entry: WatchedDirectory): boolean => {
    const current = identity(dir);
    return current !== null && current.dev === entry.dev && current.ino === entry.ino;
  };
  const remove = (dir: string): void => {
    const entry = watchers.get(dir);
    if (!entry) return;
    try {
      entry.watcher.close();
    } catch {
      // The watcher may already be closed.
    }
    watchers.delete(dir);
  };
  const prune = (): void => {
    for (const [dir, entry] of watchers) {
      if (!isCurrent(dir, entry)) remove(dir);
    }
  };
  const add = (dir: string): boolean => {
    if (skipDirectory(dir)) return false;
    const existing = watchers.get(dir);
    if (existing && isCurrent(dir, existing)) return false;
    if (existing) remove(dir);
    const current = identity(dir);
    if (!current) return false;
    try {
      const watcher = watch(dir, (_event, filename) => {
        prune();
        if (!filename) {
          onChange(dir);
          return;
        }
        const path = join(dir, filename.toString());
        let isDirectory: boolean;
        try {
          isDirectory = existsSync(path) && statSync(path).isDirectory();
        } catch {
          isDirectory = false;
        }
        if (isDirectory) {
          if (add(path) && !skipDirectory(path)) onChange(path);
          return;
        }
        if (!skipFile(path)) onChange(path);
      });
      watcher.on('error', () => {
        remove(dir);
        onChange(dir);
      });
      watchers.set(dir, { watcher, ...current });
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) add(join(dir, entry.name));
      }
      return true;
    } catch {
      remove(dir);
      return false;
    }
  };
  add(root);
  return () => {
    for (const entry of watchers.values()) entry.watcher.close();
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
      const configPath = resolveConfigPath(product, ctx.flags.config);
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
      let entryPointRel = '';
      const readSettings = (latest: ProjectConfig): void => {
        outputPath = resolveOutputPath(product, latest, root, out);
        outputRel = relative(root, outputPath);
        outputDirRel = relative(root, dirname(outputPath));
        entryPointRel =
          typeof latest.entryPoint === 'string' && latest.entryPoint
            ? relative(root, resolve(root, latest.entryPoint))
            : '';
        title = latest.extension?.name ?? latest.name ?? product.name;
      };
      readSettings(config);

      const hidden = (rel: string): boolean =>
        rel.split(sep).some((part) => part.startsWith('.') || part === 'node_modules');
      const inside = (rel: string, base: string): boolean =>
        base !== '' && (rel === base || rel.startsWith(`${base}${sep}`));
      const isDedicatedOutputDir = (): boolean => {
        if (outputDirRel === '' || outputDirRel === '.' || outputDirRel.startsWith('..')) return false;
        if (inside(relative(root, configPath), outputDirRel)) return false;
        if (entryPointRel !== '' && inside(entryPointRel, outputDirRel)) return false;
        return true;
      };
      const skipDirectory = (dir: string): boolean => {
        const rel = relative(root, dir);
        return (
          rel !== '' && !rel.startsWith('..') && ((isDedicatedOutputDir() && inside(rel, outputDirRel)) || hidden(rel))
        );
      };
      const skipFile = (path: string): boolean => {
        const rel = relative(root, path);
        if (rel === '' || rel.startsWith('..')) return true;
        if (rel === outputRel) return true;
        if (isDedicatedOutputDir() && inside(rel, outputDirRel)) return true;
        return hidden(rel) || !SOURCE_EXTENSIONS.has(extname(path).toLowerCase());
      };

      let timer: ReturnType<typeof setTimeout> | null = null;
      let pending: string | null = null;
      let building = false;
      let shuttingDown = false;
      let activeChild: ChildProcess | null = null;
      let activeRebuild: Promise<void> | null = null;
      let activeHooks = 0;
      let hookSettlementUntil = 0;
      const hookActive = (): boolean => activeHooks > 0 || Date.now() <= hookSettlementUntil;
      const beginHook = (): void => {
        activeHooks += 1;
      };
      const endHook = (): void => {
        activeHooks = Math.max(0, activeHooks - 1);
        if (activeHooks === 0) hookSettlementUntil = Date.now() + DEBOUNCE_MS;
      };
      const resetHooks = (): void => {
        activeHooks = 0;
        hookSettlementUntil = 0;
      };
      const queuedFileDigests = new Map<string, { digest: string; fromHook: boolean }>();
      const queuedNonFilePaths = new Set<string>();
      const timerPaths = new Set<string>();
      const hasQueuedChanges = (): boolean => queuedFileDigests.size > 0 || queuedNonFilePaths.size > 0;
      const settlesAsChange = (path: string): boolean => {
        const current = fileDigest(path);
        if (current !== null) return digests?.get(path) !== current;
        try {
          if (statSync(path).isDirectory()) return true;
        } catch {
          // The path is gone; check whether any built file was removed with it.
        }
        if (digests?.has(path)) return true;
        const prefix = `${path}${sep}`;
        if (!digests) return false;
        for (const builtPath of digests.keys()) {
          if (builtPath.startsWith(prefix)) return true;
        }
        return false;
      };
      const settlesQueuedFile = (path: string, observed: string, fromHook: boolean): boolean => {
        const current = fileDigest(path);
        if (current === observed) return (digests?.get(path) ?? null) !== observed;
        const original = digests?.get(path) ?? null;
        if (fromHook && current === original) return false;
        return true;
      };
      const takeQueuedChange = (): string | undefined => {
        const fileCandidates = [...queuedFileDigests.entries()];
        const nonFileCandidates = [...queuedNonFilePaths];
        queuedFileDigests.clear();
        queuedNonFilePaths.clear();
        for (const [path, entry] of fileCandidates) {
          if (settlesQueuedFile(path, entry.digest, entry.fromHook)) return path;
        }
        for (const path of nonFileCandidates) {
          if (settlesAsChange(path)) return path;
        }
        return undefined;
      };

      const compileInProcess = async (): Promise<boolean> => {
        const before = snapshotDigests(root, skipDirectory, skipFile);
        digests = before;
        let result;
        try {
          result = await buildProduct(product, configPath, out, {
            json: ctx.mode === 'json',
            onHook: (phase, command) => {
              beginHook();
              ctx.log.step(`Running the ${phase} build hook: ${command}`);
            },
            onHookEnd: () => endHook(),
          });
        } finally {
          resetHooks();
        }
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
        digests = before;
        const result = await (async () => {
          let child: ChildProcess | null = null;
          try {
            return await buildInChildProcess(
              configPath,
              outputPath,
              (spawned) => {
                child = spawned;
                activeChild = spawned;
              },
              (active) => {
                if (active) beginHook();
                else endHook();
              },
            );
          } finally {
            if (activeChild === child) activeChild = null;
            resetHooks();
          }
        })();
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

      function scheduleRebuild(): void {
        if (shuttingDown || building) return;
        const promise = rebuild();
        activeRebuild = promise;
        void promise
          .finally(() => {
            if (activeRebuild === promise) activeRebuild = null;
          })
          .catch(() => {});
      }

      async function rebuild(): Promise<void> {
        if (building || shuttingDown) return;
        building = true;
        const changed = pending;
        pending = null;
        try {
          if (changed) ctx.log.step(`We noticed a change in ${changed} and updated your preview.`);
          await compile();
        } finally {
          building = false;
          if (!shuttingDown) {
            const changedPath = hasQueuedChanges() ? takeQueuedChange() : undefined;
            if (changedPath !== undefined) {
              pending ??= relative(process.cwd(), changedPath);
              scheduleRebuild();
            } else {
              pending = null;
            }
          }
        }
      }

      const stopWatching = watchTree(root, skipDirectory, skipFile, (path) => {
        if (shuttingDown) return;
        const digest = fileDigest(path);
        if (building) {
          if (digest === null) {
            queuedNonFilePaths.add(path);
            pending ??= relative(process.cwd(), path);
          } else if (digests?.get(path) !== digest) {
            queuedFileDigests.set(path, { digest, fromHook: hookActive() });
            pending ??= relative(process.cwd(), path);
          }
          return;
        }
        if (digest !== null && digests?.get(path) === digest) return;
        pending ??= relative(process.cwd(), path);
        timerPaths.add(path);
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          if (shuttingDown) {
            timerPaths.clear();
            return;
          }
          const paths = [...timerPaths];
          timerPaths.clear();
          const changedPath = paths.find((candidate) => digests?.get(candidate) !== fileDigest(candidate));
          if (changedPath === undefined) {
            pending = null;
            return;
          }
          pending = relative(process.cwd(), changedPath);
          scheduleRebuild();
        }, DEBOUNCE_MS);
      });

      const built = await (async () => {
        building = true;
        try {
          return await compileInProcess();
        } finally {
          building = false;
        }
      })();
      let queuedChanged: string | null = null;
      if (hasQueuedChanges()) {
        const changedPath = takeQueuedChange();
        if (changedPath !== undefined) queuedChanged = changedPath;
      }
      if (queuedChanged === null) pending = null;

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
        shuttingDown = true;
        if (timer) clearTimeout(timer);
        timerPaths.clear();
        stopWatching();
        const childToStop = activeChild as ChildProcess | null;
        if (childToStop) childToStop.kill('SIGTERM');
        const buildToWait = activeRebuild as Promise<void> | null;
        if (buildToWait) await buildToWait.catch(() => {});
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
      if (queuedChanged !== null) {
        pending ??= relative(process.cwd(), queuedChanged);
        scheduleRebuild();
      }

      await new Promise<void>((done) => {
        process.once('SIGINT', done);
        process.once('SIGTERM', done);
      });
      shuttingDown = true;
      if (timer) clearTimeout(timer);
      timerPaths.clear();
      stopWatching();
      const childToStop = activeChild as ChildProcess | null;
      if (childToStop) childToStop.kill('SIGTERM');
      const buildToWait = activeRebuild as Promise<void> | null;
      if (buildToWait) await buildToWait.catch(() => {});
      await server.close();
      return 0;
    },
  });
}

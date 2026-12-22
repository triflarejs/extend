import { dirname, resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { compileExtension } from '../compile.ts';
import { issue, issueFromError } from '../issues.ts';
import { riskyPatternWarnings } from '../risky-patterns.ts';
import { validateProject } from '../validate.ts';
import { readProjectConfig, resolveConfigPath, resolveOutputPath } from '../project.ts';
import { readBuildHooks, runBuildHook } from '../build-hooks.ts';
import { loadConfigLocations, type ConfigLocations } from '../yaml-locations.ts';
import { configFlag, outFlag } from './flags.ts';
import type { BuildProductResult, ExtendProduct, Issue, ProjectConfig } from '../types.ts';

export interface BuildCallbacks {
  onStart?: (config: ProjectConfig) => void;
  onHook?: (phase: 'before' | 'after', command: string) => void;
  onHookEnd?: (phase: 'before' | 'after', command: string) => void;
  json?: boolean;
}

function configIssue(locator: ConfigLocations, message: string, path: (string | number)[]): Issue {
  const location = locator.locate(path);
  return issue(message, location, location ? locator.text : undefined);
}

export async function buildProduct(
  product: ExtendProduct,
  configPath: string,
  outOverride: string | null,
  callbacks: BuildCallbacks = {},
): Promise<BuildProductResult> {
  const resolvedConfig = resolve(configPath);
  const root = dirname(resolvedConfig);
  const locator = loadConfigLocations(resolvedConfig, root);
  let config: ProjectConfig;
  try {
    config = readProjectConfig(resolvedConfig);
  } catch (error) {
    const item = issueFromError(error);
    return {
      ok: false,
      errors: [item.message],
      warnings: [],
      errorIssues: [item],
      warningIssues: [],
      project: null,
    };
  }
  let hooks;
  try {
    hooks = readBuildHooks(config);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const item = configIssue(locator, message, ['build']);
    return {
      ok: false,
      errors: [item.message],
      warnings: [],
      errorIssues: [item],
      warningIssues: [],
      project: null,
    };
  }

  callbacks.onStart?.(config);

  for (const [index, command] of hooks.before.entries()) {
    callbacks.onHook?.('before', command);
    let failure: string | null;
    try {
      failure = await runBuildHook('before', command, { root, json: callbacks.json === true });
    } finally {
      callbacks.onHookEnd?.('before', command);
    }
    if (failure) {
      const item = configIssue(locator, failure, ['build', 'before', index]);
      return { ok: false, errors: [item.message], warnings: [], errorIssues: [item], warningIssues: [], project: null };
    }
  }

  const result = await validateProject(resolvedConfig);
  if (!result.ok || !result.project) {
    return {
      ok: false,
      errors: result.errors,
      warnings: [],
      errorIssues: result.errorIssues,
      warningIssues: [],
      project: null,
    };
  }

  const { config: checked, root: projectRoot, module: mod } = result.project;
  const output = resolveOutputPath(product, checked, projectRoot, outOverride);
  let compiled: string;
  try {
    compiled = compileExtension({ config: checked, root: projectRoot, module: mod }, product);
  } catch (error) {
    const item = issueFromError(error);
    return {
      ok: false,
      errors: [item.message],
      warnings: [],
      errorIssues: [item],
      warningIssues: [],
      project: result.project,
    };
  }
  try {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, compiled, 'utf8');
  } catch (error) {
    const item = issue(`We couldn't write ${output}: ${error instanceof Error ? error.message : String(error)}`);
    return {
      ok: false,
      errors: [item.message],
      warnings: [],
      errorIssues: [item],
      warningIssues: [],
      project: result.project,
    };
  }

  for (const [index, command] of hooks.after.entries()) {
    callbacks.onHook?.('after', command);
    let failure: string | null;
    try {
      failure = await runBuildHook('after', command, {
        root: projectRoot,
        output,
        json: callbacks.json === true,
      });
    } finally {
      callbacks.onHookEnd?.('after', command);
    }
    if (failure) {
      const item = configIssue(locator, failure, ['build', 'after', index]);
      return {
        ok: false,
        errors: [item.message],
        warnings: [],
        errorIssues: [item],
        warningIssues: [],
        project: result.project,
      };
    }
  }

  let source: string;
  try {
    source = readFileSync(output, 'utf8');
  } catch (error) {
    const item = issue(
      `We couldn't read ${output} after the build hooks ran: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      ok: false,
      errors: [item.message],
      warnings: [],
      errorIssues: [item],
      warningIssues: [],
      project: result.project,
    };
  }

  const risky = riskyPatternWarnings(source).map((message) => issue(message));
  const warningIssues = [...result.warningIssues, ...risky];
  return {
    ok: true,
    errors: [],
    warnings: warningIssues.map((item) => item.message),
    errorIssues: [],
    warningIssues,
    output,
    config: checked,
    project: result.project,
  };
}

export function buildCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'build',
    description: 'Get your extension ready to use',
    flags: {
      config: configFlag(product),
      out: outFlag,
    },
    run: async (ctx) => {
      const configPath = resolveConfigPath(product, ctx.flags.config);
      const outOverride = ctx.flags.out === undefined ? null : resolve(ctx.flags.out);
      const started = Date.now();
      const spinner = ctx.spinner({ text: 'Building your extension...' });
      spinner.start();
      const notifyHook = (active: boolean): void => {
        if (process.env.EXTEND_DEV_HOOK_IPC !== '1' || !process.connected) return;
        try {
          process.send?.({ type: 'extend-build-hook', active });
        } catch {
          // The dev parent may already be gone.
        }
      };
      const result = await buildProduct(product, configPath, outOverride, {
        json: ctx.mode === 'json',
        onStart: (config) =>
          spinner.text(`Getting ${config.extension?.name ?? config.name ?? 'your extension'} ready...`),
        onHook: (phase, command) => {
          spinner.text(`Running the ${phase} build hook: ${command}`);
          notifyHook(true);
        },
        onHookEnd: () => notifyHook(false),
      });
      if (!result.ok) {
        spinner.fail('Build failed.');
        ctx.log.error("We found a few things to fix. Here's what we noticed:");
        for (const item of result.errorIssues) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_BUILD',
            message: item.message,
            ...(item.location && { location: item.location }),
            ...(item.source !== undefined && { source: item.source }),
          });
        }
        return 1;
      }
      spinner.succeed(`Built ${result.config?.extension?.name ?? result.config?.name ?? 'your extension'}.`);
      for (const item of result.warningIssues) {
        ctx.diagnostic({
          severity: 'warning',
          code: 'W_BUILD',
          message: item.message,
          ...(item.location && { location: item.location }),
          ...(item.source !== undefined && { source: item.source }),
        });
      }
      ctx.summary({
        durationMs: Date.now() - started,
        files: 1,
        errors: 0,
        warnings: result.warningIssues.length,
        message: `Done! Your extension is ready at ${result.output}.`,
        meta: { output: result.output, bytes: result.output ? readFileSync(result.output).length : 0 },
      });
      return 0;
    },
  });
}

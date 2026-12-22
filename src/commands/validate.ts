import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { compileExtension } from '../compile.ts';
import { issue, reportError, reportIssues } from '../issues.ts';
import { resolveConfigPath } from '../project.ts';
import { riskyPatternWarnings } from '../risky-patterns.ts';
import { validateProject } from '../validate.ts';
import { configFlag } from './flags.ts';
import type { ExtendProduct } from '../types.ts';

export function validateCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'validate',
    description: 'Check your extension for quick fixes',
    flags: {
      config: configFlag(product),
      strict: { type: 'boolean', description: 'Treat warnings as errors' },
    },
    run: async (ctx) => {
      const started = Date.now();
      const strict = ctx.flags.strict ?? false;
      const result = await validateProject(resolveConfigPath(product, ctx.flags.config));
      reportIssues(ctx, 'warning', 'W_VALIDATE', result.warningIssues);
      if (!result.ok || !result.project) {
        ctx.log.error("We found a few things to fix. Here's what we noticed:");
        reportIssues(ctx, 'error', 'E_VALIDATE', result.errorIssues);
        return 1;
      }
      const { config, root, module: mod } = result.project;
      let compiled: string;
      try {
        compiled = compileExtension({ config, root, module: mod }, product);
      } catch (error) {
        reportError(ctx, 'E_VALIDATE_COMPILE', error);
        return 1;
      }
      const risky = riskyPatternWarnings(compiled).map((message) => issue(message));
      reportIssues(ctx, 'warning', 'W_RISKY', risky);
      const count = config.blocks?.length ?? 0;
      const warnings = result.warningIssues.length + risky.length;
      if (strict && warnings > 0) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_VALIDATE_STRICT',
          message: `Strict mode treats ${warnings} warning${warnings === 1 ? '' : 's'} as errors.`,
        });
        ctx.summary({
          durationMs: Date.now() - started,
          files: count,
          errors: 1,
          warnings,
          ok: false,
          message: `${count} block${count === 1 ? '' : 's'} checked — strict mode failed because of warnings.`,
          meta: { blocks: count, warnings, strict: true },
        });
        return 1;
      }
      ctx.summary({
        durationMs: Date.now() - started,
        files: count,
        errors: 0,
        warnings,
        message: `${count} block${count === 1 ? '' : 's'} validated — everything looks good!`,
        meta: { blocks: count, warnings, strict },
      });
      return 0;
    },
  });
}

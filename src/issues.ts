import type { CommandContext, DiagnosticInput } from '@triflarejs/libconsole';
import type { Issue, SourceLocation } from './types.ts';

type Severity = DiagnosticInput['severity'];

export class LocatedError extends Error {
  location?: SourceLocation;
  source?: string;

  constructor(message: string, options: { location?: SourceLocation; source?: string; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'LocatedError';
    if (options.location) this.location = options.location;
    if (options.source !== undefined) this.source = options.source;
  }
}

export function issue(message: string, location?: SourceLocation, source?: string): Issue {
  return {
    message,
    ...(location && { location }),
    ...(source !== undefined && { source }),
  };
}

export function issueFromError(error: unknown): Issue {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof LocatedError) {
    return {
      message,
      ...(error.location && { location: error.location }),
      ...(error.source !== undefined && { source: error.source }),
    };
  }
  return { message };
}

export function reportIssues<F, A>(
  ctx: CommandContext<F, A>,
  severity: Severity,
  code: string,
  issues: readonly Issue[],
): void {
  for (const item of issues) {
    ctx.diagnostic({
      severity,
      code,
      message: item.message,
      ...(item.location && { location: item.location }),
      ...(item.source !== undefined && { source: item.source }),
    });
  }
}

export function reportError<F, A>(ctx: CommandContext<F, A>, code: string, error: unknown): void {
  const item = issueFromError(error);
  ctx.diagnostic({
    severity: 'error',
    code,
    message: item.message,
    ...(item.location && { location: item.location }),
    ...(item.source !== undefined && { source: item.source }),
  });
}

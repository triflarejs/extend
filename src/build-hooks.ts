import { spawn, type ChildProcess } from 'node:child_process';

export interface BuildHooks {
  before: string[];
  after: string[];
}

export function readBuildHooks(config: unknown): BuildHooks {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('Your config file must contain a mapping');
  }
  const build = (config as { build?: unknown }).build ?? {};
  if (!build || typeof build !== 'object' || Array.isArray(build)) {
    throw new Error('"build" must be a mapping');
  }
  for (const key of Object.keys(build)) {
    if (key !== 'before' && key !== 'after') {
      throw new Error(`"build" has unknown field "${key}"; it only supports "before" and "after"`);
    }
  }
  const hooks: BuildHooks = { before: [], after: [] };
  for (const phase of ['before', 'after'] as const) {
    const commands = (build as Record<string, unknown>)[phase] ?? [];
    if (!Array.isArray(commands) || commands.some((command) => typeof command !== 'string' || command.trim() === '')) {
      throw new Error(`"build.${phase}" must be a list of shell commands`);
    }
    hooks[phase] = commands as string[];
  }
  return hooks;
}

export function runBuildHook(
  phase: 'before' | 'after',
  command: string,
  { root, output = null, json = false }: { root: string; output?: string | null; json?: boolean },
): Promise<string | null> {
  return new Promise((finish) => {
    const env: NodeJS.ProcessEnv = { ...process.env, EXTEND_ROOT: root, EXTEND_PHASE: phase };
    if (output) env.EXTEND_OUTPUT = output;
    const child: ChildProcess = spawn(command, {
      cwd: root,
      shell: true,
      stdio: json ? ['inherit', 'pipe', 'inherit'] : 'inherit',
      env,
    });
    if (json) child.stdout?.on('data', (chunk: Buffer | string) => process.stderr.write(chunk));
    child.on('error', (err) => {
      finish(`The build.${phase} command "${command}" couldn't start: ${err.message}`);
    });
    child.on('close', (code, signal) => {
      if (code === 0) {
        finish(null);
        return;
      }
      finish(
        signal
          ? `The build.${phase} command "${command}" stopped with ${signal}.`
          : `The build.${phase} command "${command}" failed with exit code ${code}.`,
      );
    });
  });
}

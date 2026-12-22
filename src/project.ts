import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { LocatedError } from './issues.ts';
import { locateError, locateSyntaxError } from './locate-source.ts';
import type { ExtendProduct, Project, ProjectConfig, ProjectModule } from './types.ts';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parseProjectConfig(text: string): ProjectConfig {
  const parsed: unknown = parse(text);
  return (parsed ?? {}) as ProjectConfig;
}

export function readProjectConfigText(configPath: string): { text: string; config: ProjectConfig } {
  let text: string;
  try {
    text = readFileSync(configPath, 'utf8');
  } catch (error) {
    throw new Error(`We couldn't find your config file "${configPath}": ${message(error)}`, {
      cause: error,
    });
  }
  return { text, config: parseProjectConfig(text) };
}

export function readProjectConfig(configPath: string): ProjectConfig {
  return readProjectConfigText(configPath).config;
}

// Find the config file a command should use. When the requested path does not
// exist, try the same name with .yml and .yaml swapped, so projects can use
// either extension everywhere (the marketplace builds with extend.yaml).
export function resolveConfigPath(product: ExtendProduct, flag: string | null | undefined): string {
  const requested = resolve(flag ?? product.defaults.configFilename);
  if (existsSync(requested)) return requested;
  const extension = extname(requested);
  const alternateExtension =
    extension.toLowerCase() === '.yml' ? '.yaml' : extension.toLowerCase() === '.yaml' ? '.yml' : null;
  if (alternateExtension) {
    const alternate = `${requested.slice(0, -extension.length)}${alternateExtension}`;
    if (existsSync(alternate)) return alternate;
  }
  return requested;
}

export function resolveOutputPath(
  product: ExtendProduct,
  config: ProjectConfig,
  root: string,
  override: string | null,
): string {
  if (override) return resolve(override);
  return config.outputPath
    ? resolve(root, config.outputPath)
    : resolve(root, product.defaults.outputDirectory, 'extension.js');
}

export async function loadProject(configPath: string): Promise<Project> {
  const config = readProjectConfig(configPath);
  const root = dirname(resolve(configPath));
  if (typeof config.entryPoint !== 'string' || !config.entryPoint) {
    throw new Error(`${basename(configPath)} must define an "entryPoint" path`);
  }
  const entryFile = resolve(root, config.entryPoint);
  let mod: unknown;
  try {
    mod = await import(pathToFileURL(entryFile).href);
  } catch (error) {
    const fromStack = locateError(error, root);
    const match =
      fromStack ??
      (error instanceof SyntaxError ? locateSyntaxError(root, entryFile) : undefined) ??
      locateError(error, root, entryFile);
    throw new LocatedError(`We couldn't load your entry point "${config.entryPoint}": ${message(error)}`, {
      ...(match && { location: match.location, source: match.source }),
      cause: error,
    });
  }
  if (typeof mod !== 'object' || mod === null || !('blocks' in mod)) {
    throw new Error('The entryPoint must export a "blocks" map of opcodes to handler functions');
  }
  const candidate = mod as { blocks?: unknown; methods?: unknown; setup?: unknown };
  if (typeof candidate.blocks !== 'object' || candidate.blocks === null) {
    throw new Error('The entryPoint must export a "blocks" map of opcodes to handler functions');
  }
  return {
    config,
    root,
    module: {
      blocks: candidate.blocks as Record<string, unknown>,
      ...(candidate.methods !== undefined && { methods: candidate.methods as Record<string, unknown> }),
      ...(candidate.setup !== undefined && { setup: candidate.setup }),
    } satisfies ProjectModule,
  };
}

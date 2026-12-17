import { closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ProjectConfig } from './types.ts';

export const EXCLUDED_DIRECTORIES: Set<string> = new Set(['.git', 'node_modules']);
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock'];
const MAX_COLLECT_VISITS = 10000;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface PackSettings {
  include: string[];
  outputPath?: string;
}

export interface PackTarget {
  path: string;
  required: boolean;
}

export interface PackedFile {
  path: string;
  data: Buffer;
  mtime: Date;
  executable?: boolean;
}

export interface CollectFilesResult {
  files: Map<string, PackedFile>;
  errors: string[];
  outputCollision: boolean;
}

export function display(path: string): string {
  return relative(process.cwd(), path) || path;
}

export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

export function readPackSettings(config: ProjectConfig): PackSettings {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('Your config file must contain a mapping');
  }
  const pack = config.pack ?? {};
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) {
    throw new Error('"pack" must be a mapping');
  }
  const packRecord = pack as Record<string, unknown>;
  const include = packRecord.include ?? [];
  if (!Array.isArray(include) || include.some((item) => typeof item !== 'string' || item.trim() === '')) {
    throw new Error('"pack.include" must be a list of file or directory paths');
  }
  if (
    packRecord.outputPath !== undefined &&
    (typeof packRecord.outputPath !== 'string' || packRecord.outputPath.trim() === '')
  ) {
    throw new Error('"pack.outputPath" must be a path');
  }
  return {
    include: include as string[],
    ...(typeof packRecord.outputPath === 'string' && { outputPath: packRecord.outputPath }),
  };
}

export function packTargets(
  config: ProjectConfig,
  settings: PackSettings,
  root: string,
  configPath: string,
): PackTarget[] {
  const targets: PackTarget[] = [{ path: resolve(configPath), required: true }];

  for (const path of ['src', 'package.json', 'README.md', 'CHANGELOG.md', ...LOCKFILES]) {
    targets.push({ path: resolve(root, path), required: false });
  }

  if (typeof config.entryPoint === 'string' && config.entryPoint) {
    targets.push({ path: resolve(root, config.entryPoint), required: true });
  }

  for (const include of settings.include) {
    targets.push({ path: resolve(root, include), required: true });
  }

  return targets;
}

export function publishTargets(
  config: ProjectConfig,
  settings: PackSettings,
  root: string,
  configPath: string,
): PackTarget[] {
  const targets: PackTarget[] = [{ path: resolve(configPath), required: true }];

  for (const path of ['src', 'package.json', 'README.md', 'CHANGELOG.md']) {
    targets.push({ path: resolve(root, path), required: false });
  }

  if (typeof config.entryPoint === 'string' && config.entryPoint) {
    targets.push({ path: resolve(root, config.entryPoint), required: true });
  }

  for (const include of settings.include) {
    targets.push({ path: resolve(root, include), required: true });
  }

  return targets;
}

export function collectFiles(
  root: string,
  targets: PackTarget[],
  archivePath: string | null = null,
): CollectFilesResult {
  const realRoot = realpathSync(root);
  const archiveStats = archivePath && existsSync(archivePath) ? statSync(archivePath) : null;
  const actualArchive = archiveStats ? realpathSync(archivePath as string) : archivePath;
  const files = new Map<string, PackedFile>();
  const errors: string[] = [];
  let visited = new Set<string>();
  let outputCollision = false;
  let visits = 0;
  let visitLimitReached = false;

  const walk = (path: string, relPath: string): void => {
    if (visitLimitReached) return;
    visits += 1;
    if (visits > MAX_COLLECT_VISITS) {
      visitLimitReached = true;
      errors.push(`We can't pack ${display(root)} because it has too many entries or alias expansions.`);
      return;
    }
    let stats;
    let actual: string;
    try {
      stats = lstatSync(path);
      actual = realpathSync(path);
    } catch (error) {
      errors.push(`We couldn't read ${display(path)}: ${message(error)}`);
      return;
    }

    if (!inside(realRoot, actual)) {
      errors.push(`We can't pack ${display(path)} because it points outside ${display(root)}.`);
      return;
    }
    const destination = relative(realRoot, actual).split(sep);
    if (destination.some((part) => EXCLUDED_DIRECTORIES.has(part))) return;
    if (stats.isSymbolicLink()) {
      try {
        stats = statSync(actual);
      } catch (error) {
        errors.push(`We couldn't read ${display(path)}: ${message(error)}`);
        return;
      }
    }

    if (stats.isDirectory()) {
      if (visited.has(actual)) return;
      visited.add(actual);
      try {
        let entries;
        try {
          entries = readdirSync(actual, { withFileTypes: true });
        } catch (error) {
          errors.push(`We couldn't read ${display(path)}: ${message(error)}`);
          return;
        }
        for (const entry of entries) {
          if (EXCLUDED_DIRECTORIES.has(entry.name)) continue;
          const childRel = relPath ? `${relPath}/${entry.name}` : entry.name;
          walk(join(path, entry.name), childRel);
        }
      } finally {
        visited.delete(actual);
      }
      return;
    }

    if (!stats.isFile()) return;
    let descriptor: number;
    try {
      descriptor = openSync(path, 'r');
    } catch (error) {
      errors.push(`We couldn't read ${display(path)}: ${message(error)}`);
      return;
    }
    try {
      const opened = fstatSync(descriptor);
      if (!opened.isFile()) return;
      let currentActual: string;
      try {
        currentActual = realpathSync(path);
      } catch (error) {
        errors.push(`We couldn't read ${display(path)}: ${message(error)}`);
        return;
      }
      if (!inside(realRoot, currentActual)) {
        errors.push(`We can't pack ${display(path)} because it points outside ${display(root)}.`);
        return;
      }
      let currentStats;
      try {
        currentStats = statSync(currentActual);
      } catch (error) {
        errors.push(`We couldn't read ${display(path)}: ${message(error)}`);
        return;
      }
      if (currentStats.dev !== opened.dev || currentStats.ino !== opened.ino) {
        errors.push(`We couldn't read ${display(path)} because it changed while packing.`);
        return;
      }
      if (
        currentActual === actualArchive ||
        (archiveStats && opened.dev === archiveStats.dev && opened.ino === archiveStats.ino)
      ) {
        outputCollision = true;
        return;
      }
      const name = relPath.split(sep).join('/');
      if (files.has(name)) return;
      let data: Buffer;
      try {
        data = readFileSync(descriptor);
      } catch (error) {
        errors.push(`We couldn't read ${display(path)}: ${message(error)}`);
        return;
      }
      files.set(name, {
        path: currentActual,
        data,
        mtime: opened.mtime,
        executable: (opened.mode & 0o111) !== 0,
      });
    } finally {
      closeSync(descriptor);
    }
  };

  for (const target of targets) {
    if (!inside(root, resolve(target.path))) {
      errors.push(`We can't pack ${display(target.path)} because it's outside ${display(root)}.`);
      continue;
    }
    const relPath = relative(root, resolve(target.path));
    if (relPath.split(sep).some((part) => EXCLUDED_DIRECTORIES.has(part))) continue;
    if (!existsSync(target.path)) {
      if (target.required) errors.push(`We couldn't find ${display(target.path)}.`);
      continue;
    }
    let actualTarget: string;
    try {
      actualTarget = realpathSync(resolve(target.path));
    } catch (error) {
      errors.push(`We couldn't read ${display(target.path)}: ${message(error)}`);
      continue;
    }
    if (!inside(realRoot, actualTarget)) {
      errors.push(`We can't pack ${display(target.path)} because it points outside ${display(root)}.`);
      continue;
    }
    visited = new Set();
    walk(target.path, relative(root, target.path).split(sep).join('/'));
  }

  return { files, errors, outputCollision };
}

export function projectRoot(configPath: string): string {
  return dirname(resolve(configPath));
}

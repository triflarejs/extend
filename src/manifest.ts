import { randomUUID } from 'node:crypto';
import { chmodSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { parseDocument } from 'yaml';
import { marketplaceMetadataIssues } from './metadata.ts';
import { EXTENSION_ID_PATTERN } from './validate.ts';
import type { Manifest, ProjectConfig } from './types.ts';

const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

function parseSemver(version: string): RegExpExecArray | null {
  const match = SEMVER_PATTERN.exec(version);
  if (!match) return null;
  const prerelease = match[4];
  if (prerelease) {
    for (const identifier of prerelease.split('.')) {
      if (/^\d+$/.test(identifier) && identifier.length > 1 && identifier.startsWith('0')) return null;
    }
  }
  return match;
}

export const BUMP_KINDS = ['patch', 'minor', 'major'] as const;
export type BumpKind = (typeof BUMP_KINDS)[number];

export function bumpVersion(version: string, kind: BumpKind): string | null {
  const match = parseSemver(version);
  if (!match) return null;
  let major = Number(match[1]);
  let minor = Number(match[2]);
  let patch = Number(match[3]);
  const prerelease = match[4] !== undefined;
  if (kind === 'major') {
    if (minor === 0 && patch === 0 && prerelease) {
      return `${major}.${minor}.${patch}`;
    }
    major += 1;
    minor = 0;
    patch = 0;
  } else if (kind === 'minor') {
    if (patch === 0 && prerelease) {
      return `${major}.${minor}.${patch}`;
    }
    minor += 1;
    patch = 0;
  } else if (prerelease) {
    // A pre-release of the next patch becomes the release itself.
  } else {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}

export function writeConfigVersion(configPath: string, next: string): void {
  const targetPath = realpathSync(configPath);
  const text = readFileSync(targetPath, 'utf8');
  const document = parseDocument(text);
  document.set('version', next);
  const mode = statSync(targetPath).mode & 0o777;
  const tempPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, document.toString(), { encoding: 'utf8', mode });
    chmodSync(tempPath, mode);
    renameSync(tempPath, targetPath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

export function manifestFromProject(config: ProjectConfig): {
  errors: string[];
  manifest: Manifest | null;
} {
  const errors: string[] = [];
  const extension = config.extension && typeof config.extension === 'object' ? config.extension : {};
  const id = extension.id;

  if (typeof id !== 'string' || !EXTENSION_ID_PATTERN.test(id)) {
    errors.push('"extension.id" must be lowercase letters and digits, at most 64 characters.');
  }
  if (typeof config.version !== 'string' || !parseSemver(config.version)) {
    errors.push('Set "version" to a SemVer version such as 1.2.0.');
  }
  if (config.license !== undefined && (typeof config.license !== 'string' || config.license.trim() === '')) {
    errors.push('"license" must be an SPDX identifier when you set it.');
  }
  for (const field of ['name', 'description', 'author'] as const) {
    if (config[field] !== undefined && typeof config[field] !== 'string') {
      errors.push(`"${field}" must be text when you set it.`);
    }
  }
  if (extension.name !== undefined && typeof extension.name !== 'string') {
    errors.push('"extension.name" must be text when you set it.');
  }
  if (extension.isUnsandboxed !== undefined && typeof extension.isUnsandboxed !== 'boolean') {
    errors.push('"extension.isUnsandboxed" must be true or false.');
  }
  for (const color of ['color1', 'color2', 'color3'] as const) {
    if (extension[color] !== undefined && !COLOR_PATTERN.test(String(extension[color]))) {
      errors.push(`"extension.${color}" must be a color such as "#E8590C".`);
    }
  }
  for (const issue of marketplaceMetadataIssues(config)) {
    errors.push(issue.message);
  }

  if (errors.length > 0) return { errors, manifest: null };
  const configName = typeof config.name === 'string' ? config.name : undefined;
  const extensionName = typeof extension.name === 'string' ? extension.name : undefined;
  return {
    errors,
    manifest: {
      id: id as string,
      name: configName ?? extensionName ?? (id as string),
      version: config.version as string,
      license: config.license ?? 'MIT',
      description: config.description ?? '',
      author: config.author ?? null,
      category: typeof config.category === 'string' ? config.category : null,
      tags: Array.isArray(config.tags) ? (config.tags as string[]) : [],
      targets: Array.isArray(config.targets) ? (config.targets as string[]) : [],
      changelog: typeof config.changelog === 'string' ? config.changelog : '',
      publicSource: config.publicSource === true,
    },
  };
}

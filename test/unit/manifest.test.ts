import { expect, test } from 'rstack/test';
import { bumpVersion, manifestFromProject } from '../../src/manifest.ts';
import type { ProjectConfig } from '../../src/types.ts';

const base: ProjectConfig = {
  name: 'super-utilities',
  version: '1.2.3',
  description: 'Utility blocks',
  author: 'Kane Boswell',
  license: 'MIT',
  entryPoint: 'src/index.js',
  extension: { id: 'superutilities', name: 'Super Utilities' },
  blocks: [{ opcode: 'hello', blockType: 'command', text: 'hello' }],
};

test('a publishable project becomes the manifest the registry stores', () => {
  const { errors, manifest } = manifestFromProject(base);
  expect(errors).toEqual([]);
  expect(manifest?.id).toBe('superutilities');
  expect(manifest?.version).toBe('1.2.3');
  expect(manifest?.license).toBe('MIT');
  expect(manifest?.name).toBe('super-utilities');
});

test('a missing license falls back to MIT', () => {
  const { manifest } = manifestFromProject({ ...base, license: undefined } as unknown as ProjectConfig);
  expect(manifest?.license).toBe('MIT');
});

test('ids must be lowercase letters and digits', () => {
  for (const id of ['SuperUtilities', 'super-utilities', '', 'a'.repeat(65), undefined]) {
    const { errors, manifest } = manifestFromProject({
      ...base,
      extension: { ...base.extension, id },
    } as unknown as ProjectConfig);
    expect(manifest).toBe(null);
    expect(errors.join('\n')).toMatch(/extension\.id/);
  }
});

test('the version has to be SemVer', () => {
  for (const version of ['1.0', 'v1.0.0', '01.0.0', '', undefined]) {
    const { errors } = manifestFromProject({ ...base, version } as unknown as ProjectConfig);
    expect(errors.join('\n')).toMatch(/SemVer/);
  }
  for (const version of ['1.0.0', '1.0.0-beta.1', '2.0.0+build.5']) {
    const { errors } = manifestFromProject({ ...base, version });
    expect(errors).toEqual([]);
  }
});

test('fields with the wrong type are named', () => {
  const { errors } = manifestFromProject({
    ...base,
    license: '',
    name: 4,
    extension: { ...base.extension, isUnsandboxed: 'yes', color1: 'red' },
  } as unknown as ProjectConfig);
  const text = errors.join('\n');
  expect(text).toMatch(/"license"/);
  expect(text).toMatch(/"name"/);
  expect(text).toMatch(/isUnsandboxed/);
  expect(text).toMatch(/color1/);
});

test('bumpVersion bumps release and pre-release versions', () => {
  expect(bumpVersion('1.2.3', 'patch')).toBe('1.2.4');
  expect(bumpVersion('1.2.3', 'minor')).toBe('1.3.0');
  expect(bumpVersion('1.2.3', 'major')).toBe('2.0.0');
  expect(bumpVersion('1.2.3-beta.1', 'patch')).toBe('1.2.3');
  expect(bumpVersion('1.2.0-beta.1', 'minor')).toBe('1.2.0');
  expect(bumpVersion('1.0.0-beta.1', 'major')).toBe('1.0.0');
  expect(bumpVersion('1.2.3+build.5', 'patch')).toBe('1.2.4');
  expect(bumpVersion('1.2', 'patch')).toBe(null);
});

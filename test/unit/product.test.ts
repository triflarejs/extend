import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'rstack/test';
import { loadExtendProduct } from '../../src/product.ts';
import { readProjectConfig } from '../../src/project.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

test('loadExtendProduct reads the libproduct manifest and custom sections', async () => {
  const product = await loadExtendProduct();
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  expect(product.name).toBe('Triflare Extend');
  expect(product.command).toBe('extend');
  expect(product.version).toBe(pkg.version);
  expect(product.branding.colors).toEqual({
    primary: '#FFA448',
    secondary: '#E67E22',
  });
  expect(product.marketplace).toEqual({
    apiUrl: 'https://marketplace.sdisk.us/api/v1',
    webUrl: 'https://marketplace.sdisk.us',
    clientName: 'Triflare Extend',
    configDirectory: 'triflare',
    maxSourceBytes: 1048576,
    publishTimeoutMs: 120000,
  });
  expect(product.defaults.devPort).toBe(8000);
  expect(product.defaults.configFilename).toBe('extend.yml');
  expect(product.defaults.tertiaryColor).toBe('#D46C10');
});

test('readProjectConfig parses nested mappings and block lists', () => {
  const config = readProjectConfig(join(root, 'test/fixtures/basic/extend.yml'));
  expect(config.entryPoint).toBe('src/index.js');
  expect(config.extension?.className).toBe('SuperUtilitiesExtension');
  expect(config.blocks?.length).toBe(4);
  expect(config.blocks?.[3]).toMatchObject({ blockType: 'label' });
  expect(config.blocks?.[0]).toMatchObject({
    arguments: { MESSAGE: { defaultValue: 'Hello TurboWarp!' } },
  });
  expect(config.blocks?.[1]).toMatchObject({
    arguments: { VALUE: { defaultValue: 4 } },
  });
});

test('readProjectConfig reports a missing file', () => {
  expect(() => readProjectConfig(join(root, 'does-not-exist.yml'))).toThrow(/couldn.t find your config file/i);
});

test('readProjectConfig treats an empty file as an empty config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'twext-config-'));
  try {
    const file = join(dir, 'extend.yml');
    writeFileSync(file, '', 'utf8');
    expect(readProjectConfig(file)).toEqual({});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

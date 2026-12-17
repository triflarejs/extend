import { expect, test, rs } from 'rstack/test';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCli } from '@triflarejs/libconsole';
import { doctorCommand } from '../../src/commands/doctor.ts';
import { loadExtendProduct } from '../../src/product.ts';

function captureStream() {
  let text = '';
  return {
    isTTY: false,
    columns: 10000,
    write(chunk: string) {
      text += chunk;
      return true;
    },
    on() {
      return this;
    },
    read() {
      return text;
    },
  };
}

async function runDoctor(args: string[]) {
  const product = await loadExtendProduct();
  const stdout = captureStream();
  const stderr = captureStream();
  const cli = createCli({
    name: 'extend',
    version: product.version,
    commands: [doctorCommand(product)],
    stdout,
    stderr,
  });
  const previous = process.exitCode;
  try {
    const code = await cli.run(['doctor', ...args]);
    const raw = `${stdout.read()}${stderr.read()}`;
    return { code, output: raw.replace(/\s+/g, ' '), raw };
  } finally {
    process.exitCode = previous;
  }
}

function tempProject() {
  const dir = mkdtempSync(join(tmpdir(), 'extend-doctor-'));
  cpSync(fileURLToPath(new URL('../fixtures/basic', import.meta.url)), dir, { recursive: true });
  return dir;
}

test('doctor --remote reports when the version is available', async () => {
  const dir = tempProject();
  try {
    const config = join(dir, 'extend.yml');
    rs.spyOn(globalThis, 'fetch').mockImplementation((url, options) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      expect(target).toMatch(/\/@demo\/superutilities\/versions$/);
      expect((options?.headers as Record<string, string>).authorization).toBe('Bearer test-token');
      return Promise.resolve(Response.json({ data: [{ version: '0.9.0', status: 'published' }] }));
    });
    const result = await runDoctor([
      '--config',
      config,
      '--remote',
      '--api',
      'https://example.com/v1',
      '--token',
      'test-token',
      '--namespace',
      'demo',
    ]);
    expect(result.code).toBe(0);
    expect(result.output).toMatch(/Marketplace/);
    expect(result.output).toMatch(/available to publish/);
  } finally {
    rs.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor --remote fails when the version already exists', async () => {
  const dir = tempProject();
  try {
    const config = join(dir, 'extend.yml');
    rs.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(Response.json({ data: [{ version: '1.0.0', status: 'published' }] })),
    );
    const result = await runDoctor([
      '--config',
      config,
      '--remote',
      '--api',
      'https://example.com/v1',
      '--token',
      'test-token',
      '--namespace',
      'demo',
    ]);
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/already exists/);
    expect(result.output).toMatch(/publish --bump patch/);
  } finally {
    rs.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor --remote accepts a new extension when the registry answers 404', async () => {
  const dir = tempProject();
  try {
    const config = join(dir, 'extend.yml');
    rs.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(Response.json({}, { status: 404 })));
    const result = await runDoctor([
      '--config',
      config,
      '--remote',
      '--api',
      'https://example.com/v1',
      '--token',
      'test-token',
      '--namespace',
      'demo',
    ]);
    expect(result.code).toBe(0);
    expect(result.output).toMatch(/available to publish/);
  } finally {
    rs.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});

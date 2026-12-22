import { expect, test, rs } from 'rstack/test';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCli } from '@triflarejs/libconsole';
import { publishCommand } from '../../src/commands/publish.ts';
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

async function runPublish(args: string[]) {
  const product = await loadExtendProduct();
  const stdout = captureStream();
  const stderr = captureStream();
  const cli = createCli({
    name: 'extend',
    version: product.version,
    commands: [publishCommand(product)],
    stdout,
    stderr,
  });
  const previous = process.exitCode;
  try {
    const code = await cli.run(['publish', ...args]);
    const raw = `${stdout.read()}${stderr.read()}`;
    return { code, output: raw.replace(/\s+/g, ' '), raw };
  } finally {
    process.exitCode = previous;
  }
}

test('publish recovery retains options and explains how to reuse a flag token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'extend-publish-'));
  const restore = () => rmSync(dir, { recursive: true, force: true });
  try {
    const project = join(dir, "project's $HOME $(printf injected)");
    cpSync(fileURLToPath(new URL('../fixtures/basic', import.meta.url)), project, {
      recursive: true,
    });
    const config = join(project, 'extend.yml');
    const secret = 'test-token-should-not-appear';
    const values = { token: secret, namespace: 'demo', api: 'https://example.com/v1', config };
    rs.spyOn(globalThis, 'fetch').mockImplementation((_url, options) => {
      expect((options?.headers as Record<string, string>).authorization).toBe(`Bearer ${secret}`);
      return Promise.resolve(Response.json({}));
    });

    const result = await runPublish([
      '--config',
      config,
      '--namespace',
      values.namespace,
      '--api',
      values.api,
      '--token',
      secret,
    ]);
    expect(result.code).toBe(0);
    expect(result.output).toContain("The marketplace didn't say whether it's live yet");
    expect(result.output).toContain(`--namespace: ${JSON.stringify(values.namespace)}`);
    expect(result.output).toContain(`--api: ${JSON.stringify(values.api)}`);
    expect(result.output).toContain(`--config: ${JSON.stringify(config).replace(/\s+/g, ' ')}`);
    expect(result.output).toMatch(/Set TRIFLARE_TOKEN to the token you used with --token/);
    expect(result.output.includes(secret)).toBe(false);
  } finally {
    rs.restoreAllMocks();
    restore();
  }
});

for (const values of [
  { namespace: 'demo' },
  { api: 'https://example.com/v1?value=$HOME&other=$(printf injected)' },
  {},
]) {
  test(`publish recovery with an environment token and options ${JSON.stringify(values)}`, async () => {
    const previousToken = process.env.TRIFLARE_TOKEN;
    process.env.TRIFLARE_TOKEN = 'environment-token';
    try {
      const config = fileURLToPath(new URL('../fixtures/basic/extend.yml', import.meta.url));
      rs.spyOn(globalThis, 'fetch').mockImplementation((_url, options) => {
        expect((options?.headers as Record<string, string>).authorization).toBe('Bearer environment-token');
        return Promise.resolve(Response.json(options?.method === 'POST' ? {} : { namespace: 'demo' }));
      });

      const args = ['--config', config];
      for (const [name, value] of Object.entries(values)) args.push(`--${name}`, String(value));
      const result = await runPublish(args);
      expect(result.code).toBe(0);
      expect(result.output).toContain("The marketplace didn't say whether it's live yet");
      expect(result.output).toContain(`--config: ${JSON.stringify(config).replace(/\s+/g, ' ')}`);
      for (const [name, value] of Object.entries(values)) {
        expect(result.output).toContain(`--${name}: ${JSON.stringify(value).replace(/\s+/g, ' ')}`);
      }
      expect(result.output.includes('TRIFLARE_TOKEN')).toBe(false);
    } finally {
      rs.restoreAllMocks();
      if (previousToken === undefined) delete process.env.TRIFLARE_TOKEN;
      else process.env.TRIFLARE_TOKEN = previousToken;
    }
  });
}

test('publish --tag sends the tag with the upload', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'extend-publish-'));
  try {
    cpSync(fileURLToPath(new URL('../fixtures/basic', import.meta.url)), dir, { recursive: true });
    const config = join(dir, 'extend.yml');
    const urls: string[] = [];
    rs.spyOn(globalThis, 'fetch').mockImplementation((url, options) => {
      urls.push(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
      if (options?.method === 'POST') {
        return Promise.resolve(Response.json({ status: 'published', version: '1.0.0' }));
      }
      return Promise.resolve(Response.json({ namespace: 'demo' }));
    });
    const result = await runPublish([
      '--config',
      config,
      '--api',
      'https://example.com/v1',
      '--token',
      'secret',
      '--namespace',
      'demo',
      '--tag',
      'beta',
    ]);
    expect(result.code).toBe(0);
    expect(urls.some((url) => url.endsWith('/versions?tag=beta'))).toBe(true);
    expect(result.output).toContain('The tag "beta" points at 1.0.0.');
  } finally {
    rs.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('publish --tag rejects a reserved or malformed tag before uploading', async () => {
  const config = fileURLToPath(new URL('../fixtures/basic/extend.yml', import.meta.url));
  for (const tag of ['latest', 'not valid', '']) {
    const result = await runPublish(['--config', config, '--tag', tag]);
    expect(result.code).toBe(1);
    expect(result.output).toContain('--tag must be 1-30 letters, digits, or hyphens');
  }
});

test('publish --bump dry-run reports the next version and leaves the config alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'extend-publish-'));
  try {
    cpSync(fileURLToPath(new URL('../fixtures/basic', import.meta.url)), dir, { recursive: true });
    const config = join(dir, 'extend.yml');
    const before = readFileSync(config, 'utf8');
    const result = await runPublish(['--config', config, '--dry-run', '--bump', 'minor']);
    expect(result.code).toBe(0);
    expect(result.output).toContain('superutilities@1.1.0 (bumped from 1.0.0)');
    expect(readFileSync(config, 'utf8')).toBe(before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('publish --bump writes the published version to the config', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'extend-publish-'));
  try {
    cpSync(fileURLToPath(new URL('../fixtures/basic', import.meta.url)), dir, { recursive: true });
    const config = join(dir, 'extend.yml');
    rs.spyOn(globalThis, 'fetch').mockImplementation((_url, options) => {
      if (options?.method === 'POST') {
        return Promise.resolve(Response.json({ status: 'published', version: '1.0.1' }));
      }
      return Promise.resolve(Response.json({ namespace: 'demo' }));
    });
    const result = await runPublish([
      '--config',
      config,
      '--api',
      'https://example.com/v1',
      '--token',
      'secret',
      '--namespace',
      'demo',
      '--bump',
      'patch',
    ]);
    expect(result.code).toBe(0);
    expect(result.output).toContain('Published @demo/superutilities@1.0.1.');
    expect(result.output).toContain('Updated "version"');
    expect(readFileSync(config, 'utf8')).toMatch(/version:\s*['"]?1\.0\.1/);
  } finally {
    rs.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('publish --json includes structured meta', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'extend-publish-'));
  try {
    cpSync(fileURLToPath(new URL('../fixtures/basic', import.meta.url)), dir, { recursive: true });
    const config = join(dir, 'extend.yml');
    rs.spyOn(globalThis, 'fetch').mockImplementation((_url, options) => {
      if (options?.method === 'POST') {
        return Promise.resolve(Response.json({ status: 'published', version: '1.0.0' }));
      }
      return Promise.resolve(Response.json({ namespace: 'demo' }));
    });
    const result = await runPublish([
      '--config',
      config,
      '--api',
      'https://example.com/v1',
      '--token',
      'secret',
      '--namespace',
      'demo',
      '--json',
    ]);
    expect(result.code).toBe(0);
    const events = result.raw
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as { type?: string; level?: string; meta?: Record<string, unknown> });
    const published = events.find((event) => event.type === 'log' && event.level === 'ok');
    expect(published?.meta?.id).toBe('superutilities');
    expect(published?.meta?.version).toBe('1.0.0');
    expect(published?.meta?.status).toBe('published');
    expect(published?.meta?.namespace).toBe('demo');
  } finally {
    rs.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  }
});

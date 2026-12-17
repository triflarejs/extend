import { expect, test } from 'rstack/test';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

function initProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'extend-dev-'));
  const init = spawnSync(process.execPath, [cli, 'init'], { cwd: dir, encoding: 'utf8' });
  expect(init.status).toBe(0);
  return dir;
}

interface DevHandle {
  child: ReturnType<typeof spawn>;
  state: { stdout: string; stderr: string };
  served: Promise<string>;
}

function startDev(dir: string, port = '0'): DevHandle {
  const child = spawn(process.execPath, [cli, 'dev', '--port', port], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => (state.stdout += chunk));
  child.stderr.on('data', (chunk) => (state.stderr += chunk));
  const served = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`dev never served a URL\n${state.stdout}${state.stderr}`)), 20000);
    const look = () => {
      const match = state.stdout.match(/Preview ready at (http:\/\/\S+?)\/extension\.js/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    };
    child.stdout.on('data', look);
    child.on('close', (code) => {
      clearTimeout(timer);
      reject(new Error(`dev exited with ${code}\n${state.stdout}${state.stderr}`));
    });
  });
  return { child, state, served };
}

function stopDev(dev: DevHandle) {
  return new Promise<void>((resolve) => {
    if (dev.child.exitCode !== null) {
      resolve();
      return;
    }
    dev.child.once('close', () => resolve());
    dev.child.kill('SIGINT');
    setTimeout(() => dev.child.kill('SIGKILL'), 3000).unref();
  });
}

async function waitFor(check: () => boolean | Promise<boolean>, message: string) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise<void>((done) => setTimeout(done, 50));
  }
  throw new Error(message);
}

async function body(url: string) {
  return (await fetch(url)).text();
}

test("dev serves the extension with the headers TurboWarp's server sends", async () => {
  const dir = initProject();
  const dev = startDev(dir);
  try {
    const url = await dev.served;
    const response = await fetch(`${url}/extension.js`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('pragma')).toBe('no-cache');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('access-control-allow-origin')).toBe('*');

    const extension = await response.text();
    expect(extension).toMatch(/class MyExtension \{/);
    expect(extension).toMatch(/Hello TurboWarp!/);

    const index = await fetch(url);
    expect(index.status).toBe(200);
    expect(await index.text()).toMatch(/My Extension/);
    expect((await fetch(`${url}/does-not-exist`)).status).toBe(404);
  } finally {
    await stopDev(dev);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dev rebuilds when an imported handler changes', async () => {
  const dir = initProject();
  const dev = startDev(dir);
  try {
    const url = await dev.served;
    expect(await body(`${url}/extension.js`)).toMatch(/Hello TurboWarp!/);

    writeFileSync(join(dir, 'src/blocks/hello.js'), 'export function hello() {\n  return "Edited.";\n}\n');
    await waitFor(
      async () => (await body(`${url}/extension.js`)).includes('Edited.'),
      `the edit never reached the server\n${dev.state.stdout}${dev.state.stderr}`,
    );
  } finally {
    await stopDev(dev);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dev keeps the last good build through a failure and picks up the fix', async () => {
  const dir = initProject();
  const dev = startDev(dir);
  try {
    const url = await dev.served;
    expect(await body(`${url}/extension.js`)).toMatch(/Hello TurboWarp!/);

    writeFileSync(join(dir, 'src/blocks/hello.js'), 'export function hello( {\n');
    await waitFor(
      () => dev.state.stderr.includes('hit a problem while building'),
      `the failure was never reported\n${dev.state.stdout}${dev.state.stderr}`,
    );
    expect(await body(`${url}/extension.js`)).toMatch(/Hello TurboWarp!/);

    writeFileSync(join(dir, 'src/blocks/hello.js'), 'export function hello() {\n  return "Recovered.";\n}\n');
    await waitFor(
      async () => (await body(`${url}/extension.js`)).includes('Recovered.'),
      `the fix never reached the server\n${dev.state.stdout}${dev.state.stderr}`,
    );
  } finally {
    await stopDev(dev);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dev refuses a port that is already in use', async () => {
  const dir = initProject();
  const busy = createServer(() => {});
  await new Promise<void>((listening) => busy.listen(0, '127.0.0.1', () => listening()));
  try {
    const address = busy.address();
    if (!address || typeof address === 'string') throw new Error('expected an address');
    const port = address.port;
    const result = spawnSync(process.execPath, [cli, 'dev', '--port', String(port)], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/in use/);
  } finally {
    busy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

import { expect, test } from 'rstack/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

function runCli(args: string[], cwd: string) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
}

function tmpProject() {
  const dir = mkdtempSync(join(tmpdir(), 'twext-project-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('init scaffolds a project that builds', () => {
  const { dir, cleanup } = tmpProject();
  try {
    const init = runCli(['init'], dir);
    expect(init.status).toBe(0);
    for (const file of ['extend.yml', 'package.json', 'README.md', 'src/index.js', 'src/blocks/hello.js']) {
      expect(existsSync(join(dir, file))).toBeTruthy();
    }
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      type?: string;
      scripts?: Record<string, string>;
    };
    expect(pkg.type).toBe('module');
    expect(pkg.scripts?.build).toBe('extend build');
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toMatch(/My Extension/);

    const scaffold = readFileSync(join(dir, 'extend.yml'), 'utf8');
    expect(scaffold).toMatch(/color1: "#FFA448"/);
    expect(scaffold).toMatch(/color2: "#E67E22"/);
    expect(scaffold).toMatch(/color3: "#D46C10"/);

    const validate = runCli(['validate'], dir);
    expect(validate.status).toBe(0);
    expect(validate.stdout).toMatch(/1 block validated/);

    const build = runCli(['build'], dir);
    expect(build.status).toBe(0);
    const out = join(dir, 'dist', 'extension.js');
    expect(existsSync(out)).toBeTruthy();
    const code = readFileSync(out, 'utf8');
    expect(code).toMatch(/class MyExtension \{/);
    expect(code).toMatch(/opcode: "hello",/);

    expect(runCli(['init'], dir).status).toBe(1);
    expect(runCli(['init', '-f'], dir).status).toBe(0);
  } finally {
    cleanup();
  }
});

test('init refuses to run when a template parent path is a file', () => {
  const { dir, cleanup } = tmpProject();
  try {
    writeFileSync(join(dir, 'src'), 'not a directory', 'utf8');
    const result = runCli(['init', '-f'], dir);
    expect(result.status).toBe(1);
    expect(result.stderr.replace(/\s+/g, ' ')).toMatch(/not a directory/);
    expect(!existsSync(join(dir, 'extend.yml'))).toBeTruthy();
  } finally {
    cleanup();
  }
});

test('init refuses a target under an existing-file ancestor', () => {
  const { dir, cleanup } = tmpProject();
  try {
    writeFileSync(join(dir, 'sub'), 'not a directory', 'utf8');
    const result = runCli(['init', 'sub/proj'], dir);
    expect(result.status).toBe(1);
    expect(result.stderr.replace(/\s+/g, ' ')).toMatch(/not a directory/);
    expect(!existsSync(join(dir, 'sub', 'proj', 'extend.yml'))).toBeTruthy();
  } finally {
    cleanup();
  }
});

test('validate rejects a broken project and exits nonzero', () => {
  const result = runCli(['validate'], fixture('broken'));
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/Block "nope"/);
});

test('build without a config exits nonzero with a helpful error', () => {
  const { dir, cleanup } = tmpProject();
  try {
    const result = runCli(['build'], dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/couldn.t find your config file/i);
  } finally {
    cleanup();
  }
});

test('validate and build warn about risky patterns without failing', () => {
  const { dir, cleanup } = tmpProject();
  try {
    const out = join(dir, 'risky.js');
    const validate = runCli(['validate'], fixture('risky'));
    expect(validate.status).toBe(0);
    expect(validate.stderr).toMatch(/Compiled output line \d+: Calls fetch\(\) directly/);
    expect(validate.stderr).toMatch(/Compiled output line \d+: Opens a raw XMLHttpRequest/);
    expect(validate.stderr).toMatch(/Compiled output line \d+: References a plaintext http:\/\//);

    const build = runCli(['build', '-o', out], fixture('risky'));
    expect(build.status).toBe(0);
    expect(build.stderr).toMatch(/Calls fetch\(\) directly/);
    expect(existsSync(out)).toBeTruthy();
  } finally {
    cleanup();
  }
});

test("a handler the compiler can't re-print fails validate and build", () => {
  const validate = runCli(['validate'], fixture('generator'));
  expect(validate.status).toBe(1);
  expect(validate.stderr.replace(/\s+/g, ' ')).toMatch(/Could not parse handler function for block "spin"/);

  const { dir, cleanup } = tmpProject();
  try {
    const out = join(dir, 'generator.js');
    const build = runCli(['build', '-o', out], fixture('generator'));
    expect(build.status).toBe(1);
    expect(build.stderr.replace(/\s+/g, ' ')).toMatch(/Could not parse handler function for block "spin"/);
    expect(!existsSync(out)).toBeTruthy();
  } finally {
    cleanup();
  }
});

test('build writes to an explicit -o path', () => {
  const { dir, cleanup } = tmpProject();
  try {
    const out = join(dir, 'bundled.js');
    const result = runCli(['build', '-o', out], fixture('basic'));
    expect(result.status).toBe(0);
    expect(existsSync(out)).toBeTruthy();
    const code = readFileSync(out, 'utf8');
    expect(code).toMatch(/class SuperUtilitiesExtension \{/);
  } finally {
    cleanup();
  }
});

test('running without a command shows help and build builds the extension', () => {
  const { dir, cleanup } = tmpProject();
  try {
    runCli(['init'], dir);
    const help = runCli([], dir);
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/Usage/);
    expect(!existsSync(join(dir, 'dist', 'extension.js'))).toBeTruthy();

    const build = runCli(['build'], dir);
    expect(build.status).toBe(0);
    expect(existsSync(join(dir, 'dist', 'extension.js'))).toBeTruthy();
  } finally {
    cleanup();
  }
});

test('unknown commands fail and --version prints the version', () => {
  const { dir, cleanup } = tmpProject();
  try {
    const unknown = runCli(['frobnicate'], dir);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toMatch(/Unknown command/);
    const version = runCli(['--version'], dir);
    expect(version.status).toBe(0);
  } finally {
    cleanup();
  }
});

test('help and json mode come from libconsole', () => {
  const { dir, cleanup } = tmpProject();
  try {
    const help = runCli(['--help'], dir);
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/Usage/);
    expect(help.stdout).toMatch(/--json/);
    expect(help.stdout).toMatch(/--quiet/);

    runCli(['init'], dir);
    const json = runCli(['validate', '--json'], dir);
    expect(json.status).toBe(0);
    const event = JSON.parse(json.stdout.trim()) as { type?: string; ok?: boolean };
    expect(event.type).toBe('summary');
    expect(event.ok).toBe(true);
  } finally {
    cleanup();
  }
});

test('validation errors show the config file and line', () => {
  const broken = runCli(['validate'], fixture('broken'));
  expect(broken.status).toBe(1);
  expect(broken.stderr).toMatch(/extend\.yml:\d+:\d+/);

  const generator = runCli(['validate'], fixture('generator'));
  expect(generator.status).toBe(1);
  expect(generator.stderr).toMatch(/src\/index\.js:\d+:\d+/);
});

test('validation suggests near matches for opcodes, types, and menus', () => {
  const { dir, cleanup } = tmpProject();
  try {
    writeFileSync(
      join(dir, 'extend.yml'),
      `entryPoint: "src/index.js"
extension:
  id: demo
  name: Demo
  menus:
    COLORS: ["red", "blue"]
blocks:
  - opcode: helo
    blockType: reporter
    text: "hi"
    arguments:
      A:
        type: strng
        menu: COLRS
`,
      'utf8',
    );
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'index.js'), 'export const blocks = { hello() { return "hi"; } };\n', 'utf8');
    const result = runCli(['validate'], dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/did\s+you mean "hello"/);
    expect(result.stderr).toMatch(/did\s+you mean "string"/);
    expect(result.stderr).toMatch(/did\s+you mean "COLORS"/);
  } finally {
    cleanup();
  }
});

test('validate --strict fails when there are warnings', () => {
  const normal = runCli(['validate'], fixture('risky'));
  expect(normal.status).toBe(0);
  const strict = runCli(['validate', '--strict'], fixture('risky'));
  expect(strict.status).toBe(1);
  expect(strict.stderr).toMatch(/E_VALIDATE_STRICT/);
  expect(strict.stderr).toMatch(/Strict mode treats \d+ warnings as errors/);
});

test('open --print prints the extension page link', () => {
  const result = runCli(
    [
      'open',
      '--config',
      fixture('basic/extend.yml'),
      '--api',
      'https://example.com/v1',
      '--namespace',
      'demo',
      '--print',
    ],
    tmpProject().dir,
  );
  expect(result.status).toBe(0);
  expect(result.stdout).toMatch(/https:\/\/example\.com\/@demo\/superutilities/);
});

test('json mode emits one JSON object per line with structured summary meta', () => {
  const validate = runCli(['validate', '--json'], fixture('basic'));
  expect(validate.status).toBe(0);
  const validateEvents = validate.stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { type?: string; meta?: Record<string, unknown> });
  const summary = validateEvents.find((event) => event.type === 'summary');
  expect(typeof summary?.meta?.blocks).toBe('number');

  const { dir, cleanup } = tmpProject();
  try {
    expect(runCli(['init'], dir).status).toBe(0);
    const pack = runCli(['pack', '--dry-run', '--json'], dir);
    expect(pack.status).toBe(0);
    const packEvents = pack.stdout
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as { type?: string; meta?: Record<string, unknown> });
    const packSummary = packEvents.find((event) => event.type === 'summary');
    expect(packSummary?.meta?.dryRun).toBe(true);
    expect(packSummary?.meta?.files).toBe(5);
  } finally {
    cleanup();
  }
});

test('command help lists the new flags and command', () => {
  const { dir, cleanup } = tmpProject();
  try {
    const checks: [string[], RegExp][] = [
      [['publish', '--help'], /--bump/],
      [['validate', '--help'], /--strict/],
      [['doctor', '--help'], /--remote/],
      [['pack', '--help'], /--dry-run/],
      [['open', '--help'], /--print/],
      [[], /open/],
    ];
    for (const [args, pattern] of checks) {
      const result = runCli(args, dir);
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(pattern);
    }
  } finally {
    cleanup();
  }
});

import { expect, test } from 'rstack/test';
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

function runCli(args: string[], cwd: string) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
}

function readFileWithStats(path: string) {
  const fd = openSync(path, 'r');
  try {
    return { content: readFileSync(fd), stats: fstatSync(fd) };
  } finally {
    closeSync(fd);
  }
}

function tmpProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'extend-pack-'));
  const init = runCli(['init'], dir);
  expect(init.status).toBe(0);
  return dir;
}

function clean(...dirs: string[]) {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

function addPackConfig(dir: string, yaml: string) {
  const path = join(dir, 'extend.yml');
  writeFileSync(path, `${readFileSync(path, 'utf8')}\n${yaml}\n`);
}

function entry(entries: Map<string, Buffer>, name: string): Buffer {
  const value = entries.get(name);
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

function readField(buffer: Buffer, start: number, length: number): string {
  let end = start + length;
  while (end > start && (buffer[end - 1] === 0 || buffer[end - 1] === 32)) end -= 1;
  return buffer.subarray(start, end).toString('utf8');
}

// The archive reader walks the ustar headers and reads each file body.
function readZip(path: string): Map<string, Buffer> {
  const buffer = gunzipSync(readFileSync(path));
  const entries = new Map<string, Buffer>();
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const name = readField(buffer, offset, 100);
    if (name === '') break;
    const prefix = readField(buffer, offset + 345, 155);
    const size = parseInt(readField(buffer, offset + 124, 12), 8);
    const dataStart = offset + 512;
    entries.set(prefix ? `${prefix}/${name}` : name, Buffer.from(buffer.subarray(dataStart, dataStart + size)));
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

function names(entries: Map<string, Buffer>): string[] {
  return [...entries.keys()].sort();
}

test('pack archives the config and src by default', () => {
  const dir = tmpProject();
  try {
    const result = runCli(['pack'], dir);
    expect(result.status).toBe(0);
    const output = join(dir, 'dist', 'my-extension.tar.gz');
    expect(existsSync(output)).toBeTruthy();
    const entries = readZip(output);
    expect(names(entries)).toEqual(['README.md', 'extend.yml', 'package.json', 'src/blocks/hello.js', 'src/index.js']);
    expect(entry(entries, 'src/index.js').toString()).toMatch(/export const blocks/);
    expect(entry(entries, 'extend.yml').toString()).toMatch(/entryPoint: "src\/index.js"/);
  } finally {
    clean(dir);
  }
});

test('pack includes configured paths, package.json, and lockfiles', () => {
  const dir = tmpProject();
  try {
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets', 'icon.txt'), 'icon');
    writeFileSync(join(dir, 'README.md'), '# Notes');
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    writeFileSync(join(dir, 'yarn.lock'), '# yarn');
    addPackConfig(dir, 'pack:\n  include:\n    - assets\n    - README.md');
    const output = join(dir, 'share.tar.gz');
    const result = runCli(['pack', '-o', output], dir);
    expect(result.status).toBe(0);
    const entries = readZip(output);
    expect(names(entries)).toEqual([
      'README.md',
      'assets/icon.txt',
      'extend.yml',
      'package-lock.json',
      'package.json',
      'src/blocks/hello.js',
      'src/index.js',
      'yarn.lock',
    ]);
    expect(entry(entries, 'README.md').toString()).toBe('# Notes');
    expect(entry(entries, 'assets/icon.txt').toString()).toBe('icon');
  } finally {
    clean(dir);
  }
});

test('pack skips .git, node_modules, and the archive itself', () => {
  const dir = tmpProject();
  try {
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'config'), 'secret');
    mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;');
    addPackConfig(dir, 'pack:\n  include:\n    - "."\n    - node_modules\n    - .git/config');
    const output = join(dir, 'dist', 'my-extension.tar.gz');
    expect(runCli(['pack'], dir).status).toBe(0);
    const first = readZip(output);
    expect(first.has('src/index.js')).toBeTruthy();
    expect(!first.has('.git/config')).toBeTruthy();
    expect(!first.has('node_modules/dep/index.js')).toBeTruthy();
    expect(!first.has('dist/my-extension.tar.gz')).toBeTruthy();

    const before = readFileSync(output);
    for (const flags of [[], ['--overwrite']]) {
      const rerun = runCli(['pack', ...flags], dir);
      expect(rerun.status).toBe(1);
      expect(rerun.stderr).toMatch(/one of the files being packed/);
      expect(rerun.stderr).not.toMatch(/again with --overwrite/);
      expect(readFileSync(output)).toEqual(before);
    }
  } finally {
    clean(dir);
  }
});

test('pack rejects an included path outside the project', () => {
  const container = mkdtempSync(join(tmpdir(), 'extend-pack-'));
  const dir = join(container, 'project');
  try {
    mkdirSync(dir);
    expect(runCli(['init'], dir).status).toBe(0);
    writeFileSync(join(container, 'outside.txt'), 'outside');
    addPackConfig(dir, 'pack:\n  include:\n    - ../outside.txt');
    const result = runCli(['pack'], dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/outside/);
    expect(!existsSync(join(dir, 'dist', 'my-extension.tar.gz'))).toBeTruthy();
  } finally {
    clean(container);
  }
});

test('pack rejects a symlink that points outside the project', (t) => {
  const container = mkdtempSync(join(tmpdir(), 'extend-pack-'));
  const dir = join(container, 'project');
  try {
    mkdirSync(dir);
    expect(runCli(['init'], dir).status).toBe(0);
    writeFileSync(join(container, 'secret.js'), 'export const secret = true;');
    try {
      symlinkSync(join(container, 'secret.js'), join(dir, 'src', 'linked.js'));
    } catch {
      t.skip();
      return;
    }
    const result = runCli(['pack'], dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/points outside/);
    expect(!existsSync(join(dir, 'dist', 'my-extension.tar.gz'))).toBeTruthy();
  } finally {
    clean(container);
  }
});

test('pack rejects an include reached through a directory symlinked outside', (t) => {
  const container = mkdtempSync(join(tmpdir(), 'extend-pack-'));
  const dir = join(container, 'project');
  try {
    mkdirSync(dir);
    expect(runCli(['init'], dir).status).toBe(0);
    mkdirSync(join(container, 'outside'));
    writeFileSync(join(container, 'outside', 'secret.js'), 'export const secret = true;');
    try {
      symlinkSync(join(container, 'outside'), join(dir, 'linked'), 'dir');
    } catch {
      t.skip();
      return;
    }
    addPackConfig(dir, 'pack:\n  include:\n    - linked/secret.js');
    const result = runCli(['pack'], dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/points outside/);
    expect(!existsSync(join(dir, 'dist', 'my-extension.tar.gz'))).toBeTruthy();
  } finally {
    clean(container);
  }
});

test('pack follows --config and includes an entry point outside src', () => {
  const dir = mkdtempSync(join(tmpdir(), 'extend-pack-'));
  try {
    mkdirSync(join(dir, 'lib'));
    writeFileSync(join(dir, 'lib', 'index.js'), 'export const blocks = {};');
    writeFileSync(join(dir, 'lib', 'helper.js'), 'export const helper = 1;');
    writeFileSync(join(dir, 'custom.yml'), 'name: "Outside Entry"\nentryPoint: "lib/index.js"\n');
    const result = runCli(['pack', '-c', 'custom.yml'], dir);
    expect(result.status).toBe(0);
    const output = join(dir, 'dist', 'outside-entry.tar.gz');
    // Only the entry point itself comes along; lib/helper.js needs pack.include.
    expect(names(readZip(output))).toEqual(['custom.yml', 'lib/index.js']);
  } finally {
    clean(dir);
  }
});

test('pack does not execute the entry point', () => {
  const dir = tmpProject();
  try {
    writeFileSync(
      join(dir, 'src', 'index.js'),
      'import { writeFileSync } from "node:fs";\nwriteFileSync("ran.txt", "");\nexport const blocks = {};\n',
    );
    const result = runCli(['pack'], dir);
    expect(result.status).toBe(0);
    expect(!existsSync(join(dir, 'ran.txt'))).toBeTruthy();
  } finally {
    clean(dir);
  }
});

test('pack skips a symlink that resolves into an excluded directory', (t) => {
  const dir = tmpProject();
  try {
    mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;');
    try {
      symlinkSync(join('..', 'node_modules'), join(dir, 'src', 'deps'), 'dir');
    } catch {
      t.skip();
      return;
    }
    const result = runCli(['pack'], dir);
    expect(result.status).toBe(0);
    const entries = names(readZip(join(dir, 'dist', 'my-extension.tar.gz')));
    expect(entries.includes('src/index.js')).toBeTruthy();
    expect(!entries.some((name) => name.startsWith('src/deps/'))).toBeTruthy();
  } finally {
    clean(dir);
  }
});

test('pack keeps an explicit target a symlink already walked', (t) => {
  const dir = tmpProject();
  try {
    mkdirSync(join(dir, 'shared'));
    writeFileSync(join(dir, 'shared', 'helper.js'), 'export const helper = 1;');
    try {
      symlinkSync(join('shared'), join(dir, 'alias'), 'dir');
    } catch {
      t.skip();
      return;
    }
    addPackConfig(dir, 'pack:\n  include:\n    - alias\n    - shared');
    const result = runCli(['pack'], dir);
    expect(result.status).toBe(0);
    const entries = readZip(join(dir, 'dist', 'my-extension.tar.gz'));
    expect(entries.has('alias/helper.js')).toBeTruthy();
    expect(entries.has('shared/helper.js')).toBeTruthy();
  } finally {
    clean(dir);
  }
});

for (const excluded of ['.git', 'node_modules']) {
  test(`pack skips includes reached through an alias into ${excluded}`, (t) => {
    const dir = tmpProject();
    try {
      mkdirSync(join(dir, excluded, 'nested'), { recursive: true });
      writeFileSync(join(dir, excluded, 'secret.txt'), 'secret');
      writeFileSync(join(dir, excluded, 'nested', 'secret.txt'), 'nested secret');
      try {
        symlinkSync(excluded, join(dir, 'alias'), 'dir');
      } catch {
        t.skip();
        return;
      }
      addPackConfig(dir, 'pack:\n  include:\n    - alias/secret.txt\n    - alias/nested');
      const result = runCli(['pack'], dir);
      expect(result.status).toBe(0);
      expect(names(readZip(join(dir, 'dist', 'my-extension.tar.gz')))).toEqual([
        'README.md',
        'extend.yml',
        'package.json',
        'src/blocks/hello.js',
        'src/index.js',
      ]);
    } finally {
      clean(dir);
    }
  });
}

test('pack overwrites an existing archive only when requested', () => {
  const dir = tmpProject();
  try {
    expect(runCli(['pack'], dir).status).toBe(0);
    const output = join(dir, 'dist', 'my-extension.tar.gz');
    const before = readFileSync(output);
    const result = runCli(['pack'], dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--overwrite/);
    expect(readFileSync(output)).toEqual(before);
    writeFileSync(join(dir, 'src', 'index.js'), 'export const blocks = {};\n');
    const overwritten = runCli(['pack', '--overwrite'], dir);
    expect(overwritten.status).toBe(0);
    expect(entry(readZip(output), 'src/index.js').toString()).toBe('export const blocks = {};\n');
  } finally {
    clean(dir);
  }
});

for (const filename of ['src/index.js', 'extend.yml']) {
  test(`pack refuses to write over ${filename} even with --overwrite`, () => {
    const dir = tmpProject();
    try {
      const source = join(dir, filename);
      const before = readFileSync(source);
      for (const flags of [[], ['--overwrite']]) {
        const result = runCli(['pack', '-o', source, ...flags], dir);
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/one of the files being packed/);
        expect(result.stderr).not.toMatch(/--overwrite/);
        expect(readFileSync(source)).toEqual(before);
      }
    } finally {
      clean(dir);
    }
  });
}

test('pack rejects an output hardlinked to a packed file even with --overwrite', () => {
  const dir = tmpProject();
  try {
    const source = join(dir, 'src', 'index.js');
    const initial = readFileWithStats(source);
    const output = join(dir, 'share.tar.gz');
    linkSync(source, output);
    for (const flags of [[], ['--overwrite']]) {
      const result = runCli(['pack', '--out', output, ...flags], dir);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/one of the files being packed/);
      expect(result.stderr).not.toMatch(/--overwrite/);
      const sourceAfter = readFileWithStats(source);
      const outputAfter = readFileWithStats(output);
      expect(sourceAfter.content).toEqual(initial.content);
      expect(outputAfter.content).toEqual(initial.content);
      for (const after of [sourceAfter, outputAfter]) {
        expect(after.stats.dev).toBe(initial.stats.dev);
        expect(after.stats.ino).toBe(initial.stats.ino);
      }
    }
  } finally {
    clean(dir);
  }
});

for (const type of ['file', 'dir'] as const) {
  test(`pack rejects an output collision through a ${type} symlink`, (t) => {
    const dir = tmpProject();
    try {
      const source = join(dir, 'src', 'index.js');
      const before = readFileSync(source);
      const alias = join(dir, 'alias');
      try {
        symlinkSync(type === 'file' ? source : join(dir, 'src'), alias, type);
      } catch {
        t.skip();
        return;
      }
      const output = type === 'file' ? alias : join(alias, 'index.js');
      for (const flags of [[], ['--overwrite']]) {
        const result = runCli(['pack', '-o', output, ...flags], dir);
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/one of the files being packed/);
        expect(result.stderr).not.toMatch(/--overwrite/);
        expect(readFileSync(source)).toEqual(before);
      }
    } finally {
      clean(dir);
    }
  });
}

test('pack reports an invalid include setting', () => {
  const dir = tmpProject();
  try {
    addPackConfig(dir, 'pack:\n  include: "src"');
    const result = runCli(['pack'], dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/pack\.include/);
    expect(!existsSync(join(dir, 'dist', 'my-extension.tar.gz'))).toBeTruthy();
  } finally {
    clean(dir);
  }
});

test('pack --dry-run lists files and writes nothing', () => {
  const dir = tmpProject();
  try {
    const result = runCli(['pack', '--dry-run'], dir);
    expect(result.status).toBe(0);
    expect(!existsSync(join(dir, 'dist', 'my-extension.tar.gz'))).toBeTruthy();
    expect(result.stdout).toMatch(/extend\.yml/);
    expect(result.stdout).toMatch(/src\/index\.js/);
    expect(result.stdout).toMatch(/package\.json/);
    expect(result.stdout).toMatch(/Total: 5 files/);
    expect(result.stdout).toMatch(/Dry run: nothing was written/);

    expect(runCli(['pack'], dir).status).toBe(0);
    const before = readFileSync(join(dir, 'dist', 'my-extension.tar.gz'));
    const again = runCli(['pack', '--dry-run'], dir);
    expect(again.status).toBe(0);
    expect(readFileSync(join(dir, 'dist', 'my-extension.tar.gz'))).toEqual(before);
  } finally {
    clean(dir);
  }
});

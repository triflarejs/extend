import { expect, test } from 'rstack/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTarGzip } from '../../src/tar.ts';
import type { ArchiveEntry } from '../../src/types.ts';

// The registry unpacks the upload with a real tar implementation, so the check
// here is the same one: hand it to tar and read the files back.
const systemTar = spawnSync('tar', ['--version'], { encoding: 'utf8' });
const hasTar = systemTar.status === 0;

function extract(entries: ArchiveEntry[]) {
  const dir = mkdtempSync(join(tmpdir(), 'extend-tar-'));
  mkdirSync(join(dir, 'out'), { recursive: true });
  writeFileSync(join(dir, 'project.tar.gz'), createTarGzip(entries));
  const result = spawnSync('tar', ['-xzf', join(dir, 'project.tar.gz'), '-C', join(dir, 'out')], {
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  return { dir, out: join(dir, 'out'), result };
}

test('the archive extracts with the files and bytes that went in', (t) => {
  if (!hasTar) {
    t.skip();
    return;
  }
  const entries = [
    { name: 'extend.yml', data: Buffer.from('entryPoint: src/index.js\n'), mtime: new Date() },
    { name: 'src/index.js', data: Buffer.from('export const blocks = {};\n'), mtime: new Date() },
    { name: 'package.json', data: Buffer.from('{ "type": "module" }\n'), mtime: new Date() },
  ];
  const { dir, out } = extract(entries);
  try {
    for (const entry of entries) {
      expect(readFileSync(join(out, entry.name))).toEqual(entry.data);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a path past ustar's 100-byte name field keeps its prefix", (t) => {
  if (!hasTar) {
    t.skip();
    return;
  }
  const name = `src/${'very/nested/'.repeat(12)}block.js`;
  expect(Buffer.byteLength(name) > 100).toBeTruthy();
  const { dir, out } = extract([{ name, data: Buffer.from('export const x = 1;\n'), mtime: new Date() }]);
  try {
    expect(readFileSync(join(out, name))).toEqual(Buffer.from('export const x = 1;\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an entry that is not a multiple of 512 bytes is padded, not truncated', (t) => {
  if (!hasTar) {
    t.skip();
    return;
  }
  const data = Buffer.alloc(700, 7);
  const { dir, out } = extract([{ name: 'src/blob.bin', data, mtime: new Date() }]);
  try {
    expect(readFileSync(join(out, 'src/blob.bin'))).toEqual(data);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

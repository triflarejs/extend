import { gzipSync } from 'node:zlib';
import type { ArchiveEntry } from './types.ts';

const BLOCK = 512;
const FILE_MODE = 0o644;
const USTAR = 'ustar';

function octal(value: number, width: number): string {
  return `${Math.max(0, Math.trunc(value))
    .toString(8)
    .padStart(width - 1, '0')}\0`;
}

function splitName(name: string): { prefix: string; base: string } {
  const full = Buffer.byteLength(name);
  if (full <= 100) return { prefix: '', base: name };

  for (let index = name.length - 1; index > 0; index -= 1) {
    if (name[index] !== '/') continue;
    const prefix = name.slice(0, index);
    const base = name.slice(index + 1);
    if (Buffer.byteLength(base) <= 100 && Buffer.byteLength(prefix) <= 155 && base.length > 0) {
      return { prefix, base };
    }
  }
  throw new Error(`The path "${name}" is too long for a tar archive.`);
}

function header(name: string, size: number, mtime: number, mode: number): Buffer {
  const { prefix, base } = splitName(name);
  const block = Buffer.alloc(BLOCK);

  block.write(base, 0, 100, 'utf8');
  block.write(octal(mode, 8), 100, 'ascii');
  block.write(octal(0, 8), 108, 'ascii');
  block.write(octal(0, 8), 116, 'ascii');
  block.write(octal(size, 12), 124, 'ascii');
  block.write(octal(Math.floor(mtime / 1000), 12), 136, 'ascii');
  block.fill(' ', 148, 156);
  block.write('0', 156, 'ascii');
  block.write(`${USTAR}\0`, 257, 'ascii');
  block.write('00', 263, 'ascii');
  block.write(prefix, 345, 155, 'utf8');

  let checksum = 0;
  for (const byte of block) checksum += byte;
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return block;
}

export function createTar(entries: ArchiveEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const { name, data, mtime, executable } of entries) {
    parts.push(header(name, data.length, mtime.getTime(), executable ? 0o755 : FILE_MODE));
    parts.push(data);
    const remainder = data.length % BLOCK;
    if (remainder !== 0) parts.push(Buffer.alloc(BLOCK - remainder));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

export function createTarGzip(entries: ArchiveEntry[]): Buffer {
  return gzipSync(createTar(entries));
}

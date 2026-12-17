import { closeSync, existsSync, fstatSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { parse } from 'espree';
import { extname, join, relative, resolve, sep } from 'node:path';
import type { SourceLocation } from './types.ts';

const SOURCE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);
const SKIP_DIRECTORIES = new Set(['.git', 'node_modules', 'dist']);

interface SourceFile {
  path: string;
  display: string;
  text: string;
}

export type SourceIndex = SourceFile[];

export function createSourceIndex(root: string, entryFile: string | null): SourceIndex {
  return readSourceFiles(root, entryFile);
}

export interface SourceMatch {
  location: SourceLocation;
  source: string;
}

function readRegularFile(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    if (!fstatSync(fd).isFile()) return undefined;
    return readFileSync(fd, 'utf8');
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function lineColumnAt(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < offset; index += 1) {
    if (text[index] === '\n') {
      line += 1;
      lineStart = index + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

function readSourceFiles(root: string, entryFile: string | null): SourceFile[] {
  const files: SourceFile[] = [];
  const seen = new Set<string>();
  const add = (path: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    try {
      files.push({ path, display: relative(root, path) || path, text: readFileSync(path, 'utf8') });
    } catch {
      // An unreadable source file cannot provide a location.
    }
  };
  if (entryFile && existsSync(entryFile)) add(resolve(entryFile));
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) walk(path);
        continue;
      }
      if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase())) add(path);
    }
  };
  walk(root);
  return files;
}

export function locateFunction(
  fn: unknown,
  root: string,
  entryFile: string | null,
  index?: SourceIndex,
): SourceMatch | undefined {
  if (typeof fn !== 'function') return undefined;
  let text: string;
  try {
    text = fn.toString().trim();
  } catch {
    return undefined;
  }
  if (!text || text.includes('[native code]')) return undefined;
  const files = index ?? readSourceFiles(root, entryFile);
  const lines = text.split('\n');
  for (const file of files) {
    let offset = file.text.indexOf(text);
    let matched = text;
    if (offset === -1 && lines.length > 1) {
      // Indented methods and arrows may carry a different leading indentation.
      const first = lines[0] ?? '';
      const firstTrimmed = first.trim();
      if (firstTrimmed) {
        let searchFrom = 0;
        while (searchFrom < file.text.length) {
          const lineOffset = file.text.indexOf(firstTrimmed, searchFrom);
          if (lineOffset === -1) break;
          const candidate = file.text.slice(lineOffset, lineOffset + text.length);
          if (candidate.trim() === text) {
            offset = lineOffset;
            matched = candidate;
            break;
          }
          searchFrom = lineOffset + 1;
        }
      }
    }
    if (offset === -1) continue;
    const start = lineColumnAt(file.text, offset);
    const end = lineColumnAt(file.text, offset + matched.length);
    return {
      location: {
        file: file.display,
        line: start.line,
        column: start.column,
        endLine: end.line,
        endColumn: end.column,
        length: matched.length,
      },
      source: file.text,
    };
  }
  return undefined;
}

export function locateError(error: unknown, root: string, fallbackFile?: string): SourceMatch | undefined {
  const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack : '';
  const pattern = /(?:\(|at\s+)?((?:file:\/\/)?[^\s():]+\.(?:js|mjs|cjs)):(\d+):(\d+)/g;
  for (const match of stack.matchAll(pattern)) {
    const rawPath = match[1] ?? '';
    const line = Number(match[2]);
    const column = Number(match[3]);
    if (!Number.isInteger(line) || line < 1 || !Number.isInteger(column) || column < 1) continue;
    let path = rawPath;
    if (path.startsWith('file://')) {
      try {
        path = decodeURIComponent(new URL(path).pathname);
      } catch {
        continue;
      }
    }
    if (!path) continue;
    const resolved = resolve(path);
    const rel = relative(root, resolved);
    if (rel.startsWith(`..${sep}`) || rel === '..' || rel === '') {
      if (fallbackFile && resolved !== resolve(fallbackFile)) continue;
    }
    const source = readRegularFile(resolved);
    if (source === undefined) continue;
    return {
      location: { file: relative(root, resolved) || resolved, line, column, length: 1 },
      source,
    };
  }
  if (fallbackFile) {
    const source = readRegularFile(fallbackFile);
    if (source !== undefined) {
      return {
        location: { file: relative(root, fallbackFile) || fallbackFile, line: 1, column: 1, length: 1 },
        source,
      };
    }
  }
  return undefined;
}

export function locateSyntaxError(root: string, entryFile: string | null): SourceMatch | undefined {
  const files = readSourceFiles(root, entryFile);
  for (const file of files) {
    try {
      parse(file.text, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch (error) {
      const details = error as { lineNumber?: unknown; column?: unknown; message?: unknown };
      const line = typeof details.lineNumber === 'number' && details.lineNumber > 0 ? details.lineNumber : 1;
      const column = typeof details.column === 'number' && details.column > 0 ? details.column : 1;
      const message = typeof details.message === 'string' ? details.message : '';
      // Only claim this file when the parser agrees it cannot parse the module.
      if (message.toLowerCase().includes('unexpected') || message.toLowerCase().includes('invalid')) {
        return {
          location: { file: file.display, line, column, length: 1 },
          source: file.text,
        };
      }
    }
  }
  return undefined;
}

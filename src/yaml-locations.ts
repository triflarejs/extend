import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { isMap, isSeq, parseDocument } from 'yaml';
import type { Node as YamlNode, Scalar } from 'yaml';
import type { SourceLocation } from './types.ts';

export type ConfigPath = (string | number)[];

export interface ConfigLocations {
  text: string;
  locate(path: readonly (string | number)[]): SourceLocation | undefined;
}

function pathKey(path: readonly (string | number)[]): string {
  return path.map((part) => String(part)).join('\u0000');
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') starts.push(index + 1);
  }
  return starts;
}

function offsetToLineColumn(starts: number[], offset: number): { line: number; column: number } {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((starts[middle] ?? 0) <= offset) low = middle;
    else high = middle - 1;
  }
  const lineStart = starts[low] ?? 0;
  return { line: low + 1, column: offset - lineStart + 1 };
}

function nodeLocation(
  node: YamlNode | null | undefined,
  file: string,
  text: string,
  starts: number[],
): SourceLocation | undefined {
  const range = node?.range;
  if (!range) return undefined;
  const start = Math.max(0, Math.min(range[0], text.length));
  const end = Math.max(start, Math.min(range[1] ?? start, text.length));
  const { line, column } = offsetToLineColumn(starts, start);
  const endPosition = offsetToLineColumn(starts, end);
  return {
    file,
    line,
    column,
    endLine: endPosition.line,
    endColumn: endPosition.column,
    length: Math.max(1, end - start),
  };
}

function walk(
  node: YamlNode | null | undefined,
  path: ConfigPath,
  locations: Map<string, SourceLocation>,
  file: string,
  text: string,
  starts: number[],
): void {
  if (!node) return;
  if (isMap(node)) {
    for (const pair of node.items) {
      const keyNode = pair.key as Scalar | null;
      const rawKey = keyNode?.value;
      const key =
        typeof rawKey === 'string' || typeof rawKey === 'number' || typeof rawKey === 'boolean' ? String(rawKey) : '';
      const childPath = [...path, key];
      const target = pair.value ?? pair.key;
      const location = nodeLocation(target as YamlNode | null, file, text, starts);
      if (location) locations.set(pathKey(childPath), location);
      walk(pair.value as YamlNode | null, childPath, locations, file, text, starts);
    }
    return;
  }
  if (isSeq(node)) {
    node.items.forEach((item, index) => {
      const childPath = [...path, index];
      const location = nodeLocation(item as YamlNode | null, file, text, starts);
      if (location) locations.set(pathKey(childPath), location);
      walk(item as YamlNode | null, childPath, locations, file, text, starts);
    });
  }
}

export function loadConfigLocations(configPath: string, root: string): ConfigLocations {
  let text = '';
  try {
    text = readFileSync(configPath, 'utf8');
  } catch {
    return { text, locate: () => undefined };
  }
  const file = relative(root, configPath) || configPath;
  const locations = new Map<string, SourceLocation>();
  try {
    const document = parseDocument(text);
    const starts = lineStarts(text);
    walk(document.contents, [], locations, file, text, starts);
  } catch {
    // A YAML syntax error is reported by the YAML parser itself; no lookup is needed.
  }
  return {
    text,
    locate: (path) => locations.get(pathKey(path)),
  };
}

export function locateConfigPath(configPath: string, root: string, path: ConfigPath): SourceLocation | undefined {
  return loadConfigLocations(configPath, root).locate(path);
}

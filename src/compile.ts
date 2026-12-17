import type { ExtendProduct, ExtensionConfig, Project, ProjectConfig, ProjectModule } from './types.ts';
import { parseFunctionSource } from './function-source.ts';
import { LocatedError } from './issues.ts';
import { locateFunction } from './locate-source.ts';
import { topLevelDeclarations } from './free-vars.ts';
import { resolve } from 'node:path';

export const BLOCK_TYPES: Record<string, string> = {
  command: 'Scratch.BlockType.COMMAND',
  reporter: 'Scratch.BlockType.REPORTER',
  boolean: 'Scratch.BlockType.BOOLEAN',
  hat: 'Scratch.BlockType.HAT',
  event: 'Scratch.BlockType.EVENT',
  loop: 'Scratch.BlockType.LOOP',
  cond: 'Scratch.BlockType.CONDITIONAL',
  cblock: 'Scratch.BlockType.CONDITIONAL',
  button: 'Scratch.BlockType.BUTTON',
  label: 'Scratch.BlockType.LABEL',
};

export const ARGUMENT_TYPES: Record<string, string> = {
  string: 'Scratch.ArgumentType.STRING',
  text: 'Scratch.ArgumentType.STRING',
  number: 'Scratch.ArgumentType.NUMBER',
  boolean: 'Scratch.ArgumentType.BOOLEAN',
  angle: 'Scratch.ArgumentType.ANGLE',
  color: 'Scratch.ArgumentType.COLOR',
  matrix: 'Scratch.ArgumentType.MATRIX',
  note: 'Scratch.ArgumentType.NOTE',
  image: 'Scratch.ArgumentType.IMAGE',
  costume: 'Scratch.ArgumentType.COSTUME',
  sound: 'Scratch.ArgumentType.SOUND',
};

const INFO_PASSTHROUGH = ['docsURI', 'menuIconURI', 'blockIconURI'];

const BLOCK_PASSTHROUGH = [
  'hideFromPalette',
  'blockIconURI',
  'filter',
  'isDynamic',
  'isTerminal',
  'disableMonitor',
  'isEdgeActivated',
  'shouldRestartExistingThreads',
  'branchCount',
];

const ARGUMENT_PASSTHROUGH = ['dataURI', 'flipRTL'];

const UNSANDBOXED_ERROR = 'This extension must run unsandboxed!';

export const EXTENSION_KEYS: Set<string> = new Set([
  'id',
  'name',
  'className',
  'color1',
  'color2',
  'color3',
  'isUnsandboxed',
  'menus',
  ...INFO_PASSTHROUGH,
]);

export const BLOCK_KEYS: Set<string> = new Set([
  'opcode',
  'func',
  'blockType',
  'text',
  'arguments',
  ...BLOCK_PASSTHROUGH,
]);

export const LABEL_BLOCK_KEYS: Set<string> = new Set(['blockType', 'text']);

export const BUTTON_BLOCK_KEYS: Set<string> = new Set(['blockType', 'text', 'filter', 'func']);

export const ARGUMENT_KEYS: Set<string> = new Set(['type', 'defaultValue', 'menu', ...ARGUMENT_PASSTHROUGH]);

export const MENU_KEYS: Set<string> = new Set(['items', 'acceptReporters']);

const INDENT = '  ';

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function validIdentifier(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(name);
}

function methodName(name: string): string {
  return validIdentifier(name) ? name : JSON.stringify(name);
}

const ENUM_MARKER = Symbol('enum');

interface EnumCode {
  [ENUM_MARKER]: string;
}

function enumCode(value: string): EnumCode {
  return { [ENUM_MARKER]: value };
}

function isEnumCode(value: unknown): value is EnumCode {
  return typeof value === 'object' && value !== null && ENUM_MARKER in value;
}

function renderScalar(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'function') return JSON.stringify(value.name || 'function');
  if (typeof value === 'symbol' || typeof value === 'bigint') return JSON.stringify(String(value));
  return JSON.stringify(value) ?? 'null';
}

function emitKey(key: string, value: unknown, level: number): string[] {
  const name = validIdentifier(key) ? key : JSON.stringify(key);
  const pad = INDENT.repeat(level);
  if (isEnumCode(value)) {
    return [`${pad}${name}: ${value[ENUM_MARKER]},`];
  }
  if (value === null || typeof value !== 'object') {
    return [`${pad}${name}: ${renderScalar(value)},`];
  }
  if (Array.isArray(value)) {
    const lines = [`${pad}${name}: [`];
    for (const item of value as unknown[]) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        lines.push(...emitObject(item, level + 1));
      } else {
        lines.push(`${pad}${INDENT}${renderScalar(item)},`);
      }
    }
    lines.push(`${pad}],`);
    return lines;
  }
  const lines = [`${pad}${name}: {`];
  for (const [innerKey, innerValue] of Object.entries(value)) {
    lines.push(...emitKey(innerKey, innerValue, level + 1));
  }
  lines.push(`${pad}},`);
  return lines;
}

function emitFields(object: object, level: number): string[] {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(object)) {
    lines.push(...emitKey(key, value, level));
  }
  return lines;
}

function emitObject(object: object, level: number): string[] {
  return [INDENT.repeat(level) + '{', ...emitFields(object, level + 1), INDENT.repeat(level) + '},'];
}

export function resolveSetup(setup: unknown): string {
  if (setup === null || setup === undefined) return '';
  if (typeof setup === 'string') return setup;
  if (typeof setup === 'function') {
    const parsed = parseFunctionSource(setup.toString());
    if (!parsed) throw new Error('Could not parse setup function');
    return parsed.expressionBody ? `;(${parsed.body});` : parsed.body;
  }
  if (Array.isArray(setup)) return setup.map(resolveSetup).join('\n');
  throw new TypeError('"setup" export must be a string, function, or array of strings');
}

function markStringContentLines(text: string): boolean[] {
  const lines = text.split('\n');
  const content: boolean[] = new Array<boolean>(lines.length).fill(false);
  let state = 'code';
  let prev = 'code';
  let quote = '';
  let braceDepth = 0;
  const templates: { state: string; braceDepth: number }[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (state === 'template' || state === 'comment' || state === 'string') {
      content[i] = true;
    }
    const line = lines[i] ?? '';
    let j = 0;
    while (j < line.length) {
      const c = line[j];
      const next = line[j + 1];
      if (state === 'code' || state === 'expr') {
        if (c === '/' && next === '/') {
          j = line.length;
        } else if (c === '/' && next === '*') {
          prev = state;
          state = 'comment';
          j += 2;
        } else if (c === '"' || c === "'") {
          prev = state;
          quote = c;
          state = 'string';
          j += 1;
        } else if (c === '`') {
          templates.push({ state, braceDepth });
          state = 'template';
          j += 1;
        } else if (state === 'expr' && c === '{') {
          braceDepth += 1;
          j += 1;
        } else if (state === 'expr' && c === '}') {
          braceDepth -= 1;
          if (braceDepth === 0) state = 'template';
          j += 1;
        } else {
          j += 1;
        }
        continue;
      }
      if (state === 'string') {
        if (c === '\\') {
          j += 2;
        } else if (c === quote) {
          state = prev;
          j += 1;
        } else {
          j += 1;
        }
        continue;
      }
      if (state === 'comment') {
        if (c === '*' && next === '/') {
          state = prev;
          j += 2;
        } else {
          j += 1;
        }
        continue;
      }
      if (c === '\\') {
        j += 2;
      } else if (c === '`') {
        const outer = templates.pop();
        state = outer?.state ?? 'code';
        braceDepth = outer?.braceDepth ?? 0;
        j += 1;
      } else if (c === '$' && next === '{') {
        state = 'expr';
        braceDepth = 1;
        j += 2;
      } else {
        j += 1;
      }
    }
  }

  return content;
}

function dedent(text: string): string {
  const lines = text.split('\n');
  const content = markStringContentLines(text);
  const indents: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (content[i]) continue;
    const line = lines[i] ?? '';
    if (line.trim() === '') continue;
    const match = /^\s*/.exec(line);
    indents.push(match ? match[0].length : 0);
  }
  const min = indents.length ? Math.min(...indents) : 0;
  return lines.map((line, i) => (content[i] ? line : line.slice(min))).join('\n');
}

function indentCode(text: string, level: number): string {
  const pad = INDENT.repeat(level);
  const content = markStringContentLines(text);
  return text
    .split('\n')
    .map((line, i) => (content[i] ? line : pad + line))
    .join('\n');
}

export function pascalCase(text: string): string {
  return String(text)
    .replace(/[^A-Za-z0-9]+(.)/g, (_match, char: string) => char.toUpperCase())
    .replace(/^[a-z]/, (char) => char.toUpperCase());
}

function copyPassthrough(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  for (const key of keys) {
    if (source[key] !== undefined) target[key] = source[key];
  }
  return target;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function buildBlock(input: unknown): unknown {
  if (typeof input === 'string') return input;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`Unknown blockType "undefined" for block "undefined"`);
  }
  const block = input as Record<string, unknown>;
  const blockType = block.blockType;
  const blockTypeText =
    typeof blockType === 'string'
      ? blockType
      : typeof blockType === 'number' || typeof blockType === 'boolean'
        ? String(blockType)
        : '';
  const type =
    block.blockType == null
      ? BLOCK_TYPES.reporter
      : hasOwn(BLOCK_TYPES, blockTypeText)
        ? BLOCK_TYPES[blockTypeText]
        : undefined;
  const opcodeText =
    typeof block.opcode === 'string'
      ? block.opcode
      : typeof block.opcode === 'number' || typeof block.opcode === 'boolean'
        ? String(block.opcode)
        : '';
  if (!type) throw new Error(`Unknown blockType "${blockTypeText}" for block "${opcodeText}"`);
  if (type === BLOCK_TYPES.label) {
    return { blockType: enumCode(type), text: block.text ?? '' };
  }
  if (type === BLOCK_TYPES.button) {
    const button: Record<string, unknown> = { blockType: enumCode(type), text: block.text ?? '' };
    copyPassthrough(button, block, ['func', 'filter']);
    return button;
  }
  const out: Record<string, unknown> = {
    opcode: block.opcode,
    blockType: enumCode(type),
    text: block.text ?? block.opcode,
  };
  copyPassthrough(out, block, ['func', ...BLOCK_PASSTHROUGH]);
  if (block.arguments !== null && typeof block.arguments === 'object') {
    const argumentsObject = block.arguments as Record<string, unknown>;
    const argumentNames = Object.keys(argumentsObject);
    if (argumentNames.length > 0) {
      out.arguments = {};
      for (const name of argumentNames) {
        (out.arguments as Record<string, unknown>)[name] = buildArgument(argumentsObject[name]);
      }
    }
  }
  return out;
}

function buildArgument(input: unknown): Record<string, unknown> {
  const argument = asRecord(input);
  const type =
    typeof argument.type === 'string' && hasOwn(ARGUMENT_TYPES, argument.type)
      ? ARGUMENT_TYPES[argument.type]
      : ARGUMENT_TYPES.string;
  const out: Record<string, unknown> = { type: enumCode(type as string) };
  if (argument.defaultValue !== undefined) out.defaultValue = argument.defaultValue;
  if (argument.menu !== undefined) out.menu = argument.menu;
  copyPassthrough(out, argument, ARGUMENT_PASSTHROUGH);
  return out;
}

function buildMenus(menus: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, rawMenu] of Object.entries(asRecord(menus))) {
    if (typeof rawMenu === 'string') {
      out[name] = { items: rawMenu };
      continue;
    }
    if (Array.isArray(rawMenu)) {
      out[name] = { items: rawMenu };
      continue;
    }
    const menu = asRecord(rawMenu);
    const built: Record<string, unknown> = { items: menu.items ?? [] };
    if (menu.acceptReporters !== undefined) {
      built.acceptReporters = menu.acceptReporters;
    }
    out[name] = built;
  }
  return out;
}

interface RenderableFunction {
  toString(): string;
}

function renderMethod(
  name: string,
  handler: RenderableFunction,
  descriptor: string,
  root: string,
  entryFile: string | null,
  className: string,
): string {
  const parsed = parseFunctionSource(handler.toString());
  if (!parsed) {
    const match = locateFunction(handler, root, entryFile);
    throw new LocatedError(
      `Could not parse handler function for ${descriptor}`,
      match ? { location: match.location, source: match.source } : {},
    );
  }
  const head = `    ${parsed.async ? 'async ' : ''}${methodName(name)}(${parsed.params}) {`;
  const source = parsed.expressionBody ? `return ${parsed.body};` : parsed.body;
  const body = dedent(source).trim();
  const binding = parsed.selfBinding
    ? `${INDENT.repeat(3)}const ${parsed.selfBinding} = ${className}.prototype[${JSON.stringify(name)}];`
    : null;
  if (!body) return `${head}\n${binding ? `${binding}\n` : ''}    }`;
  const lines = [head];
  if (binding) lines.push(binding);
  lines.push(indentCode(body, 3), '    }');
  return lines.join('\n');
}

function collectMethods(
  config: ProjectConfig,
  mod: ProjectModule,
): Map<string, { fn: RenderableFunction; descriptor: string }> {
  const methods = new Map<string, { fn: RenderableFunction; descriptor: string }>();
  for (const [name, fn] of Object.entries(mod.methods ?? {})) {
    if (typeof fn === 'function') methods.set(name, { fn, descriptor: `method "${name}"` });
  }
  if (!Array.isArray(config.blocks)) return methods;
  for (const block of config.blocks) {
    if (typeof block !== 'object' || block === null) continue;
    if (block.blockType === 'label') continue;
    if (typeof block.opcode !== 'string') continue;
    const fn = mod.blocks[block.opcode];
    if (typeof fn !== 'function') continue;
    const name = block.func ?? block.opcode;
    if (!methods.has(name)) methods.set(name, { fn, descriptor: `block "${block.opcode}"` });
  }
  return methods;
}

export function emittedMethodNames(config: ProjectConfig, mod: ProjectModule): Set<string> {
  return new Set(collectMethods(config, mod).keys());
}

export function extensionClassName(ext: ExtensionConfig): string {
  const derived = pascalCase(ext.id || 'Extension') + 'Extension';
  const rawClassName = ext.className || derived;
  return validIdentifier(rawClassName) ? rawClassName : `_${pascalCase(rawClassName)}`;
}

export function compileExtension(project: Project, product: ExtendProduct): string {
  const { config, module: mod } = project;
  const ext = config.extension ?? {};
  const fallback = product.branding.colors?.primary;
  const fallbackColor = typeof fallback === 'string' ? fallback : (product.manifest.theme.accent ?? '#E8590C');
  const className = extensionClassName(ext);

  const info: Record<string, unknown> = {
    id: ext.id,
    name: ext.name ?? config.name ?? ext.id,
    color1: ext.color1 ?? fallbackColor,
    ...(ext.color2 !== undefined && { color2: ext.color2 }),
    ...(ext.color3 !== undefined && { color3: ext.color3 }),
    ...(ext.menus !== undefined && { menus: buildMenus(ext.menus) }),
    ...copyPassthrough({}, ext, INFO_PASSTHROUGH),
    blocks: (config.blocks ?? []).map(buildBlock),
  };

  const entryFile =
    typeof config.entryPoint === 'string' && config.entryPoint ? resolve(project.root, config.entryPoint) : null;
  let rawSetup: string;
  try {
    rawSetup = resolveSetup(mod.setup);
  } catch (error) {
    const match = typeof mod.setup === 'function' ? locateFunction(mod.setup, project.root, entryFile) : undefined;
    throw new LocatedError(
      error instanceof Error ? error.message : String(error),
      match ? { location: match.location, source: match.source } : {},
    );
  }
  const setup = dedent(rawSetup.trim());
  const setupDeclarations = setup ? topLevelDeclarations(setup) : new Set<string>();
  if (setupDeclarations.has('Scratch')) {
    throw new Error('The setup code declares "Scratch", which conflicts with the extension wrapper.');
  }
  if (className === 'Scratch') {
    throw new Error('extension.className "Scratch" conflicts with the extension wrapper.');
  }
  if (setupDeclarations.has(className)) {
    throw new Error(`extension.className "${className}" conflicts with a declaration in setup.`);
  }
  const lines = ['(function (Scratch) {', '  "use strict";'];
  if (ext.isUnsandboxed) {
    lines.push(
      '',
      '  if (!Scratch.extensions.unsandboxed) {',
      `    throw new Error(${JSON.stringify(UNSANDBOXED_ERROR)});`,
      '  }',
    );
  }
  if (setup) lines.push('', indentCode(setup, 1));
  lines.push('', `  class ${className} {`, '    getInfo() {', '      return {');
  lines.push(...emitFields(info, 4));
  lines.push('      };', '    }');
  const methods = [...collectMethods(config, mod)]
    .map(([name, { fn, descriptor }]) => renderMethod(name, fn, descriptor, project.root, entryFile, className))
    .join('\n\n');
  lines.push('', methods, '  }', '', `  Scratch.extensions.register(new ${className}());`, '})(Scratch);');
  return lines.join('\n') + '\n';
}

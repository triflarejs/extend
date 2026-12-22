/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
import { expect, test } from 'rstack/test';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import vm from 'node:vm';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { loadExtendProduct } from '../../src/product.ts';
import { loadProject } from '../../src/project.ts';
import { compileExtension, pascalCase } from '../../src/compile.ts';
import { validateProject } from '../../src/validate.ts';

const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

interface FakeExtension {
  getInfo(): { id: string; name: string; blocks: Array<Record<string, any>>; [key: string]: any };
  [key: string]: any;
}
const testGlobal = globalThis as unknown as {
  Scratch: {
    BlockType: Record<string, string>;
    ArgumentType: Record<string, string>;
    extensions: { unsandboxed?: boolean | undefined; register(ext: FakeExtension): void };
    setupRan?: boolean;
  };
  __registered: FakeExtension | undefined;
};

function captureConsoleLog<T>(run: () => T): { result: T; calls: unknown[][] } {
  const original = console.log;
  const calls: unknown[][] = [];
  console.log = (...args: unknown[]) => {
    calls.push(args);
  };
  try {
    return { result: run(), calls };
  } finally {
    console.log = original;
  }
}

function executeExtension(code: string, { unsandboxed }: { unsandboxed?: boolean } = {}) {
  testGlobal.Scratch = {
    BlockType: {
      COMMAND: 'command',
      REPORTER: 'reporter',
      BOOLEAN: 'boolean',
      HAT: 'hat',
      EVENT: 'event',
      LOOP: 'loop',
      CONDITIONAL: 'conditional',
      BUTTON: 'button',
      LABEL: 'label',
    },
    ArgumentType: {
      STRING: 'string',
      NUMBER: 'number',
      BOOLEAN: 'boolean',
      ANGLE: 'angle',
      COLOR: 'color',
      MATRIX: 'matrix',
      NOTE: 'note',
      IMAGE: 'image',
      COSTUME: 'costume',
      SOUND: 'sound',
    },
    extensions: {
      unsandboxed,
      register(ext) {
        testGlobal.__registered = ext;
      },
    },
  };
  testGlobal.__registered = undefined;
  vm.runInThisContext(code, { filename: 'extension.js' });
  const registered = Reflect.get(testGlobal, '__registered') as FakeExtension | undefined;
  if (!registered) throw new Error('extension was not registered');
  return registered;
}

test('compiles the basic fixture into the expected IIFE shape', async () => {
  const product = await loadExtendProduct();
  const configPath = join(fixture('basic'), 'extend.yml');
  const project = await loadProject(configPath);
  const code = compileExtension(project, product);

  expect(code).toMatch(/^\(function \(Scratch\) \{\n/);
  expect(code).toMatch(/\}\)\(Scratch\);\n$/);
  expect(code).toMatch(/"use strict";/);
  expect(code).toMatch(/const prefix = "\[Super Utilities\]:";/);
  expect(code).toMatch(/class SuperUtilitiesExtension \{/);
  expect(code).toMatch(/Scratch\.extensions\.register\(new SuperUtilitiesExtension\(\)\);/);

  expect(code).toMatch(/opcode: "logMessage",/);
  expect(code).toMatch(/blockType: Scratch\.BlockType\.COMMAND,/);
  expect(code).toMatch(/text: "log \[MESSAGE\] to console",/);
  expect(code).toMatch(/type: Scratch\.ArgumentType\.STRING,/);
  expect(code).toMatch(/defaultValue: "Hello TurboWarp!",/);
  expect(code).toMatch(/defaultValue: 4,/);

  expect(code).toMatch(/logMessage\(args, util\) \{/);
  expect(code).toMatch(/console\.log\(prefix, args\.MESSAGE\);/);
  expect(code).toMatch(/square\(\{ VALUE \}\)/);
  expect(code).toMatch(/const loud = \(text\) => `\$\{text\}!`;/);

  expect(code).toMatch(/blockType: Scratch\.BlockType\.LABEL,/);
  expect(code).toMatch(/text: "Custom Utilities",/);
  expect(code).not.toMatch(/opcode: (null|undefined),/);
});

test('compiled extension runs and behaves like a real extension', async () => {
  const product = await loadExtendProduct();
  const project = await loadProject(join(fixture('basic'), 'extend.yml'));
  const code = compileExtension(project, product);

  const extension = executeExtension(code);
  const info = extension.getInfo();
  expect(info.id).toBe('superutilities');
  expect(info.name).toBe('Super Utilities');
  expect(info.color1).toBe('#FF4D4D');
  expect(info.blocks.length).toBe(4);
  expect(info.blocks[0]!.opcode).toBe('logMessage');
  expect(info.blocks[0]!.blockType).toBe('command');
  expect(info.blocks[0]!.arguments.MESSAGE.type).toBe('string');
  expect(info.blocks[0]!.arguments.MESSAGE.defaultValue).toBe('Hello TurboWarp!');
  expect(info.blocks[1]!.arguments.VALUE.type).toBe('number');
  expect(info.blocks[3]!.blockType).toBe('label');
  expect(info.blocks[3]!.opcode).toBe(undefined);
  expect(info.blocks[3]!.text).toBe('Custom Utilities');

  expect(extension.square({ VALUE: 5 })).toBe(25);
  expect(extension.shout({ THING: 'wow' })).toBe('wow!');
  const logged = captureConsoleLog(() => {
    extension.logMessage({ MESSAGE: 'hi' });
  });
  expect(logged.calls).toEqual([['[Super Utilities]:', 'hi']]);
});

test('getInfo injects null; omitted topics', async () => {
  const product = await loadExtendProduct();
  const project = await loadProject(join(fixture('basic'), 'extend.yml'));
  const code = compileExtension(project, product);
  expect(code).not.toMatch(/undefined/);
});

test('uses the primary brand color when color1 is missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'twext-color-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(
      join(dir, 'extend.yml'),
      `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: colorDemo
  name: "Color Demo"
blocks:
  - opcode: ping
    blockType: reporter
    text: "ping"
`,
      'utf8',
    );
    writeFileSync(join(dir, 'src', 'index.js'), 'export const blocks = { ping() { return "pong"; } };\n', 'utf8');

    const product = await loadExtendProduct();
    const project = await loadProject(join(dir, 'extend.yml'));
    const info = executeExtension(compileExtension(project, product)).getInfo();
    expect(info.color1).toBe(product.branding.colors?.primary);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('omits color2 and color3 when only color1 is set', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'twext-color-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(
      join(dir, 'extend.yml'),
      `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: colorDemo
  name: "Color Demo"
  color1: "#FF0000"
blocks:
  - opcode: ping
    blockType: reporter
    text: "ping"
`,
      'utf8',
    );
    writeFileSync(join(dir, 'src', 'index.js'), 'export const blocks = { ping() { return "pong"; } };\n', 'utf8');

    const project = await loadProject(join(dir, 'extend.yml'));
    const code = compileExtension(project, await loadExtendProduct());
    expect(code).not.toMatch(/color2|color3/);
    const info = executeExtension(code).getInfo();
    expect(info.color1).toBe('#FF0000');
    expect(info.color2).toBe(undefined);
    expect(info.color3).toBe(undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('expression-bodied setup arrows do not early-return from the IIFE', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'twext-setup-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(
      join(dir, 'extend.yml'),
      `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: setupDemo
  name: "Setup Demo"
blocks:
  - opcode: ping
    blockType: reporter
    text: "ping"
`,
      'utf8',
    );
    writeFileSync(
      join(dir, 'src', 'index.js'),
      'export const blocks = { ping() { return "pong"; } };\nexport const setup = () => console.log("setup ran");\n',
      'utf8',
    );

    const project = await loadProject(join(dir, 'extend.yml'));
    const code = compileExtension(project, await loadExtendProduct());
    expect(code).not.toMatch(/\n {2}return console\.log/);
    const captured = captureConsoleLog(() => executeExtension(code).getInfo());
    expect(captured.result.id).toBe('setupDemo');
    expect(captured.calls).toEqual([['setup ran']]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dedent leaves whitespace inside template literals intact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'twext-dedent-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(
      join(dir, 'extend.yml'),
      `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: dedentDemo
  name: "Dedent Demo"
blocks:
  - opcode: block
    blockType: reporter
    text: "block"
`,
      'utf8',
    );
    writeFileSync(
      join(dir, 'src', 'index.js'),
      'export const blocks = { block() { return `a\n    b\n  c`; } };\n',
      'utf8',
    );

    const project = await loadProject(join(dir, 'extend.yml'));
    const code = compileExtension(project, await loadExtendProduct());
    const extension = executeExtension(code);
    expect(extension.block({})).toBe('a\n    b\n  c');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validate rejects reserved opcodes and non-string text', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: "123"
blocks:
  - opcode: getInfo
    blockType: reporter
    text: 0
  - opcode: constructor
    blockType: reporter
    text: "c"
`,
    'export const blocks = {}\n',
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('Opcode "getInfo"'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Opcode "constructor"'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('text must be a string'))).toBeTruthy();
});

test('backslash-continued strings keep their whitespace through indentCode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'twext-strcont-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(
      join(dir, 'extend.yml'),
      `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: strContDemo
  name: "Str Cont"
blocks:
  - opcode: block
    blockType: reporter
    text: "block"
`,
      'utf8',
    );
    writeFileSync(
      join(dir, 'src', 'index.js'),
      'export const blocks = { block() { return "a\\\n    b"; } };\n',
      'utf8',
    );

    const project = await loadProject(join(dir, 'extend.yml'));
    const code = compileExtension(project, await loadExtendProduct());
    expect(executeExtension(code).block({})).toBe('a    b');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pascalCase capitalizes the first character', () => {
  expect(pascalCase('super-utilities')).toBe('SuperUtilities');
  expect(pascalCase('hello world')).toBe('HelloWorld');
  expect(pascalCase('123-tools')).toBe('123Tools');
});

test('compile sanitizes class names derived from numeric-like ids', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'twext-classname-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(
      join(dir, 'extend.yml'),
      `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: "123-tools"
blocks:
  - opcode: ping
    blockType: reporter
    text: "ping"
`,
      'utf8',
    );
    writeFileSync(join(dir, 'src', 'index.js'), 'export const blocks = { ping() { return "pong"; } };\n', 'utf8');

    const project = await loadProject(join(dir, 'extend.yml'));
    const code = compileExtension(project, await loadExtendProduct());
    expect(code).toMatch(/class _123ToolsExtension \{/);
    expect(() => executeExtension(code)).not.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validate derives a valid class name for numeric-like ids', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: "123tools"
blocks:
  - opcode: ping
    blockType: reporter
    text: "ping"
`,
    'export const blocks = { ping() { return "pong"; } };\n',
  );
  expect(result.ok).toBe(true);
});

async function validateTempProject(yml: string, index: string) {
  const dir = mkdtempSync(join(tmpdir(), 'twext-validate-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'extend.yml'), yml, 'utf8');
    writeFileSync(join(dir, 'src', 'index.js'), index, 'utf8');
    return await validateProject(join(dir, 'extend.yml'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('validate accepts the basic fixture', async () => {
  const result = await validateProject(join(fixture('basic'), 'extend.yml'));
  expect(result.ok).toBe(true);
  expect(result.errors.length).toBe(0);
});

test('validate accepts marketplace metadata and keeps it out of compiled code', async () => {
  const yml = `name: "meta-probe"
version: "1.0.0"
license: "MIT"
changelog: "Adds one block."
category: "game"
tags: ["metatag"]
targets: ["turbowarp"]
entryPoint: "src/index.js"
extension:
  id: "metaprobe"
  name: "Meta Probe"
  className: "MetaProbeExtension"
blocks:
  - opcode: hello
    blockType: command
    text: "hello"
`;
  const index = 'export const blocks = { hello() {} };\n';
  const result = await validateTempProject(yml, index);
  expect(result.ok).toBe(true);
  expect(result.warnings.some((warning) => warning.includes('targets is missing'))).toBe(false);

  const dir = mkdtempSync(join(tmpdir(), 'twext-meta-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'extend.yml'), yml, 'utf8');
    writeFileSync(join(dir, 'src', 'index.js'), index, 'utf8');
    const project = await loadProject(join(dir, 'extend.yml'));
    const code = compileExtension(project, await loadExtendProduct());
    expect(code).not.toContain('metatag');
    expect(code).not.toContain('"game"');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validate warns when targets is missing and rejects invalid metadata', async () => {
  const base = `name: "meta-probe"
version: "1.0.0"
license: "MIT"
entryPoint: "src/index.js"
extension:
  id: "metaprobe"
  name: "Meta Probe"
  className: "MetaProbeExtension"
blocks:
  - opcode: hello
    blockType: command
    text: "hello"
`;
  const index = 'export const blocks = { hello() {} };\n';
  const missing = await validateTempProject(base, index);
  expect(missing.ok).toBe(true);
  expect(missing.warnings.some((warning) => warning.includes('targets is missing'))).toBe(true);

  const invalid = await validateTempProject(base.replace('license: "MIT"', 'license: "MIT"\ntags: ["Bad Tag"]'), index);
  expect(invalid.ok).toBe(false);
  expect(invalid.errors.some((error) => error.includes('"tags"'))).toBe(true);
});

test('validate rejects missing handlers and unknown types', async () => {
  const result = await validateProject(join(fixture('broken'), 'extend.yml'));
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('Block "nope"'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('unknown blockType "imagetype"'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('unknown type "imaginary"'))).toBeTruthy();
});

test('validate rejects handlers that reference undefined module-scope names', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: refDemo
  name: "Ref Demo"
blocks:
  - opcode: hello
    blockType: reporter
    text: "hello"
`,
    `export const blocks = { hello() { return MISSING_HELPER(); } };\n`,
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('Handler "hello" references "MISSING_HELPER"'))).toBeTruthy();
});

test('validate accepts handlers that reference setup names and globals', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: refok
  name: "Ref OK"
blocks:
  - opcode: hello
    blockType: reporter
    text: "hello"
`,
    `export const blocks = { hello() { return COMPUTED + Math.random(); } };
export const setup = \`
  const COMPUTED = 40;
\`;
`,
  );
  expect(result.ok).toBe(true);
});

test('validate rejects non-mapping entries and arguments and inherited type names', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: shapeDemo
  name: "Shape Demo"
blocks:
  - blockType: label
    text: "group"
  - null
  - opcode: bad
    blockType: reporter
    text: "x"
    arguments: []
  - opcode: weird
    blockType: constructor
    text: "y"
    arguments:
      A:
        type: toString
`,
    `export const blocks = { bad() { return 1; }, weird() { return 2; } };\n`,
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('Each blocks entry must be a mapping'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('unknown blockType "constructor"'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('arguments must be a mapping'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('unknown type "toString"'))).toBeTruthy();
});

test('compile throws on an unknown blockType', async () => {
  const product = await loadExtendProduct();
  const project = await loadProject(join(fixture('broken'), 'extend.yml'));
  expect(() => compileExtension(project, product)).toThrow(/Unknown blockType "imagetype"/);
});

test('compiles menus, separators, and labels into getInfo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'twext-menus-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(
      join(dir, 'extend.yml'),
      `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: menudemo
  name: "Menu Demo"
  menus:
    FORMAT:
      acceptReporters: true
      items: ["uppercase", "lowercase"]
    SHORTHAND: ["a", "b"]
    OBJECTS:
      acceptReporters: true
      items:
        - text: "Display Uppercase"
          value: "UPPER"
blocks:
  - blockType: label
    text: "Formatting"
  - "---"
  - opcode: convert
    blockType: reporter
    text: "convert [TEXT] to [FORMAT]"
    arguments:
      TEXT:
        type: string
        defaultValue: "Apple"
      FORMAT:
        type: string
        menu: FORMAT
  - opcode: pick
    blockType: reporter
    text: "pick from [OBJECT]"
    arguments:
      OBJECT:
        type: string
        menu: OBJECTS
        defaultValue: "UPPER"
`,
      'utf8',
    );
    writeFileSync(
      join(dir, 'src', 'index.js'),
      'export const blocks = { convert({ FORMAT }) { return FORMAT; }, pick({ OBJECT }) { return OBJECT; } };\n',
      'utf8',
    );

    const project = await loadProject(join(dir, 'extend.yml'));
    const result = await validateProject(join(dir, 'extend.yml'));
    expect(result.ok).toBe(true);
    const code = compileExtension(project, await loadExtendProduct());
    expect(code).toMatch(/"---",/);
    expect(code).not.toMatch(/undefined/);

    const info = executeExtension(code).getInfo();
    expect(info.blocks[0]!.blockType).toBe('label');
    expect(info.blocks[0]!.text).toBe('Formatting');
    expect(info.blocks[1]).toBe('---');
    expect(info.blocks[2]!.arguments.FORMAT.menu).toBe('FORMAT');
    expect(info.menus.FORMAT.acceptReporters).toBe(true);
    expect(info.menus.FORMAT.items).toEqual(['uppercase', 'lowercase']);
    expect(info.menus.SHORTHAND).toEqual({ items: ['a', 'b'] });
    expect(info.menus.OBJECTS.acceptReporters).toBe(true);
    expect(info.menus.OBJECTS.items).toEqual([{ text: 'Display Uppercase', value: 'UPPER' }]);
    expect(executeExtension(code).convert({ FORMAT: 'uppercase' })).toBe('uppercase');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validate accepts menus and separators', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: menuok
  menus:
    LEVEL:
      acceptReporters: true
      items: ["info", "warn"]
    MODE: ["a", "b"]
blocks:
  - "---"
  - blockType: label
    text: "Heading"
  - opcode: log
    blockType: command
    text: "log [LEVEL]"
    arguments:
      LEVEL:
        type: string
        menu: LEVEL
`,
    'export const blocks = { log() {} };\n',
  );
  expect(result.ok).toBe(true);
});

test('validate rejects unknown menus and non-separator strings', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: menuErr
  menus:
    KNOWN: ["x"]
blocks:
  - "---"
  - "Not a separator"
  - opcode: one
    blockType: reporter
    text: "one"
    arguments:
      A:
        type: string
        menu: MISSING
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('Blocks entry "Not a separator"'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('references unknown menu "MISSING"'))).toBeTruthy();
});

test('validate rejects malformed menus', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: menuBad
  menus:
    A:
      items: 42
    B:
      acceptReporters: "yes"
    C: 42
blocks:
  - opcode: one
    blockType: reporter
    text: "one"
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('Menu "A" items must be an array'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Menu "B" acceptReporters must be a boolean'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Menu "C" must be a list of items, a mapping, or the'))).toBeTruthy();
});

test('validate rejects menus without items and items missing text or value', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: menuFields
  menus:
    NOITEMS:
      acceptReporters: true
    NOTEXT:
      items:
        - value: "x"
    NOVALUE:
      items:
        - text: "x"
blocks:
  - opcode: one
    blockType: reporter
    text: "one"
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(result.ok).toBe(false);
  expect(
    result.errors.some((e) => e.includes('Menu "NOITEMS" must define items or be a plain list of items')),
  ).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Menu "NOTEXT" item text and value must be strings'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Menu "NOVALUE" item text and value must be strings'))).toBeTruthy();
});

test('validate accepts object menu items with both text and value', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: menugood
  menus:
    CHOICES:
      items:
        - text: "One"
          value: "1"
blocks:
  - opcode: one
    blockType: reporter
    text: "one"
    arguments:
      C:
        type: string
        menu: CHOICES
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(result.ok).toBe(true);
});

async function compileTempProject(yml: string, index: string, scratch: { unsandboxed?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'twext-compile-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'extend.yml'), yml, 'utf8');
    writeFileSync(join(dir, 'src', 'index.js'), index, 'utf8');
    const project = await loadProject(join(dir, 'extend.yml'));
    const code = compileExtension(project, await loadExtendProduct());
    return { code, extension: executeExtension(code, scratch) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('extension, block, and argument fields all reach getInfo', async () => {
  const { extension } = await compileTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: passthru
  name: "Passthru"
  docsURI: "https://example.com/docs"
  menuIconURI: "https://example.com/menu.svg"
  blockIconURI: "https://example.com/button.svg"
blocks:
  - opcode: whenFlag
    blockType: hat
    text: "when flag clicked"
    isEdgeActivated: true
    shouldRestartExistingThreads: true
  - blockType: label
    text: "Group"
  - opcode: load
    blockType: command
    text: "load [IMAGE]"
    isTerminal: true
    disableMonitor: false
    hideFromPalette: true
    blockIconURI: "https://example.com/block.svg"
    filter: ["sprite"]
    arguments:
      IMAGE:
        type: image
        dataURI: "data:image/png;base64,AAA"
        flipRTL: true
  - opcode: ifThen
    blockType: cond
    text: "if [X] then"
    branchCount: 2
    arguments:
      X:
        type: boolean
`,
    `export const blocks = {
  whenFlag() {},
  load() {},
  ifThen() {},
};
`,
  );
  const info = extension.getInfo();
  expect(info.docsURI).toBe('https://example.com/docs');
  expect(info.menuIconURI).toBe('https://example.com/menu.svg');
  expect(info.blockIconURI).toBe('https://example.com/button.svg');

  const hat = info.blocks[0]!;
  const label = info.blocks[1]!;
  const load = info.blocks[2]!;
  const cond = info.blocks[3]!;
  expect(hat.isEdgeActivated).toBe(true);
  expect(hat.shouldRestartExistingThreads).toBe(true);
  expect(Object.keys(label)).toEqual(['blockType', 'text']);
  expect(load.isTerminal).toBe(true);
  expect(load.disableMonitor).toBe(false);
  expect(load.hideFromPalette).toBe(true);
  expect(load.blockIconURI).toBe('https://example.com/block.svg');
  expect(load.filter).toEqual(['sprite']);
  expect(load.arguments.IMAGE.type).toBe('image');
  expect(load.arguments.IMAGE.dataURI).toBe('data:image/png;base64,AAA');
  expect(load.arguments.IMAGE.flipRTL).toBe(true);
  expect(cond.branchCount).toBe(2);
});

test('isUnsandboxed emits a guard ahead of the extension class', async () => {
  const { code, extension } = await compileTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: unsandboxed
  name: "Unsandboxed"
  isUnsandboxed: true
blocks:
  - opcode: one
    blockType: reporter
    text: "one"
`,
    `export const blocks = { one() { return 1; } };
export function setup() {
  Scratch.setupRan = true;
}
`,
    { unsandboxed: true },
  );

  expect(testGlobal.Scratch.setupRan).toBe(true);
  expect(extension.getInfo().id).toBe('unsandboxed');
  expect(extension.getInfo().isUnsandboxed).toBe(undefined);
  expect(code).toMatch(
    /^\(function \(Scratch\) \{\n {2}"use strict";\n\n {2}if \(!Scratch\.extensions\.unsandboxed\) \{\n {4}throw new Error\("This extension must run unsandboxed!"\);\n {2}\}\n\n {2}Scratch\.setupRan = true;\n\n {2}class UnsandboxedExtension \{/,
  );
  expect(() => executeExtension(code)).toThrow(/must run unsandboxed/);
  expect(testGlobal.Scratch.setupRan).toBe(undefined);
  expect(testGlobal.__registered).toBe(undefined);
});

test('a sandboxed extension gets no guard', async () => {
  const { code } = await compileTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: sandboxed
  name: "Sandboxed"
blocks:
  - opcode: one
    blockType: reporter
    text: "one"
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(code).not.toMatch(/unsandboxed/);
});

test('labels never gain executable-block fields', async () => {
  const { extension } = await compileTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: labelonly
blocks:
  - blockType: label
    text: "Group"
`,
    'export const blocks = {};\n',
  );
  expect(extension.getInfo().blocks).toEqual([{ blockType: 'label', text: 'Group' }]);
});

test('dynamic menus resolve through the methods export', async () => {
  const { extension } = await compileTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: dynmenus
  menus:
    SHORT: shortItems
    LONG:
      acceptReporters: true
      items: longItems
blocks:
  - opcode: pick
    blockType: reporter
    text: "pick [CHOICE]"
    arguments:
      CHOICE:
        type: string
        menu: SHORT
`,
    `export const blocks = { pick(args) { return args.CHOICE; } };
export const methods = {
  shortItems() { return ["a", "b"]; },
  longItems() { return [{ text: "One", value: "1" }]; },
};
`,
  );
  const info = extension.getInfo();
  expect(info.menus.SHORT).toEqual({ items: 'shortItems' });
  expect(info.menus.LONG).toEqual({ items: 'longItems', acceptReporters: true });
  expect(extension.shortItems()).toEqual(['a', 'b']);
  expect(extension.longItems()).toEqual([{ text: 'One', value: '1' }]);
});

test("buttons dispatch to a method and func renames a block's method", async () => {
  const { extension } = await compileTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: buttons
blocks:
  - blockType: button
    text: "make it"
    func: MAKE_IT
    filter: ["stage"]
  - opcode: doThing
    func: publishDoThing
    blockType: command
    text: "do the thing"
`,
    `export const blocks = { doThing() { return "did"; } };
export const methods = { MAKE_IT() { return "clicked"; } };
`,
  );
  const info = extension.getInfo();
  expect(info.blocks[0]).toEqual({
    blockType: 'button',
    text: 'make it',
    func: 'MAKE_IT',
    filter: ['stage'],
  });
  expect(extension.MAKE_IT()).toBe('clicked');
  expect(extension.publishDoThing()).toBe('did');
  expect(extension.doThing).toBe(undefined);
});

test('validate rejects unknown manifest fields instead of dropping them', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: strictdemo
  docURI: "https://example.com"
blocks:
  - opcode: one
    blockType: reporter
    text: "one"
    isTermnal: true
    arguments:
      A:
        type: string
        dataUri: "x"
  - blockType: label
    text: "Nope"
    opcode: sneaky
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('extension has unknown field "docURI"'))).toBeTruthy();
  expect(
    result.errors.some((e) => e.includes('Block "one" has unknown field "isTermnal"; did you mean "isTerminal"')),
  ).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Block "one" argument "A" has unknown field "dataUri"'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Block label "Nope" has unknown field "opcode"'))).toBeTruthy();
});

test('validate requires event blocks to opt out of edge activation', async () => {
  const missing = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: events
blocks:
  - opcode: onEvent
    blockType: event
    text: "when something happens"
`,
    'export const blocks = { onEvent() {} };\n',
  );
  expect(missing.ok).toBe(false);
  expect(
    missing.errors.some((e) => e.includes('Block "onEvent" is an event block, which needs "isEdgeActivated: false"')),
  ).toBeTruthy();

  const opted = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: eventsok
blocks:
  - opcode: onEvent
    blockType: event
    text: "when something happens"
    isEdgeActivated: false
`,
    'export const blocks = { onEvent() {} };\n',
  );
  expect(opted.ok).toBe(true);
});

test('validate warns when an edge-activated hat also restarts threads', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: edgewarn
blocks:
  - opcode: whenKey
    blockType: hat
    text: "when key pressed"
    isEdgeActivated: true
    shouldRestartExistingThreads: true
`,
    'export const blocks = { whenKey() {} };\n',
  );
  expect(result.ok).toBe(true);
  expect(result.warnings.some((w) => w.includes('Block "whenKey" restarts existing threads'))).toBeTruthy();
});

test('validate type-checks passthrough fields', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: types
  docsURI: 7
  menus:
    A: ["x"]
blocks:
  - opcode: one
    blockType: reporter
    text: "one"
    isTerminal: "yes"
    filter: ["sprite", "backdrop"]
    branchCount: 0
    arguments:
      A:
        type: string
        menu: A
        flipRTL: "yes"
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('extension.docsURI must be a string'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Block "one" isTerminal must be a boolean'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Block "one" filter entries must be "sprite" or "stage"'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Block "one" branchCount must be a whole'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('argument "A" flipRTL must be a boolean'))).toBeTruthy();
});

test('validate type-checks isUnsandboxed', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: unsandboxedTypes
  isUnsandboxed: "yes"
blocks:
  - opcode: one
    blockType: reporter
    text: "one"
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('extension.isUnsandboxed must be a boolean'))).toBeTruthy();
});

test('validate requires a dataURI on image, costume, and sound arguments', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: assets
blocks:
  - opcode: one
    blockType: reporter
    text: "one"
    arguments:
      A:
        type: sound
      B:
        type: costume
        dataURI: "data:image/png;base64,AAA"
      C:
        type: image
        dataURI: 42
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('argument "A" is type "sound" and needs a dataURI'))).toBeTruthy();
  expect(!result.errors.some((e) => e.includes('argument "B"'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('argument "C" dataURI must be a string'))).toBeTruthy();
});

test('validate checks dynamic menus, buttons, and the methods export', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: dynbad
  menus:
    MISSING: noSuchMethod
    ALSO_MISSING:
      items: alsoMissing
blocks:
  - blockType: button
    text: "go"
    func: notExported
  - blockType: button
    text: "no func"
`,
    `export const blocks = {};
export const methods = { helper: 1, getInfo() {} };
`,
  );
  expect(result.ok).toBe(false);
  expect(
    result.errors.some((e) => e.includes('Menu "MISSING" is dynamic, but no method named "noSuchMethod"')),
  ).toBeTruthy();
  expect(
    result.errors.some((e) => e.includes('Menu "ALSO_MISSING" is dynamic, but no method named "alsoMissing"')),
  ).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Block button "go" has no method named "notExported"'))).toBeTruthy();
  expect(result.errors.some((e) => e.includes('Block button "no func" must call a method'))).toBeTruthy();
  expect(
    result.errors.some((e) => e.includes('Method "helper" in the "methods" export is not a function')),
  ).toBeTruthy();
  expect(
    result.errors.some((e) => e.includes('Method "getInfo" conflicts with a generated extension method')),
  ).toBeTruthy();
});

test('validate applies free-variable rules to methods', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: methodrefs
  menus:
    A: menuItems
blocks:
  - opcode: one
    blockType: reporter
    text: "one"
`,
    `export const blocks = {};
export const methods = { menuItems() { return MISSING_HELPER(); } };
`,
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('Method "menuItems" references "MISSING_HELPER"'))).toBeTruthy();
});

test('validate rejects a func that collides with a generated method', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: funcbad
blocks:
  - opcode: one
    func: getInfo
    blockType: reporter
    text: "one"
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(result.ok).toBe(false);
  expect(
    result.errors.some((e) => e.includes('Func "getInfo" conflicts with a generated extension method')),
  ).toBeTruthy();
});

test('validate rejects a block func that collides with a shared method', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: collide
blocks:
  - opcode: one
    func: helper
    blockType: reporter
    text: "one"
`,
    `export const blocks = { one() { return 1; } };
export const methods = { helper() { return 2; } };
`,
  );
  expect(result.ok).toBe(false);
  expect(
    result.errors.some((e) =>
      e.includes('Block "one" publishes method "helper", which is already in the "methods" export'),
    ),
  ).toBeTruthy();
});

const collisionCases = [
  { name: 'two func values', firstFunc: 'shared', secondFunc: 'shared', method: 'shared' },
  { name: 'func before opcode', firstFunc: 'two', method: 'two' },
  { name: 'opcode before func', secondFunc: 'one', method: 'one' },
];
for (const { name, firstFunc, secondFunc, method } of collisionCases) {
  test(`validate rejects blocks that publish the same method name: ${name}`, async () => {
    const result = await validateTempProject(
      `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: collide
blocks:
  - opcode: one
    blockType: reporter
${firstFunc ? `    func: ${firstFunc}\n` : ''}  - opcode: two
    blockType: reporter
${secondFunc ? `    func: ${secondFunc}\n` : ''}`,
      'export const blocks = { one() { return 1; }, two() { return 2; } };\n',
    );
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([`Duplicate published method "${method}" in blocks`]);
  });
}

test('validate rejects duplicate opcodes even with distinct func values', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: duplicate
blocks:
  - opcode: one
    func: first
    blockType: reporter
  - opcode: one
    func: second
    blockType: reporter
`,
    'export const blocks = { one() { return 1; } };\n',
  );
  expect(result.ok).toBe(false);
  expect(result.errors).toEqual(['Duplicate opcode "one" in blocks']);
});

test('validate accepts distinct published names when func reuses a renamed opcode', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: renamed
blocks:
  - opcode: one
    func: renamedOne
    blockType: reporter
  - opcode: two
    func: one
    blockType: reporter
`,
    'export const blocks = { one() { return 1; }, two() { return 2; } };\n',
  );
  expect(result.ok).toBe(true);
});

test('a button can only name a method that is actually compiled', async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: orphanbtn
blocks:
  - blockType: button
    text: "go"
    func: makeVariable
`,
    `export const blocks = { makeVariable() {} };
`,
  );
  expect(result.ok).toBe(false);
  expect(result.errors.some((e) => e.includes('Block button "go" has no method named "makeVariable"'))).toBeTruthy();
});

test("a button can name a declared block's handler", async () => {
  const result = await validateTempProject(
    `entryPoint: "src/index.js"
outputPath: "dist/extension.js"
extension:
  id: sharedbtn
blocks:
  - opcode: reset
    blockType: command
    text: "reset"
  - blockType: button
    text: "reset"
    func: reset
`,
    'export const blocks = { reset() {} };\n',
  );
  expect(result.ok).toBe(true);
});

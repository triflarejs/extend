import { existsSync, lstatSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { logLayoutWidth } from '../layout.ts';
import type { ExtendProduct } from '../types.ts';

function themeColor(product: ExtendProduct): string {
  return product.manifest.theme.accent ?? '#FFA448';
}

function templateYml(color: string): string {
  return `name: "my-extension"
version: "0.1.0"
description: ""
author: ""
license: "MIT"

entryPoint: "src/index.js"
outputPath: "dist/extension.js"

targets: ["turbowarp", "penguinmod", "mistwarp"]
publicSource: false

extension:
  id: "myextension"
  name: "My Extension"
  className: "MyExtension"
  color1: "${color}"

blocks:
  - opcode: hello
    blockType: reporter
    text: "say hello"
`;
}

function templateIndex(): string {
  return `import { hello } from "./blocks/hello.js";

export const blocks = {
  hello,
};

export function setup() {
  console.log("[my-extension] loaded");
}
`;
}

function templateHello(): string {
  return `export function hello(args, util) {
  return "Hello TurboWarp!";
}
`;
}

function templatePackageJson(): string {
  return `${JSON.stringify(
    {
      name: 'my-extension',
      version: '0.1.0',
      private: true,
      type: 'module',
      description: 'A TurboWarp extension built with Triflare Extend.',
      scripts: {
        build: 'extend build',
        dev: 'extend dev',
        validate: 'extend validate',
      },
      license: 'MIT',
    },
    null,
    2,
  )}\n`;
}

function templateReadme(): string {
  return `# My Extension

A TurboWarp extension built with Triflare Extend.

## Commands

- \`extend dev\` starts a local preview.
- \`extend validate\` checks the project.
- \`extend build\` writes the extension to \`dist/extension.js\`.
- \`extend publish\` uploads the extension to the marketplace.
`;
}

function files(product: ExtendProduct): Record<string, () => string> {
  return {
    [product.defaults.configFilename]: () => templateYml(themeColor(product)),
    'package.json': () => templatePackageJson(),
    'README.md': () => templateReadme(),
    'src/index.js': () => templateIndex(),
    'src/blocks/hello.js': () => templateHello(),
  };
}

function parentDirs(dir: string, rel: string): string[] {
  const out: string[] = [];
  let parent = dirname(join(dir, rel));
  while (parent !== dir) {
    out.push(parent);
    parent = dirname(parent);
  }
  return out;
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

export function initCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'init',
    description: 'Create a new extension project to build on',
    args: {
      target: { type: 'string', description: 'Directory for the new project', required: false },
    },
    flags: {
      force: { type: 'boolean', alias: 'f', description: 'Overwrite existing files' },
    },
    run: (ctx) => {
      const target = ctx.args.target;
      const force = ctx.flags.force ?? false;
      const dir = resolve(target ?? '.');
      const templates = files(product);
      let existing = dir;
      while (!existsSync(existing)) {
        const parent = dirname(existing);
        if (parent === existing) break;
        existing = parent;
      }
      if (!statSync(existing).isDirectory()) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_INIT_TARGET',
          message: `We can't set up your project in ${relative(process.cwd(), existing)} because it's not a directory.`,
        });
        return 1;
      }
      const conflicts: string[] = [];
      const nonRegular: string[] = [];
      for (const rel of Object.keys(templates)) {
        const destination = join(dir, rel);
        if (!existsSync(destination)) continue;
        let stats;
        try {
          stats = lstatSync(destination);
        } catch {
          nonRegular.push(rel);
          continue;
        }
        if (!stats.isFile()) nonRegular.push(rel);
        else if (!force) conflicts.push(rel);
      }
      const blockedParents = new Set<string>();
      for (const rel of Object.keys(templates)) {
        for (const parent of parentDirs(dir, rel)) {
          if (existsSync(parent) && !statSync(parent).isDirectory()) blockedParents.add(parent);
        }
      }
      if (conflicts.length > 0 || nonRegular.length > 0 || blockedParents.size > 0) {
        for (const rel of nonRegular) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_INIT_CONFLICT',
            message: `We can't use ${relative(process.cwd(), resolve(dir, rel))} because it's not a regular file.`,
          });
        }
        for (const rel of conflicts) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_INIT_CONFLICT',
            message: `We found an existing file at ${relative(process.cwd(), resolve(dir, rel))}.`,
          });
        }
        for (const parent of blockedParents) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_INIT_PARENT',
            message: `We can't use ${relative(process.cwd(), parent)} because it's not a directory.`,
          });
        }
        if (conflicts.length > 0) {
          ctx.log.info("If you'd like to replace them, run this again with --force.");
        }
        return 1;
      }
      const root = resolve(dir);
      if (isSymlink(root)) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_INIT_SYMLINK',
          message: `We couldn't use ${relative(process.cwd(), root)} because it's a symbolic link.`,
        });
        return 1;
      }
      for (const rel of Object.keys(templates)) {
        const targetPath = resolve(root, rel);
        const relToRoot = relative(root, targetPath);
        if (relToRoot !== '' && (relToRoot === '..' || relToRoot.startsWith(`..${sep}`))) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_INIT_OUTSIDE',
            message: `We can't save ${relative(process.cwd(), targetPath)} because it's outside ${relative(process.cwd(), root)}.`,
          });
          return 1;
        }
        let component = root;
        for (const part of relToRoot.split(sep)) {
          if (part === '') continue;
          component = join(component, part);
          if (isSymlink(component)) {
            ctx.diagnostic({
              severity: 'error',
              code: 'E_INIT_SYMLINK',
              message: `We couldn't use ${relative(process.cwd(), component)} because it's a symbolic link.`,
            });
            return 1;
          }
        }
      }
      ctx.log.step('Creating your extension project');
      mkdirSync(dir, { recursive: true });
      const created: string[] = [];
      for (const [rel, render] of Object.entries(templates)) {
        const destination = resolve(root, rel);
        mkdirSync(dirname(destination), { recursive: true });
        writeFileSync(destination, render(), 'utf8');
        created.push(relative(process.cwd(), destination));
      }
      ctx.log.info(
        ctx.table({
          width: logLayoutWidth(),
          columns: [{ key: 'file', header: 'Created' }],
          rows: created.map((file) => ({ file })),
        }),
      );
      ctx.log.ok(`All set! Your new project is ready in ${dir}.`, {
        meta: { directory: dir, files: Object.keys(templates) },
      });
      return 0;
    },
  });
}

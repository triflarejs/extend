import { basename, dirname, resolve } from 'node:path';
import {
  ARGUMENT_KEYS,
  ARGUMENT_TYPES,
  BLOCK_KEYS,
  BLOCK_TYPES,
  BUTTON_BLOCK_KEYS,
  EXTENSION_KEYS,
  LABEL_BLOCK_KEYS,
  MENU_KEYS,
  emittedMethodNames,
  extensionClassName,
  pascalCase,
  resolveSetup,
} from './compile.ts';
import { issueFromError, issue as makeIssue } from './issues.ts';
import { marketplaceMetadataIssues } from './metadata.ts';
import { createSourceIndex, locateFunction, type SourceIndex, type SourceMatch } from './locate-source.ts';
import { loadProject } from './project.ts';
import { RUNTIME_GLOBALS, handlerFreeVariables, programFreeVariables, topLevelDeclarations } from './free-vars.ts';
import { loadConfigLocations, type ConfigPath, type ConfigLocations } from './yaml-locations.ts';
import type { Issue, Project, ProjectModule, SourceLocation, ValidationResult } from './types.ts';

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
function toText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint' ||
    typeof value === 'symbol'
  ) {
    return String(value);
  }
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
  return JSON.stringify(value) ?? 'null';
}

export const EXTENSION_ID_PATTERN = /^[a-z0-9]{1,64}$/;
const hasOwn = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);
const RESERVED_WORDS: Set<string> = new Set([
  'await',
  'arguments',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'eval',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);
const RESERVED_OPCODES: Set<string> = new Set(['constructor', 'getInfo']);

const DATA_URI_ARGUMENT_TYPES: Set<string> = new Set(['image', 'costume', 'sound']);

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function editDistance(a: string, b: string): number {
  let previous: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + ((a[i - 1] ?? '') === (b[j - 1] ?? '') ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

function suggestKey(key: string, allowed: Set<string>): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const candidate of allowed) {
    const distance = editDistance(key.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return bestDistance <= Math.max(2, Math.floor(key.length / 3)) ? best : null;
}

function didYouMean(value: string, candidates: Iterable<string>): string {
  const hint = suggestKey(value, new Set(candidates));
  return hint ? `; did you mean "${hint}"?` : '';
}

interface IssueBucket {
  error(message: string, path?: ConfigPath, source?: SourceMatch): void;
  warning(message: string, path?: ConfigPath, source?: SourceMatch): void;
}

interface Collector extends IssueBucket {
  errorIssues: Issue[];
  warningIssues: Issue[];
}

function createCollector(locator: ConfigLocations): Collector {
  const errorIssues: Issue[] = [];
  const warningIssues: Issue[] = [];
  const add = (target: Issue[], text: string, path: ConfigPath | undefined, source: SourceMatch | undefined): void => {
    if (source) {
      target.push(makeIssue(text, source.location, source.source));
      return;
    }
    const location: SourceLocation | undefined = path ? locator.locate(path) : undefined;
    target.push(makeIssue(text, location, location ? locator.text : undefined));
  };
  return {
    errorIssues,
    warningIssues,
    error: (text, path, source) => add(errorIssues, text, path, source),
    warning: (text, path, source) => add(warningIssues, text, path, source),
  };
}

function rejectUnknownKeys(
  errors: IssueBucket,
  object: Record<string, unknown>,
  allowed: Set<string>,
  label: string,
  path: ConfigPath,
  source?: SourceMatch,
): void {
  for (const key of Object.keys(object)) {
    if (allowed.has(key)) continue;
    const hint = suggestKey(key, allowed);
    const child = [...path, key];
    const issue = `${label} has unknown field "${key}"${hint ? `; did you mean "${hint}"?` : ''}`;
    if (source) errors.error(issue, undefined, source);
    else errors.error(issue, child);
  }
}

function validateMethods(errors: IssueBucket, mod: ProjectModule): void {
  const methods = mod.methods;
  if (methods === undefined) return;
  if (!isRecord(methods)) {
    errors.error('The entryPoint "methods" export must be a mapping of names to functions');
    return;
  }
  for (const [name, fn] of Object.entries(methods)) {
    if (typeof fn !== 'function') {
      errors.error(`Method "${name}" in the "methods" export is not a function`);
    } else if (RESERVED_OPCODES.has(name)) {
      errors.error(`Method "${name}" conflicts with a generated extension method`);
    }
  }
}

function validateMenuItems(errors: IssueBucket, items: unknown[], label: string, basePath: ConfigPath): void {
  items.forEach((item, index) => {
    const path = [...basePath, 'items', index];
    if (typeof item === 'string') return;
    if (isRecord(item)) {
      if (
        !hasOwn(item, 'text') ||
        !hasOwn(item, 'value') ||
        typeof item.text !== 'string' ||
        typeof item.value !== 'string'
      ) {
        errors.error(`${label} item text and value must be strings`, path);
      }
      return;
    }
    errors.error(`${label} items must be strings or { text, value } mappings`, path);
  });
}

function validateMenus(
  errors: IssueBucket,
  menuNames: Set<string>,
  menus: unknown,
  hasMethod: (name: string) => boolean,
  methods: Iterable<string>,
): void {
  if (menus === undefined) return;
  const basePath: ConfigPath = ['extension', 'menus'];
  if (!isRecord(menus)) {
    errors.error('extension.menus must be a mapping of menu names to menu definitions', basePath);
    return;
  }
  for (const [menuName, menu] of Object.entries(menus)) {
    menuNames.add(menuName);
    const label = `Menu "${menuName}"`;
    const path = [...basePath, menuName];
    if (typeof menu === 'string') {
      if (!hasMethod(menu)) {
        errors.error(
          `${label} is dynamic, but no method named "${menu}" is exported in "methods"${didYouMean(menu, methods)}`,
          path,
        );
      }
      continue;
    }
    if (Array.isArray(menu)) {
      validateMenuItems(errors, menu, label, path);
      continue;
    }
    if (!isRecord(menu)) {
      errors.error(`${label} must be a list of items, a mapping, or the name of a method`, path);
      continue;
    }
    rejectUnknownKeys(errors, menu, MENU_KEYS, label, path);
    if (menu.acceptReporters !== undefined && typeof menu.acceptReporters !== 'boolean') {
      errors.error(`${label} acceptReporters must be a boolean`, [...path, 'acceptReporters']);
    }
    if (menu.items === undefined) {
      errors.error(`${label} must define items or be a plain list of items`, path);
    } else if (typeof menu.items === 'string') {
      if (!hasMethod(menu.items)) {
        errors.error(
          `${label} is dynamic, but no method named "${menu.items}" is exported in "methods"${didYouMean(menu.items, methods)}`,
          [...path, 'items'],
        );
      }
    } else if (!Array.isArray(menu.items)) {
      errors.error(`${label} items must be an array or the name of a method`, [...path, 'items']);
    } else {
      validateMenuItems(errors, menu.items, label, path);
    }
  }
}

function validateReferences(
  errors: IssueBucket,
  { config, module: mod, root }: Project,
  entryFile: string | null,
): void {
  const sourceIndex: SourceIndex = createSourceIndex(root, entryFile);
  let setupText = '';
  let setupSource: SourceMatch | undefined;
  try {
    setupText = resolveSetup(mod.setup);
    setupSource = typeof mod.setup === 'function' ? locateFunction(mod.setup, root, entryFile, sourceIndex) : undefined;
  } catch (error) {
    errors.error(`setup is not a string, function, or array: ${message(error)}`, undefined, setupSource);
  }
  const available = new Set<string>(RUNTIME_GLOBALS);
  const setupDeclarations = new Set<string>();
  if (setupText.trim()) {
    try {
      for (const name of topLevelDeclarations(setupText)) {
        setupDeclarations.add(name);
        available.add(name);
      }
      const missing = [...programFreeVariables(setupText)].filter((name) => !available.has(name));
      if (missing.length > 0) {
        errors.error(
          `setup references ${missing.map((name) => `"${name}"`).join(', ')}, which is not defined in the compiled extension`,
          undefined,
          setupSource,
        );
      }
    } catch (error) {
      errors.error(`setup could not be analyzed: ${message(error)}`, undefined, setupSource);
    }
  }
  if (setupDeclarations.has('Scratch')) {
    errors.error('setup declares "Scratch", which conflicts with the extension wrapper', undefined, setupSource);
  }
  const className = extensionClassName(config.extension ?? {});
  if (className === 'Scratch') {
    errors.error('extension.className "Scratch" conflicts with the extension wrapper', ['extension', 'className']);
  } else if (setupDeclarations.has(className)) {
    errors.error(`extension.className "${className}" conflicts with a declaration in setup`, [
      'extension',
      'className',
    ]);
  }

  const checkFreeVariables = (fn: unknown, label: string, source?: SourceMatch): void => {
    if (typeof fn !== 'function') return;
    let missing: string[];
    try {
      missing = [...handlerFreeVariables(fn.toString())].filter((name) => !available.has(name));
    } catch (error) {
      errors.error(`${label} could not be analyzed: ${message(error)}`, undefined, source);
      return;
    }
    if (missing.length > 0) {
      errors.error(
        `${label} references ${missing
          .map((name) => `"${name}"`)
          .join(', ')}, which is not defined in the compiled extension; put shared state in "setup" or inline it`,
        undefined,
        source,
      );
    }
  };

  for (const block of config.blocks ?? []) {
    if (!isRecord(block)) continue;
    if (typeof block.opcode !== 'string') continue;
    const handler = mod.blocks[block.opcode];
    if (block.blockType === 'label' || typeof handler !== 'function') continue;
    const source = locateFunction(handler, root, entryFile, sourceIndex);
    checkFreeVariables(handler, `Handler "${block.opcode}"`, source);
  }

  for (const [name, fn] of Object.entries(mod.methods ?? {})) {
    if (typeof fn !== 'function') continue;
    const source = locateFunction(fn, root, entryFile, sourceIndex);
    checkFreeVariables(fn, `Method "${name}"`, source);
  }
}

export async function validateProject(configPath: string): Promise<ValidationResult> {
  const configRoot = dirname(resolve(configPath));
  const locator = loadConfigLocations(resolve(configPath), configRoot);
  const issues = createCollector(locator);
  let project: Project;
  try {
    project = await loadProject(configPath);
  } catch (error) {
    const item = issueFromError(error);
    return {
      ok: false,
      errors: [item.message],
      warnings: [],
      errorIssues: [item],
      warningIssues: [],
      project: null,
    };
  }

  const { config, module: mod, root } = project;
  const entryFile =
    typeof config.entryPoint === 'string' && config.entryPoint ? resolve(root, config.entryPoint) : null;
  const menuNames = new Set<string>();
  let availableMethods: Set<string> | null = null;
  const hasMethod = (name: string): boolean => {
    availableMethods ??= emittedMethodNames(config, mod);
    return availableMethods.has(name);
  };
  const methodNames = () => availableMethods ?? emittedMethodNames(config, mod);

  validateMethods(issues, mod);

  if (!config.extension || typeof config.extension !== 'object') {
    issues.error(`${basename(configPath)} must define an "extension" section`, ['extension']);
  } else {
    const ext = config.extension;
    rejectUnknownKeys(issues, ext, EXTENSION_KEYS, 'extension', ['extension']);
    for (const key of ['docsURI', 'menuIconURI', 'blockIconURI'] as const) {
      if (ext[key] !== undefined && typeof ext[key] !== 'string') {
        issues.error(`extension.${key} must be a string`, ['extension', key]);
      }
    }
    if (ext.isUnsandboxed !== undefined && typeof ext.isUnsandboxed !== 'boolean') {
      issues.error('extension.isUnsandboxed must be a boolean', ['extension', 'isUnsandboxed']);
    }
    if (typeof ext.id !== 'string' || !EXTENSION_ID_PATTERN.test(ext.id)) {
      issues.error('extension.id must be 1-64 lower-case letters or digits (a-z, 0-9)', ['extension', 'id']);
    }
    if (!ext.name) {
      issues.warning('extension.name is missing; falling back to the project name');
    }
    if (ext.className) {
      if (typeof ext.className !== 'string' || !IDENTIFIER.test(ext.className) || RESERVED_WORDS.has(ext.className)) {
        issues.error(`extension.className "${String(ext.className)}" is not a valid identifier`, [
          'extension',
          'className',
        ]);
      }
    } else {
      issues.warning('extension.className is missing; deriving it from the id');
      const derivedPascal = pascalCase(typeof ext.id === 'string' ? ext.id : 'Extension');
      const derived = /^[0-9]/.test(derivedPascal) ? `_${derivedPascal}Extension` : `${derivedPascal}Extension`;
      if (!IDENTIFIER.test(derived) || RESERVED_WORDS.has(derived)) {
        issues.error('extension.className cannot be derived from the id; set it explicitly to a valid identifier', [
          'extension',
          'className',
        ]);
      }
    }
    validateMenus(issues, menuNames, ext.menus, hasMethod, methodNames());
  }
  for (const issue of marketplaceMetadataIssues(config)) {
    issues.error(issue.message, [...issue.path]);
  }
  if (config.targets === undefined) {
    issues.warning('targets is missing; the marketplace lists this extension for all editors', ['targets']);
  }

  if (!Array.isArray(config.blocks) || config.blocks.length === 0) {
    issues.error(`${basename(configPath)} must define at least one entry in "blocks"`, ['blocks']);
  } else {
    const declared = new Set<string>();
    const published = new Set<string>();
    const exportedBlocks = Object.keys(mod.blocks);
    for (const [index, entry] of (config.blocks as unknown[]).entries()) {
      const blockPath: ConfigPath = ['blocks', index];
      if (typeof entry === 'string') {
        if (entry !== '---') {
          issues.error(`Blocks entry "${entry}" must be a block mapping or a "---" separator`, blockPath);
        }
        continue;
      }
      if (!isRecord(entry)) {
        issues.error('Each blocks entry must be a mapping', blockPath);
        continue;
      }
      const block = entry;
      const isLabel = block.blockType === 'label';
      const isButton = block.blockType === 'button';
      const name = block.opcode ?? block.text ?? '(unnamed block)';

      rejectUnknownKeys(
        issues,
        block,
        isLabel ? LABEL_BLOCK_KEYS : isButton ? BUTTON_BLOCK_KEYS : BLOCK_KEYS,
        isLabel ? `Block label "${toText(block.text ?? '')}"` : `Block "${toText(name)}"`,
        blockPath,
      );

      if (isButton) {
        if (typeof block.func !== 'string' || !block.func) {
          issues.error(`Block button "${toText(name)}" must call a method: set "func" to its name`, [
            ...blockPath,
            'func',
          ]);
        } else if (!hasMethod(block.func)) {
          issues.error(
            `Block button "${toText(name)}" has no method named "${block.func}" exported in "methods"${didYouMean(block.func, methodNames())}`,
            [...blockPath, 'func'],
          );
        }
      } else if (!isLabel) {
        if (typeof block.opcode !== 'string' || !block.opcode) {
          issues.error('A blocks entry is missing an opcode', blockPath);
          continue;
        }
        if (declared.has(block.opcode)) {
          issues.error(`Duplicate opcode "${block.opcode}" in blocks`, [...blockPath, 'opcode']);
        }
        if (RESERVED_OPCODES.has(block.opcode)) {
          issues.error(`Opcode "${block.opcode}" conflicts with a generated extension method`, [
            ...blockPath,
            'opcode',
          ]);
        }
        declared.add(block.opcode);
        if (typeof mod.blocks[block.opcode] !== 'function' || !hasOwn(mod.blocks, block.opcode)) {
          issues.error(
            `Block "${block.opcode}" has no handler function exported in the "blocks" map${didYouMean(block.opcode, exportedBlocks)}`,
            [...blockPath, 'opcode'],
          );
        }
        if (block.func !== undefined) {
          if (typeof block.func !== 'string' || !block.func) {
            issues.error(`Block "${toText(name)}" func must be a non-empty string`, [...blockPath, 'func']);
          } else if (RESERVED_OPCODES.has(block.func)) {
            issues.error(`Func "${block.func}" conflicts with a generated extension method`, [...blockPath, 'func']);
          }
        }
        const method = typeof block.func === 'string' ? block.func : block.opcode;
        if (published.has(method)) {
          issues.error(`Duplicate published method "${method}" in blocks`, blockPath);
        }
        published.add(method);
        if (mod.methods && isRecord(mod.methods) && hasOwn(mod.methods, method)) {
          issues.error(
            `Block "${toText(name)}" publishes method "${method}", which is already in the "methods" export`,
            blockPath,
          );
        }
      }

      if (!isLabel) {
        if (block.blockIconURI !== undefined && typeof block.blockIconURI !== 'string') {
          issues.error(`Block "${toText(name)}" blockIconURI must be a string`, [...blockPath, 'blockIconURI']);
        }
        if (block.filter !== undefined) {
          if (!Array.isArray(block.filter)) {
            issues.error(`Block "${toText(name)}" filter must be a list`, [...blockPath, 'filter']);
          } else {
            block.filter.forEach((target, filterIndex) => {
              if (target !== 'sprite' && target !== 'stage') {
                issues.error(`Block "${toText(name)}" filter entries must be "sprite" or "stage"`, [
                  ...blockPath,
                  'filter',
                  filterIndex,
                ]);
              }
            });
          }
        }
      }

      if (!isLabel && !isButton) {
        for (const flag of [
          'hideFromPalette',
          'isDynamic',
          'isTerminal',
          'disableMonitor',
          'isEdgeActivated',
          'shouldRestartExistingThreads',
        ] as const) {
          if (block[flag] !== undefined && typeof block[flag] !== 'boolean') {
            issues.error(`Block "${toText(name)}" ${flag} must be a boolean`, [...blockPath, flag]);
          }
        }
        if (
          block.branchCount !== undefined &&
          (!Number.isSafeInteger(block.branchCount) || (block.branchCount as number) < 1)
        ) {
          issues.error(`Block "${toText(name)}" branchCount must be a whole number of 1 or more`, [
            ...blockPath,
            'branchCount',
          ]);
        }
        if (block.blockType === 'event' && block.isEdgeActivated !== false) {
          issues.error(`Block "${toText(name)}" is an event block, which needs "isEdgeActivated: false"`, blockPath);
        }
        if (block.isEdgeActivated === true && block.shouldRestartExistingThreads === true) {
          issues.warning(
            `Block "${toText(name)}" restarts existing threads on an edge-activated hat, which TurboWarp ignores`,
            blockPath,
          );
        }
      }

      if (block.blockType !== undefined && block.blockType !== null && !hasOwn(BLOCK_TYPES, toText(block.blockType))) {
        issues.error(
          `Block "${toText(name)}" uses unknown blockType "${toText(block.blockType)}"${didYouMean(toText(block.blockType), Object.keys(BLOCK_TYPES))}`,
          [...blockPath, 'blockType'],
        );
      }
      if (block.text !== undefined && typeof block.text !== 'string') {
        issues.error(`Block "${toText(name)}" text must be a string`, [...blockPath, 'text']);
      }
      if (block.arguments !== undefined) {
        if (!isRecord(block.arguments)) {
          issues.error(`Block "${toText(name)}" arguments must be a mapping`, [...blockPath, 'arguments']);
        } else {
          for (const [argumentName, argument] of Object.entries(block.arguments)) {
            const argumentPath: ConfigPath = [...blockPath, 'arguments', argumentName];
            if (!isRecord(argument)) {
              issues.error(`Block "${toText(name)}" argument "${argumentName}" must be a mapping`, argumentPath);
              continue;
            }
            const argLabel = `Block "${toText(name)}" argument "${argumentName}"`;
            rejectUnknownKeys(issues, argument, ARGUMENT_KEYS, argLabel, argumentPath);
            if (argument.type && (typeof argument.type !== 'string' || !hasOwn(ARGUMENT_TYPES, argument.type))) {
              issues.error(
                `${argLabel} uses unknown type "${toText(argument.type)}"${didYouMean(toText(argument.type), Object.keys(ARGUMENT_TYPES))}`,
                [...argumentPath, 'type'],
              );
            }
            if (argument.menu !== undefined && (typeof argument.menu !== 'string' || !menuNames.has(argument.menu))) {
              issues.error(
                `${argLabel} references unknown menu "${toText(argument.menu)}"${typeof argument.menu === 'string' ? didYouMean(argument.menu, menuNames) : ''}`,
                [...argumentPath, 'menu'],
              );
            }
            if (argument.dataURI !== undefined && typeof argument.dataURI !== 'string') {
              issues.error(`${argLabel} dataURI must be a string`, [...argumentPath, 'dataURI']);
            } else if (
              typeof argument.type === 'string' &&
              DATA_URI_ARGUMENT_TYPES.has(argument.type) &&
              typeof argument.dataURI !== 'string'
            ) {
              issues.error(`${argLabel} is type "${argument.type}" and needs a dataURI`, argumentPath);
            }
            if (argument.flipRTL !== undefined && typeof argument.flipRTL !== 'boolean') {
              issues.error(`${argLabel} flipRTL must be a boolean`, [...argumentPath, 'flipRTL']);
            }
          }
        }
      }
    }
    for (const [opcode, handler] of Object.entries(mod.blocks)) {
      if (typeof handler === 'function' && !declared.has(opcode)) {
        issues.warning(
          `Handler "${opcode}" is exported but not declared in ${basename(configPath)}${didYouMean(opcode, declared)}`,
        );
      }
    }
    validateReferences(issues, project, entryFile);
  }

  return {
    ok: issues.errorIssues.length === 0,
    errors: issues.errorIssues.map((item) => item.message),
    warnings: issues.warningIssues.map((item) => item.message),
    errorIssues: issues.errorIssues,
    warningIssues: issues.warningIssues,
    project,
  };
}

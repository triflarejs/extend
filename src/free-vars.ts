import { parse } from 'espree';
import { analyze } from 'eslint-scope';
import globals from 'globals';

export const RUNTIME_GLOBALS: Set<string> = new Set([
  ...Object.keys(globals.es2027),
  ...Object.keys(globals.browser),
  'undefined',
  'NaN',
  'Infinity',
  'globalThis',
  'arguments',
  'Scratch',
]);

const PARSE_OPTIONS = { ecmaVersion: 'latest' as const, sourceType: 'script' as const, range: true };
const ANALYZE_OPTIONS = { ecmaVersion: 'latest' as const, sourceType: 'script' as const, ignoreEval: true };

type ScopeManager = ReturnType<typeof analyze>;
type EspreeNode = Parameters<typeof analyze>[0];

function analyzeSource(text: string): ScopeManager {
  const ast = parse(text, PARSE_OPTIONS) as unknown as EspreeNode;
  return analyze(ast, ANALYZE_OPTIONS as unknown as Parameters<typeof analyze>[1]);
}

function freeNames(scopeManager: ScopeManager): Set<string> {
  const names = new Set<string>();
  for (const ref of scopeManager.globalScope?.through ?? []) {
    const identifier = ref.identifier as { name?: unknown };
    if (typeof identifier.name === 'string') names.add(identifier.name);
  }
  return names;
}

export function handlerFreeVariables(source: string): Set<string> {
  let scopeManager: ScopeManager;
  try {
    scopeManager = analyzeSource(`(${source}\n)`);
  } catch {
    scopeManager = analyzeSource(`({${source}\n})`);
  }
  return freeNames(scopeManager);
}

export function programFreeVariables(source: string): Set<string> {
  return freeNames(analyzeSource(source));
}

export function topLevelDeclarations(source: string): Set<string> {
  const scopeManager = analyzeSource(source);
  const names = new Set<string>();
  for (const variable of scopeManager.globalScope?.variables ?? []) {
    if (typeof variable.name === 'string') names.add(variable.name);
  }
  return names;
}

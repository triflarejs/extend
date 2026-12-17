import { parse } from 'espree';

export interface ParsedFunctionSource {
  async: boolean;
  params: string;
  body: string;
  expressionBody: boolean;
  selfBinding?: string | null;
}

interface AstNode {
  type?: string;
  range?: [number, number];
  start?: number;
  end?: number;
  async?: boolean;
  generator?: boolean;
  id?: { name?: unknown } | null;
  params?: AstNode[];
  body?: AstNode;
  name?: unknown;
  [key: string]: unknown;
}

function nodeRange(node: AstNode): [number, number] {
  if (Array.isArray(node.range)) return node.range;
  return [typeof node.start === 'number' ? node.start : 0, typeof node.end === 'number' ? node.end : 0];
}

function childNodes(node: AstNode): AstNode[] {
  const children: AstNode[] = [];
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object' && typeof (item as AstNode).type === 'string') {
          children.push(item as AstNode);
        }
      }
    } else if (value && typeof value === 'object' && typeof (value as AstNode).type === 'string') {
      children.push(value as AstNode);
    }
  }
  return children;
}

function collectPatternNames(node: AstNode | null | undefined, names: Set<string>): void {
  if (!node) return;
  switch (node.type) {
    case 'Identifier':
      if (typeof node.name === 'string') names.add(node.name);
      break;
    case 'AssignmentPattern':
      collectPatternNames(node.left as AstNode | undefined, names);
      break;
    case 'RestElement':
      collectPatternNames(node.argument as AstNode | undefined, names);
      break;
    case 'ArrayPattern':
      for (const element of (node.elements as (AstNode | null)[] | undefined) ?? []) {
        collectPatternNames(element, names);
      }
      break;
    case 'ObjectPattern':
      for (const property of (node.properties as AstNode[] | undefined) ?? []) {
        if (property.type === 'RestElement') collectPatternNames(property.argument as AstNode | undefined, names);
        else collectPatternNames(property.value as AstNode | undefined, names);
      }
      break;
  }
}

function collectVarNames(node: AstNode, names: Set<string>): void {
  if (!node || ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type ?? '')) {
    return;
  }
  if (node.type === 'VariableDeclaration' && node.kind === 'var') {
    for (const declarator of (node.declarations as AstNode[] | undefined) ?? []) {
      collectPatternNames(declarator.id, names);
    }
  }
  for (const child of childNodes(node)) collectVarNames(child, names);
}

function shadowedNames(fn: AstNode): Set<string> {
  const names = new Set<string>();
  for (const param of fn.params ?? []) collectPatternNames(param, names);
  const body = fn.body;
  if (body?.type === 'BlockStatement') {
    for (const statement of (body.body as AstNode[] | undefined) ?? []) {
      if (statement.type === 'VariableDeclaration') {
        for (const declarator of (statement.declarations as AstNode[] | undefined) ?? []) {
          collectPatternNames(declarator.id, names);
        }
      } else if (statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') {
        const id = statement.id as AstNode | undefined;
        if (typeof id?.name === 'string') names.add(id.name);
      }
    }
    collectVarNames(body, names);
  }
  return names;
}

function parseFunctionNode(source: string): { fn: AstNode; offset: number } | null {
  try {
    const wrapped = `(${source}\n)`;
    const ast = parse(wrapped, { ecmaVersion: 'latest', sourceType: 'script', range: true }) as unknown as {
      body?: { type?: string; expression?: AstNode }[];
    };
    const statement = ast.body?.[0];
    const expression = statement?.type === 'ExpressionStatement' ? statement.expression : undefined;
    if (expression?.type === 'FunctionExpression' || expression?.type === 'ArrowFunctionExpression') {
      return { fn: expression, offset: 1 };
    }
  } catch {
    // Not an expression by itself; method shorthand is checked below.
  }

  try {
    const wrapped = `({${source}\n})`;
    const ast = parse(wrapped, { ecmaVersion: 'latest', sourceType: 'script', range: true }) as unknown as {
      body?: { type?: string; expression?: AstNode }[];
    };
    const statement = ast.body?.[0];
    const expression = statement?.type === 'ExpressionStatement' ? statement.expression : undefined;
    if (expression?.type === 'ObjectExpression') {
      const properties = (expression.properties as AstNode[] | undefined) ?? [];
      if (properties.length === 1) {
        const property = properties[0]!;
        const value = property.value as AstNode | undefined;
        if (
          property.type === 'Property' &&
          property.method === true &&
          property.kind === 'init' &&
          value?.type === 'FunctionExpression'
        ) {
          return { fn: value, offset: 2 };
        }
      }
    }
  } catch {
    // Not a method shorthand either.
  }
  return null;
}

export function parseFunctionSource(source: string): ParsedFunctionSource | null {
  const text = source.trim();
  if (!text) return null;
  const parsed = parseFunctionNode(text);
  if (!parsed) return null;
  const { fn, offset } = parsed;
  if (fn.generator) return null;
  const params = fn.params ?? [];
  let paramsText = '';
  if (params.length > 0) {
    const first = params[0]!;
    const last = params[params.length - 1]!;
    paramsText = text.slice(nodeRange(first)[0] - offset, nodeRange(last)[1] - offset);
  }
  const async = Boolean(fn.async);
  const body = fn.body;
  if (!body) return null;
  const [bodyStart, bodyEnd] = nodeRange(body);
  if (body.type === 'BlockStatement') {
    const bodyText = text.slice(bodyStart + 1 - offset, bodyEnd - 1 - offset);
    let selfBinding: string | null = null;
    if (fn.type === 'FunctionExpression' && fn.id && typeof fn.id.name === 'string') {
      const name = fn.id.name;
      if (!shadowedNames(fn).has(name)) {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pattern = new RegExp(`(?:^|[^A-Za-z0-9_$])${escaped}(?:$|[^A-Za-z0-9_$])`);
        if (pattern.test(bodyText) || pattern.test(paramsText)) selfBinding = name;
      }
    }
    return { async, params: paramsText, body: bodyText, expressionBody: false, selfBinding };
  }
  return {
    async,
    params: paramsText,
    body: text.slice(bodyStart - offset, bodyEnd - offset).trim(),
    expressionBody: true,
    selfBinding: null,
  };
}

import { expect, test } from 'rstack/test';
import { parseFunctionSource, type ParsedFunctionSource } from '../../src/function-source.ts';

function mustParse(source: string): ParsedFunctionSource {
  const parsed = parseFunctionSource(source);
  if (!parsed) throw new Error('expected a parsed function');
  return parsed;
}

test('named function declaration', () => {
  const parsed = mustParse(`function doLogWork(args, util) {
  console.log(prefix, args.MESSAGE);
}`);
  expect(parsed.async).toBe(false);
  expect(parsed.params).toBe('args, util');
  expect(parsed.body).toMatch(/console\.log/);
});

test('anonymous function expression', () => {
  const parsed = mustParse(`function (a = 1) {
  return a;
}`);
  expect(parsed.async).toBe(false);
  expect(parsed.params).toBe('a = 1');
});

test('async function', () => {
  const parsed = mustParse(`async function fetchX() {
  return 1;
}`);
  expect(parsed.async).toBe(true);
  expect(parsed.params).toBe('');
});

test('arrow with block body', () => {
  const parsed = mustParse(`(a, b) => {
  return a + b;
}`);
  expect(parsed.async).toBe(false);
  expect(parsed.params).toBe('a, b');
  expect(parsed.expressionBody).toBe(false);
});

test('arrow with expression body', () => {
  const parsed = mustParse(`(a) => a * 2`);
  expect(parsed.params).toBe('a');
  expect(parsed.expressionBody).toBe(true);
  expect(parsed.body).toBe('a * 2');
});

test('async arrow', () => {
  const parsed = mustParse(`async (x) => {
  return await x;
}`);
  expect(parsed.async).toBe(true);
  expect(parsed.params).toBe('x');
});

test('bare single-parameter arrow', () => {
  const parsed = mustParse(`x => x + 1`);
  expect(parsed.params).toBe('x');
  expect(parsed.expressionBody).toBe(true);
  expect(parsed.body).toBe('x + 1');
});

test('bare single-parameter arrow with block body', () => {
  const parsed = mustParse(`value => {
  return value * 2;
}`);
  expect(parsed.async).toBe(false);
  expect(parsed.params).toBe('value');
  expect(parsed.expressionBody).toBe(false);
  expect(parsed.body).toMatch(/return value \* 2;/);
});

test('params with default object braces', () => {
  const parsed = mustParse(`function f({ VALUE }, util = {}) {
  return VALUE;
}`);
  expect(parsed.params).toBe('{ VALUE }, util = {}');
});

test('returns null for non-function source', () => {
  expect(parseFunctionSource('const x = 1')).toBe(null);
});

test('rejects generator declarations', () => {
  expect(
    parseFunctionSource(`function* gen() {
  yield 1;
}`),
  ).toBe(null);
});

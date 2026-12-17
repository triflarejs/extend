import { expect, test, beforeEach, afterEach } from 'rstack/test';
import { resolveApiUrl } from '../../src/api.ts';
import { signInMessage } from '../../src/remote.ts';

const product = { marketplace: { apiUrl: 'https://public.example/api/v1' } };
const saved = { apiUrl: 'http://localhost:3000/v1', namespace: 'demo' };

let previousApi: string | undefined;
beforeEach(() => {
  previousApi = process.env.TRIFLARE_API;
  delete process.env.TRIFLARE_API;
});
afterEach(() => {
  if (previousApi === undefined) delete process.env.TRIFLARE_API;
  else process.env.TRIFLARE_API = previousApi;
});

test('a saved sign-in is the default when nothing else names an instance', () => {
  expect(resolveApiUrl(product, null, saved)).toBe('http://localhost:3000/v1');
  expect(resolveApiUrl(product, null, null)).toBe('https://public.example/api/v1');
});

test('the flag and the environment beat the saved sign-in', () => {
  expect(resolveApiUrl(product, 'https://flag.example/v1', saved)).toBe('https://flag.example/v1');

  process.env.TRIFLARE_API = 'https://env.example/v1';
  expect(resolveApiUrl(product, null, saved)).toBe('https://env.example/v1');
  expect(resolveApiUrl(product, null, null)).toBe('https://env.example/v1');
});

test('trailing slashes are dropped so paths do not double up', () => {
  expect(resolveApiUrl(product, 'http://localhost:3000/v1///', null)).toBe('http://localhost:3000/v1');
});

test('only https, or http to a loopback host', () => {
  expect(() => resolveApiUrl(product, 'http://marketplace.example/v1', null)).toThrow(/https/);
  expect(() => resolveApiUrl(product, 'ftp://marketplace.example/v1', null)).toThrow(/https/);
  expect(resolveApiUrl(product, 'http://127.0.0.1:8080/v1', null)).toBe('http://127.0.0.1:8080/v1');
  expect(resolveApiUrl(product, 'http://[::1]:8080/v1', null)).toBe('http://[::1]:8080/v1');
});

test('a URL that does not parse is refused', () => {
  expect(() => resolveApiUrl(product, 'not a url', null)).toThrow(/valid marketplace URL/);
});

test('a sign-in for another instance says so instead of claiming you are signed out', () => {
  expect(signInMessage({ expired: false, credentials: saved }, 'https://public.example/api/v1')).toMatch(
    /saved sign-in is for http:\/\/localhost:3000\/v1/,
  );
  expect(signInMessage({ expired: false, credentials: null }, 'http://localhost:3000/v1')).toMatch(/not signed in/);
  expect(signInMessage({ expired: true, credentials: saved }, 'http://localhost:3000/v1')).toMatch(/expired/);
});

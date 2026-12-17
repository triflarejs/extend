import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Credentials, ExtendProduct } from './types.ts';

const LOCK_RETRY_MS = 10;
const LOCK_TIMEOUT_MS = 5000;
const STALE_LOCK_MS = 30000;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function credentialsPath(product: ExtendProduct): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(base, product.marketplace.configDirectory, 'credentials.json');
}

export function withCredentialsLock<T>(product: ExtendProduct, action: () => T): T {
  const path = credentialsPath(product);
  const lockPath = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const descriptor = openSync(lockPath, 'wx', 0o600);
      closeSync(descriptor);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const stats = statSync(lockPath);
        if (Date.now() - stats.mtimeMs > STALE_LOCK_MS) {
          rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`We couldn't lock your saved sign-in at ${path} because another process held it.`, {
          cause: error,
        });
      }
      sleepSync(LOCK_RETRY_MS);
    }
  }
  try {
    return action();
  } finally {
    rmSync(lockPath, { force: true });
  }
}

export function readCredentials(product: ExtendProduct): Credentials | null {
  const path = credentialsPath(product);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    throw new Error(`We couldn't read your saved sign-in at ${path}: ${message(error)}`, {
      cause: error,
    });
  }
  try {
    return JSON.parse(text) as Credentials;
  } catch (error) {
    throw new Error(`Your saved sign-in at ${path} isn't valid JSON: ${message(error)}`, {
      cause: error,
    });
  }
}

export function writeCredentials(product: ExtendProduct, credentials: Credentials): string {
  const path = credentialsPath(product);
  return withCredentialsLock(product, () => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
    return path;
  });
}

export function clearCredentials(product: ExtendProduct): void {
  rmSync(credentialsPath(product), { force: true });
}

export function clearCredentialsIfUnchanged(product: ExtendProduct, expected: Credentials): 'removed' | 'changed' {
  return withCredentialsLock(product, () => {
    const current = readCredentials(product);
    if (!current) return 'removed';
    if (
      current.token !== expected.token ||
      current.kind !== expected.kind ||
      current.apiUrl !== expected.apiUrl ||
      current.issuedAt !== expected.issuedAt
    ) {
      return 'changed';
    }
    clearCredentials(product);
    return 'removed';
  });
}

import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Credentials, ExtendProduct, PendingRevocation } from './types.ts';

const LOCK_RETRY_MS = 10;
const LOCK_TIMEOUT_MS = 5000;
const STALE_LOCK_MS = 30000;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function parseLockOwner(content: string): { pid: number } | null {
  const match = /^(\d+):/.exec(content.trim());
  if (!match) return null;
  const pid = Number(match[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? { pid } : null;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
}

function isStaleLock(content: string, mtimeMs: number): boolean {
  const owner = parseLockOwner(content);
  if (owner) return !processIsAlive(owner.pid);
  return Date.now() - mtimeMs > STALE_LOCK_MS;
}

function restoreClaimedLock(source: string, lockPath: string): void {
  try {
    linkSync(source, lockPath);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') {
      try {
        renameSync(source, lockPath);
      } catch (renameError) {
        if (errorCode(renameError) !== 'ENOENT') throw renameError;
      }
      return;
    }
  }
  try {
    unlinkSync(source);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
}

function claimLockPath(lockPath: string, label: string): string | null {
  const claimPath = `${lockPath}.${label}-${process.pid}-${randomUUID()}`;
  try {
    renameSync(lockPath, claimPath);
    return claimPath;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

function removeOwnedLock(lockPath: string, owner: string): void {
  let snapshot: string;
  try {
    snapshot = readFileSync(lockPath, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    throw error;
  }
  if (snapshot !== owner) return;
  const claimPath = claimLockPath(lockPath, 'release');
  if (!claimPath) return;
  let claimed: string;
  try {
    claimed = readFileSync(claimPath, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    restoreClaimedLock(claimPath, lockPath);
    throw error;
  }
  if (claimed !== owner) {
    restoreClaimedLock(claimPath, lockPath);
    return;
  }
  try {
    unlinkSync(claimPath);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
}

function recoverStaleLock(lockPath: string, staleContent: string): void {
  const claimPath = claimLockPath(lockPath, 'stale');
  if (!claimPath) return;
  let claimed: string;
  try {
    claimed = readFileSync(claimPath, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    restoreClaimedLock(claimPath, lockPath);
    throw error;
  }
  if (claimed !== staleContent) {
    restoreClaimedLock(claimPath, lockPath);
    return;
  }
  try {
    unlinkSync(claimPath);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function writeJsonAtomic(path: string, value: unknown): void {
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tempPath, 0o600);
    renameSync(tempPath, path);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

export function credentialsPath(product: ExtendProduct): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(base, product.marketplace.configDirectory, 'credentials.json');
}

export function pendingRevocationsPath(product: ExtendProduct): string {
  return `${credentialsPath(product)}.revocations.json`;
}

export function withCredentialsLock<T>(product: ExtendProduct, action: () => T): T {
  const path = credentialsPath(product);
  const lockPath = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const owner = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let contention: unknown = null;
  for (;;) {
    const candidatePath = `${lockPath}.${process.pid}-${randomUUID()}.candidate`;
    let acquired = false;
    try {
      writeFileSync(candidatePath, owner, { encoding: 'utf8', mode: 0o600 });
      try {
        linkSync(candidatePath, lockPath);
        acquired = true;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
        contention = error;
      }
    } finally {
      rmSync(candidatePath, { force: true });
    }
    if (acquired) break;
    try {
      const lockDescriptor = openSync(lockPath, 'r');
      let staleContent: string | null = null;
      try {
        const stats = fstatSync(lockDescriptor);
        const content = readFileSync(lockDescriptor, 'utf8');
        if (isStaleLock(content, stats.mtimeMs)) staleContent = content;
      } finally {
        closeSync(lockDescriptor);
      }
      if (staleContent !== null) recoverStaleLock(lockPath, staleContent);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    if (Date.now() >= deadline) {
      throw new Error(`We couldn't lock your saved sign-in at ${path} because another process held it.`, {
        cause: contention,
      });
    }
    sleepSync(LOCK_RETRY_MS);
  }
  try {
    return action();
  } finally {
    removeOwnedLock(lockPath, owner);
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
    writeJsonAtomic(path, credentials);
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

function isPendingRevocation(value: unknown): value is PendingRevocation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.apiUrl === 'string' &&
    typeof record.token === 'string' &&
    (record.kind === 'session' || record.kind === 'token')
  );
}

export function readPendingRevocations(product: ExtendProduct): PendingRevocation[] {
  const path = pendingRevocationsPath(product);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw new Error(`We couldn't read pending sign-out records at ${path}: ${message(error)}`, {
      cause: error,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`The pending sign-out records at ${path} aren't valid JSON: ${message(error)}`, {
      cause: error,
    });
  }
  if (!Array.isArray(parsed) || parsed.some((entry) => !isPendingRevocation(entry))) {
    throw new Error(`The pending sign-out records at ${path} have an invalid format.`);
  }
  return parsed as PendingRevocation[];
}

export function updatePendingRevocations(
  product: ExtendProduct,
  mutate: (current: PendingRevocation[]) => PendingRevocation[],
): PendingRevocation[] {
  return withCredentialsLock(product, () => {
    const path = pendingRevocationsPath(product);
    const next = mutate(readPendingRevocations(product));
    if (next.length === 0) {
      rmSync(path, { force: true });
      return next;
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try {
      writeJsonAtomic(path, next);
    } catch (error) {
      throw new Error(`We couldn't save the pending sign-out records at ${path}: ${message(error)}`, {
        cause: error,
      });
    }
    return next;
  });
}

function sameRevocation(left: PendingRevocation, right: PendingRevocation): boolean {
  return left.apiUrl === right.apiUrl && left.token === right.token;
}

export function recordPendingRevocation(product: ExtendProduct, revocation: PendingRevocation): void {
  updatePendingRevocations(product, (current) =>
    current.some((entry) => sameRevocation(entry, revocation)) ? current : [...current, revocation],
  );
}

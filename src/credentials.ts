import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Credentials, ExtendProduct } from './types.ts';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function credentialsPath(product: ExtendProduct): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(base, product.marketplace.configDirectory, 'credentials.json');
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
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

export function clearCredentials(product: ExtendProduct): void {
  rmSync(credentialsPath(product), { force: true });
}

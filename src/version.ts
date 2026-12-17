import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The package manifest is the only version source.
const packageJson = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
  version?: unknown;
};

if (typeof packageJson.version !== 'string' || packageJson.version.trim() === '') {
  throw new Error('package.json must define a version');
}

export const version = packageJson.version;

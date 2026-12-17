import { apiRequest, resolveApiUrl, savedCredentials, tokenFor } from './api.ts';
import { EXTENSION_ID_PATTERN } from './validate.ts';
import type { ExtendProduct, ProjectConfig } from './types.ts';

export interface RemoteValues {
  api?: string | null;
  token?: string | null;
  namespace?: string | null;
}

export interface RemoteContext {
  apiUrl: string;
  token: string;
  namespace: string;
}

const NAMESPACE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export function isValidNamespace(value: string): boolean {
  return NAMESPACE_PATTERN.test(value);
}

export interface Whoami {
  namespace: string;
  displayName?: string;
  role?: string;
  termsAcceptedVersion?: string | null;
}

export async function whoami(apiUrl: string, token: string): Promise<Whoami> {
  const { data } = await apiRequest<Whoami>(apiUrl, '/me', { token });
  return data;
}

export function signInMessage(
  { expired, credentials }: { expired?: boolean; credentials?: { apiUrl?: string } | null },
  apiUrl: string,
): string {
  if (expired) return "Your saved sign-in has expired. Run 'extend login' again.";
  if (credentials?.apiUrl) {
    return `Your saved sign-in is for ${credentials.apiUrl}. Run 'extend login --api ${apiUrl}' to sign in here.`;
  }
  return "You're not signed in. Run 'extend login' first, or set TRIFLARE_TOKEN.";
}

export async function remoteContext(product: ExtendProduct, values: RemoteValues): Promise<RemoteContext> {
  const credentials = savedCredentials(product);
  const apiUrl = resolveApiUrl(product, values.api, credentials, values.token);
  const { token, expired, credentials: active } = tokenFor(product, values, apiUrl, credentials);
  if (!token) throw new Error(signInMessage({ ...(expired !== undefined && { expired }), credentials }, apiUrl));
  const namespace = values.namespace ?? active?.namespace ?? (await whoami(apiUrl, token)).namespace;
  if (typeof namespace !== 'string' || !isValidNamespace(namespace)) {
    throw new Error(`"${String(namespace)}" isn't a valid namespace.`);
  }
  return { apiUrl, token, namespace };
}

export function extensionIdFrom(config: ProjectConfig): string {
  const id = config.extension?.id;
  if (typeof id !== 'string' || !EXTENSION_ID_PATTERN.test(id)) {
    throw new Error('Your config needs an "extension.id" of lowercase letters and digits, at most 64 characters.');
  }
  return id;
}

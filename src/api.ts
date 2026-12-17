import { readCredentials } from './credentials.ts';
import type { Credentials, ExtendProduct, MarketplaceProblem } from './types.ts';

export interface MarketplaceErrorOptions {
  status?: number;
  problem?: MarketplaceProblem | null;
  requestId?: string | null;
}

export class MarketplaceError extends Error {
  status: number;
  problem: MarketplaceProblem | null;
  requestId: string | null;

  constructor(message: string, options: MarketplaceErrorOptions = {}) {
    super(message);
    this.name = 'MarketplaceError';
    this.status = options.status ?? 0;
    this.problem = options.problem ?? null;
    this.requestId = options.requestId ?? null;
  }
}

interface ApiProduct {
  marketplace?: { apiUrl?: string };
}

interface CredentialsRef {
  apiUrl?: string;
}

export function resolveApiUrl(
  product: ApiProduct,
  flag: string | null | undefined,
  credentials?: CredentialsRef | null,
  token?: string | null,
): string {
  const explicitToken = Boolean(token || process.env.TRIFLARE_TOKEN);
  const url =
    flag ??
    process.env.TRIFLARE_API ??
    (explicitToken ? undefined : credentials?.apiUrl) ??
    product.marketplace?.apiUrl;
  if (typeof url !== 'string' || url.trim() === '') {
    throw new Error("We don't know which marketplace to talk to. Pass --api or set TRIFLARE_API.");
  }
  const trimmed = url.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("We couldn't use that endpoint because it isn't a valid marketplace URL.");
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('The marketplace URL must not include a username or password.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new Error('The marketplace URL must use https, except for localhost.');
  }
  return parsed.href.replace(/\/+$/, '');
}

const TOKEN_PATTERN = /^[\x21-\x7e]+$/;

export function isValidToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

function fieldLines(problem: MarketplaceProblem): string[] {
  if (!Array.isArray(problem.errors)) return [];
  return problem.errors.map((error) => {
    const at = error.pointer ?? error.field;
    const text = error.message ?? '';
    return at ? `${at}: ${text}` : text;
  });
}

function problemMessage(status: number, problem: unknown, headers: Headers): string {
  if (!problem || typeof problem !== 'object') return `The marketplace answered ${status}.`;
  const value = problem as MarketplaceProblem;
  const lines = [value.detail ?? value.title ?? `The marketplace answered ${status}.`];
  lines.push(...fieldLines(value));
  if (status === 429 && headers.get('retry-after')) {
    lines.push(`Try again in ${headers.get('retry-after')} seconds.`);
  }
  return lines.join('\n');
}

function transportError(baseUrl: string, error: unknown, timeoutMs: number): MarketplaceError {
  const err = error as {
    name?: string;
    message?: string;
    cause?: { code?: string; message?: string };
  };
  if (err.name === 'TimeoutError' || err.name === 'AbortError') {
    return new MarketplaceError(`The marketplace didn't answer within ${Math.round(timeoutMs / 1000)} seconds.`, {
      status: 0,
    });
  }
  const reason = err.cause?.code ?? err.cause?.message ?? err.message ?? 'unknown error';
  return new MarketplaceError(`We couldn't reach ${baseUrl}: ${reason}`, { status: 0 });
}

export interface ApiRequestOptions {
  method?: string;
  token?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  redirect?: 'follow' | 'error' | 'manual';
}

export interface ApiResponse<T = unknown> {
  status: number;
  data: T;
  headers: Headers;
  requestId: string | null;
}

function requestUrl(baseUrl: string, path: string): string {
  const url = new URL(baseUrl);
  const queryIndex = path.indexOf('?');
  const pathname = queryIndex === -1 ? path : path.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : path.slice(queryIndex + 1);
  const basePath = url.pathname.replace(/\/+$/, '');
  url.pathname = `${basePath}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
  if (queryIndex !== -1) url.search = query;
  return url.toString();
}

export async function apiRequest<T = unknown>(
  baseUrl: string,
  path: string,
  options: ApiRequestOptions = {},
): Promise<ApiResponse<T>> {
  const { method = 'GET', token = null, body, headers = {}, timeoutMs = 30000, redirect = 'error' } = options;

  const requestHeaders: Record<string, string> = { accept: 'application/json', ...headers };
  if (token) requestHeaders.authorization = `Bearer ${token}`;
  let payload: RequestInit['body'] | undefined;
  if (body instanceof Uint8Array) {
    payload = body as unknown as RequestInit['body'];
  } else if (body !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(requestUrl(baseUrl, path), {
      method,
      headers: requestHeaders,
      redirect,
      ...(payload !== undefined && { body: payload }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw transportError(baseUrl, error, timeoutMs);
  }

  const requestId = response.headers.get('x-request-id');
  const type = response.headers.get('content-type') ?? '';
  let data: unknown;
  try {
    if (type.includes('json')) {
      data = await response.json();
    } else {
      const text = await response.text();
      data = text === '' ? null : text;
    }
  } catch (error) {
    if (response.ok) {
      if (error instanceof SyntaxError) {
        throw new MarketplaceError('The marketplace sent a response that is not valid JSON.', {
          status: response.status,
          requestId,
        });
      }
      throw transportError(baseUrl, error, timeoutMs);
    }
    data = null;
  }

  if (!response.ok) {
    throw new MarketplaceError(problemMessage(response.status, data, response.headers), {
      status: response.status,
      problem: typeof data === 'object' && data !== null ? (data as MarketplaceProblem) : null,
      requestId,
    });
  }

  return {
    status: response.status,
    data: data as T,
    headers: response.headers,
    requestId,
  };
}

export function savedCredentials(product: ExtendProduct): Credentials | null {
  try {
    return readCredentials(product);
  } catch {
    return null;
  }
}

export interface TokenForResult {
  token: string | null;
  credentials: Credentials | null;
  expired?: boolean;
}

export function tokenFor(
  product: ExtendProduct,
  values: { token?: string | null },
  apiUrl: string,
  credentials: Credentials | null = savedCredentials(product),
): TokenForResult {
  const fromFlag = values.token || process.env.TRIFLARE_TOKEN;
  if (fromFlag) {
    if (!isValidToken(fromFlag)) throw new Error('The token is not valid.');
    return { token: fromFlag, credentials: null };
  }
  if (!credentials || credentials.apiUrl !== apiUrl) return { token: null, credentials };
  if (typeof credentials.token !== 'string' || !isValidToken(credentials.token)) {
    return { token: null, credentials };
  }
  if (credentials.expiresAt && Date.parse(credentials.expiresAt) <= Date.now()) {
    return { token: null, credentials, expired: true };
  }
  return { token: credentials.token, credentials };
}

export function extensionPath(namespace: string, id: string): string {
  return `/@${encodeURIComponent(namespace)}/${encodeURIComponent(id)}`;
}

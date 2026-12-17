import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { apiRequest, isValidToken, resolveApiUrl, MarketplaceError } from '../api.ts';
import {
  clearCredentialsIfUnchanged,
  readCredentials,
  readPendingRevocations,
  updatePendingRevocations,
} from '../credentials.ts';
import type { Credentials, ExtendProduct, PendingRevocation } from '../types.ts';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function targetKey(apiUrl: string, token: string): string {
  return `${apiUrl}\n${token}`;
}

interface LogoutTarget {
  entry: PendingRevocation;
  key: string;
}

export function logoutCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'logout',
    description: 'Sign out on this machine',
    run: async (ctx) => {
      let credentials: Credentials | null;
      let pending: PendingRevocation[];
      try {
        credentials = readCredentials(product);
        pending = readPendingRevocations(product);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_LOGOUT_READ', message: errorMessage(error) });
        return 1;
      }
      if (!credentials && pending.length === 0) {
        ctx.log.info("You're not signed in, so there's nothing to sign out of.");
        return 0;
      }

      const targets: LogoutTarget[] = [];
      const seen = new Set<string>();
      for (const entry of pending) {
        let apiUrl: string;
        try {
          apiUrl = resolveApiUrl(product, entry.apiUrl);
        } catch (error) {
          ctx.diagnostic({ severity: 'error', code: 'E_LOGOUT_URL', message: errorMessage(error) });
          return 1;
        }
        if (!isValidToken(entry.token)) continue;
        const key = targetKey(apiUrl, entry.token);
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({ entry: { apiUrl, token: entry.token, kind: entry.kind }, key });
      }

      let currentKey: string | null = null;
      if (credentials) {
        let apiUrl: string;
        try {
          apiUrl = resolveApiUrl(product, credentials.apiUrl ?? null);
        } catch (error) {
          ctx.diagnostic({ severity: 'error', code: 'E_LOGOUT_URL', message: errorMessage(error) });
          return 1;
        }
        if (typeof credentials.token === 'string' && isValidToken(credentials.token)) {
          currentKey = targetKey(apiUrl, credentials.token);
          if (!seen.has(currentKey)) {
            seen.add(currentKey);
            targets.push({
              entry: {
                apiUrl,
                token: credentials.token,
                kind: credentials.kind === 'token' ? 'token' : 'session',
              },
              key: currentKey,
            });
          }
        }
      }

      const succeeded = new Set<string>();
      const failures: { target: LogoutTarget; message: string }[] = [];
      for (const target of targets) {
        const path = target.entry.kind === 'token' ? '/tokens/current' : '/sessions/current';
        try {
          await apiRequest(target.entry.apiUrl, path, { method: 'DELETE', token: target.entry.token });
          succeeded.add(target.key);
        } catch (error) {
          if (error instanceof MarketplaceError && error.status === 401) {
            succeeded.add(target.key);
          } else {
            failures.push({ target, message: errorMessage(error) });
          }
        }
      }

      let recordFailed = false;
      try {
        updatePendingRevocations(product, (current) => {
          const remaining = current.filter((entry) => {
            if (!isValidToken(entry.token)) return false;
            let apiUrl = entry.apiUrl;
            try {
              apiUrl = resolveApiUrl(product, entry.apiUrl);
            } catch {
              // Keep malformed records so we do not silently drop them.
              return true;
            }
            return !succeeded.has(targetKey(apiUrl, entry.token));
          });
          for (const failure of failures) {
            const key = failure.target.key;
            if (!remaining.some((entry) => targetKey(entry.apiUrl, entry.token) === key)) {
              remaining.push(failure.target.entry);
            }
          }
          return remaining;
        });
      } catch (error) {
        recordFailed = true;
        ctx.diagnostic({
          severity: 'error',
          code: 'E_LOGOUT_RECORD',
          message: `We couldn't save the sign-out retry record: ${errorMessage(error)}`,
        });
      }

      let outcome: 'none' | 'removed' | 'changed' = 'none';
      if (credentials && (currentKey === null || succeeded.has(currentKey))) {
        try {
          outcome = clearCredentialsIfUnchanged(product, credentials);
        } catch (error) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_LOGOUT_READ',
            message: `We couldn't re-read your saved sign-in, so it was left on this machine: ${errorMessage(error)}`,
          });
          return 1;
        }
        if (outcome === 'changed') {
          ctx.log.info('A newer sign-in was saved while signing out, so the new sign-in was kept.');
        }
      }

      if (failures.length > 0 || recordFailed) {
        if (failures.length > 0) {
          const detail = failures.map((failure) => failure.message).join('; ');
          ctx.diagnostic({
            severity: 'error',
            code: 'E_LOGOUT_API',
            message: `We couldn't end ${failures.length === 1 ? 'a sign-in' : 'these sign-ins'} on the server: ${detail}. This machine saved the sign-in to retry; run 'extend logout' again.`,
          });
        }
        return 1;
      }

      if (outcome === 'removed') {
        ctx.log.ok('Signed out. The saved sign-in is gone from this machine.');
      } else if (outcome === 'changed') {
        return 0;
      } else {
        ctx.log.ok('Signed out the earlier sign-in on the server.');
      }
      return 0;
    },
  });
}

import { spawn } from 'node:child_process';
import { defineCommand } from '@triflarejs/libconsole';
import type { Command } from '@triflarejs/libconsole';
import { resolveApiUrl, savedCredentials, tokenFor } from '../api.ts';
import { readProjectConfig, resolveConfigPath } from '../project.ts';
import { extensionIdFrom, isValidNamespace, whoami } from '../remote.ts';
import { configFlag, remoteFlags } from './flags.ts';
import type { ExtendProduct } from '../types.ts';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function webOrigin(product: ExtendProduct, apiUrl: string): string {
  const configured = product.marketplace.webUrl;
  if (configured && apiUrl === product.marketplace.apiUrl) return configured.replace(/\/+$/, '');
  return new URL(apiUrl).origin;
}

export function extensionPageUrl(product: ExtendProduct, apiUrl: string, namespace: string, id: string): string {
  return `${webOrigin(product, apiUrl)}/@${encodeURIComponent(namespace)}/${encodeURIComponent(id)}`;
}

function browserUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('The marketplace page URL is not valid.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('The marketplace page URL must use https.');
  }
  return parsed.href;
}

function openInBrowser(url: string): Promise<string | null> {
  let command: string;
  let args: string[];
  if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else if (process.platform === 'win32') {
    command = 'explorer.exe';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }
  return new Promise((finish) => {
    let settled = false;
    const done = (failure: string | null): void => {
      if (settled) return;
      settled = true;
      finish(failure);
    };
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore' });
      child.once('error', (error) => done(error.message));
      child.once('spawn', () => {
        child.unref();
        done(null);
      });
    } catch (error) {
      done(errorMessage(error));
    }
  });
}

export function openCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'open',
    description: "Open this extension's page on the marketplace",
    flags: {
      config: configFlag(product),
      ...remoteFlags(),
      print: { type: 'boolean', description: 'Print the link without opening a browser' },
    },
    run: async (ctx) => {
      const configPath = resolveConfigPath(product, ctx.flags.config);
      let config;
      try {
        config = readProjectConfig(configPath);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_OPEN_CONFIG', message: errorMessage(error) });
        return 1;
      }

      let id: string;
      try {
        id = extensionIdFrom(config);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_OPEN_ID', message: errorMessage(error) });
        return 1;
      }

      const credentials = savedCredentials(product);
      let apiUrl: string;
      try {
        apiUrl = resolveApiUrl(product, ctx.flags.api, credentials, ctx.flags.token);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_OPEN_URL', message: errorMessage(error) });
        return 1;
      }

      let namespace = ctx.flags.namespace;
      if (!namespace) {
        const { token, credentials: active } = tokenFor(product, ctx.flags, apiUrl, credentials);
        namespace = active && active.apiUrl === apiUrl ? active.namespace : undefined;
        if (!namespace && token) {
          try {
            namespace = (await whoami(apiUrl, token)).namespace;
          } catch (error) {
            ctx.diagnostic({ severity: 'error', code: 'E_OPEN_API', message: errorMessage(error) });
            return 1;
          }
        }
      }
      if (!namespace) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_OPEN_NAMESPACE',
          message:
            "We don't know which namespace this extension belongs to. Pass --namespace or sign in with 'extend login'.",
        });
        return 1;
      }
      if (!isValidNamespace(namespace)) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_OPEN_NAMESPACE',
          message: `"${namespace}" isn't a valid namespace.`,
        });
        return 1;
      }

      const url = extensionPageUrl(product, apiUrl, namespace, id);
      const meta = { url, namespace, id };
      ctx.log.info(url, { meta });

      if (ctx.flags.print) {
        ctx.log.ok(`Extension page for @${namespace}/${id}.`, { meta });
        return 0;
      }

      let target: string;
      try {
        target = browserUrl(url);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_OPEN_URL', message: errorMessage(error) });
        return 1;
      }
      const failure = await openInBrowser(target);
      if (failure) {
        ctx.diagnostic({
          severity: 'warning',
          code: 'W_OPEN_LAUNCH',
          message: `We couldn't open a browser: ${failure}. Open the link above yourself.`,
        });
        return 0;
      }
      ctx.log.ok(`Opened @${namespace}/${id} in your browser.`, { meta });
      return 0;
    },
  });
}

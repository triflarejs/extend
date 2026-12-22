import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import { defineCommand } from '@triflarejs/libconsole';
import type { Command, CommandContext } from '@triflarejs/libconsole';
import { apiRequest, extensionPath, MarketplaceError, type ApiResponse } from '../api.ts';
import { compileExtension } from '../compile.ts';
import { readCredentials } from '../credentials.ts';
import { BUMP_KINDS, bumpVersion, manifestFromProject, writeConfigVersion } from '../manifest.ts';
import { issue, issueFromError, reportIssues } from '../issues.ts';
import { parseProjectConfig, readProjectConfigText, resolveConfigPath } from '../project.ts';
import { collectFiles, projectRoot, publishTargets, readPackSettings, type PackedFile } from '../project-files.ts';
import { remoteContext, type RemoteContext } from '../remote.ts';
import { riskyPatternWarnings } from '../risky-patterns.ts';
import { createTarGzip } from '../tar.ts';
import { validateProject } from '../validate.ts';
import { configFlag, remoteFlags } from './flags.ts';
import type { ArchiveEntry, ExtendProduct, Project } from '../types.ts';

const RETRY_DELAY_MS = 1000;
// The marketplace reads the project config as extend.yaml, whatever name the
// local project uses. Publish names the uploaded config entry this way.
const PUBLISHED_CONFIG_FILENAME = 'extend.yaml';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function kib(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asMarketplaceError(error: unknown): MarketplaceError {
  if (error instanceof MarketplaceError) return error;
  return new MarketplaceError(errorMessage(error));
}

async function checkLocally<F, A>(
  product: ExtendProduct,
  configPath: string,
  ctx: CommandContext<F, A>,
): Promise<Project | null> {
  const result = await validateProject(configPath);
  reportIssues(ctx, 'warning', 'W_VALIDATE', result.warningIssues);
  if (!result.ok || !result.project) {
    ctx.log.error("We couldn't publish this project yet:");
    reportIssues(ctx, 'error', 'E_VALIDATE', result.errorIssues);
    return null;
  }
  let compiled: string;
  try {
    compiled = compileExtension(result.project, product);
  } catch (error) {
    const item = issueFromError(error);
    ctx.diagnostic({
      severity: 'error',
      code: 'E_COMPILE',
      message: `We couldn't finish building your extension: ${item.message}`,
      ...(item.location && { location: item.location }),
      ...(item.source !== undefined && { source: item.source }),
    });
    return null;
  }
  reportIssues(
    ctx,
    'warning',
    'W_RISKY',
    riskyPatternWarnings(compiled).map((message) => issue(message)),
  );
  return result.project;
}

function sameFileSnapshot(left: Map<string, PackedFile>, right: Map<string, PackedFile>): boolean {
  if (left.size !== right.size) return false;
  for (const [name, file] of left) {
    const other = right.get(name);
    if (!other || !file.data.equals(other.data) || Boolean(file.executable) !== Boolean(other.executable)) {
      return false;
    }
  }
  return true;
}

function archivedPackageJson<F, A>(data: Buffer, ctx: CommandContext<F, A>): Buffer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data.toString('utf8'));
  } catch (error) {
    throw new Error(`Your package.json isn't valid JSON: ${errorMessage(error)}`, { cause: error });
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Your package.json must contain a JSON object.');
  }
  const packageJson = parsed as Record<string, unknown>;
  if (packageJson.type === 'commonjs') {
    throw new Error(
      'Your package.json marks this project as CommonJS, but the marketplace builds entry points as ES modules. Change "type" to "module" and use import/export, then publish again.',
    );
  }
  if (packageJson.type !== 'module') {
    ctx.log.warn(
      'The uploaded package.json gets "type": "module" added, which the registry needs to build it. Your file is unchanged.',
    );
    packageJson.type = 'module';
  }
  return Buffer.from(`${JSON.stringify(packageJson, null, 2)}\n`);
}

function archivedConfigVersion(data: Buffer, version: string): Buffer {
  const text = data.toString('utf8');
  const document = parseDocument(text);
  document.set('version', version);
  return Buffer.from(document.toString());
}

function archiveEntries<F, A>(
  files: Map<string, PackedFile>,
  ctx: CommandContext<F, A>,
  root: string,
  configPath: string,
  version: string,
): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  const configName = relative(root, configPath).split(sep).join('/');
  let packageJson: { data: Buffer; mtime: Date } | null = null;
  for (const [name, file] of files) {
    if (name === configName) continue;
    if (name === PUBLISHED_CONFIG_FILENAME) continue;
    if (name === 'package.json') {
      packageJson = { data: file.data, mtime: file.mtime };
      continue;
    }
    entries.push({ name, data: file.data, mtime: file.mtime, ...(file.executable ? { executable: true } : {}) });
  }
  const configFile = files.get(configName);
  if (configFile) {
    entries.push({
      name: PUBLISHED_CONFIG_FILENAME,
      data: archivedConfigVersion(configFile.data, version),
      mtime: configFile.mtime,
      ...(configFile.executable ? { executable: true } : {}),
    });
  }
  const data = packageJson ? archivedPackageJson(packageJson.data, ctx) : Buffer.from('{\n  "type": "module"\n}\n');
  entries.push({ name: 'package.json', data, mtime: packageJson?.mtime ?? new Date() });
  return entries.sort((left, right) => left.name.localeCompare(right.name));
}

function storedNamespace(product: ExtendProduct): string | null {
  try {
    return readCredentials(product)?.namespace ?? null;
  } catch {
    return null;
  }
}

function reportPublishError<F, A>(ctx: CommandContext<F, A>, error: unknown): void {
  const err = asMarketplaceError(error);
  const notes: string[] = [];
  if (err.problem?.buildLog) {
    notes.push("The registry's build said:", ...err.problem.buildLog.trimEnd().split('\n'));
  }
  if (err.requestId) notes.push(`Request id: ${err.requestId}`);
  ctx.diagnostic({
    severity: 'error',
    code: 'E_PUBLISH',
    message: err.message,
    ...(notes.length > 0 ? { notes } : {}),
  });
  if (err.status === 401) ctx.log.info("Run 'extend login' to sign in again.");
  if (err.status === 403 && /awaiting review/i.test(err.message)) {
    ctx.log.info('Only one version can wait for review at a time. Wait for a decision first.');
  }
}

interface PublishWarning {
  file: string;
  line: number;
  message: string;
}

interface PublishResponse {
  version?: string;
  status?: string;
  dist?: { downloadUrl?: string };
  warnings?: PublishWarning[];
}

export function publishCommand(product: ExtendProduct): Command {
  return defineCommand({
    name: 'publish',
    description: 'Upload your extension for review and release',
    flags: {
      config: configFlag(product),
      ...remoteFlags(),
      'dry-run': { type: 'boolean', description: 'Check everything and upload nothing' },
      bump: { type: 'string', choices: BUMP_KINDS, description: 'Bump the version before publishing' },
      tag: { type: 'string', description: 'Dist-tag to point at this version, such as "beta"' },
    },
    run: async (ctx) => {
      const configPath = resolveConfigPath(product, ctx.flags.config);
      const tag = typeof ctx.flags.tag === 'string' ? ctx.flags.tag : null;
      if (tag !== null && (tag === 'latest' || !/^[a-zA-Z0-9-]{1,30}$/.test(tag))) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PUBLISH_TAG',
          message: '--tag must be 1-30 letters, digits, or hyphens; "latest" is reserved.',
        });
        return 1;
      }
      let config;
      let settings;
      let configSnapshot: string;
      try {
        const read = readProjectConfigText(configPath);
        configSnapshot = read.text;
        config = read.config;
        settings = readPackSettings(config);
      } catch (error) {
        ctx.diagnostic({ severity: 'error', code: 'E_PUBLISH_CONFIG', message: errorMessage(error) });
        return 1;
      }

      let earlyManifestConfig = config;
      if (ctx.flags.bump) {
        const next = typeof config.version === 'string' ? bumpVersion(config.version, ctx.flags.bump) : null;
        if (!next) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_PUBLISH_BUMP',
            message: 'Set "version" to a SemVer version such as 1.2.0 before using --bump.',
          });
          return 1;
        }
        earlyManifestConfig = { ...config, version: next };
      }

      const earlyManifest = manifestFromProject(earlyManifestConfig);
      if (earlyManifest.errors.length > 0 || !earlyManifest.manifest) {
        ctx.log.error("We can't publish this project yet. Here's what we noticed:");
        for (const message of earlyManifest.errors) {
          ctx.diagnostic({ severity: 'error', code: 'E_PUBLISH_MANIFEST', message });
        }
        return 1;
      }

      let context: RemoteContext | null = null;
      if (!ctx.flags['dry-run']) {
        try {
          context = await remoteContext(product, ctx.flags);
        } catch (error) {
          ctx.diagnostic({ severity: 'error', code: 'E_PUBLISH_AUTH', message: errorMessage(error) });
          return 1;
        }
      }

      const root = projectRoot(configPath);
      const targets = publishTargets(config, settings, root, configPath);
      const beforeResult = collectFiles(root, targets);
      if (beforeResult.errors.length > 0) {
        ctx.log.error("We couldn't put your project together. Here's what we noticed:");
        for (const message of beforeResult.errors) {
          ctx.diagnostic({ severity: 'error', code: 'E_PUBLISH_FILES', message });
        }
        return 1;
      }

      const project = await checkLocally(product, configPath, ctx);
      if (!project) return 1;

      let latestConfigText: string;
      try {
        latestConfigText = readProjectConfigText(configPath).text;
      } catch (error) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PUBLISH_CHANGED',
          message: `We couldn't check your config again after validating it: ${errorMessage(error)}`,
        });
        return 1;
      }
      if (latestConfigText !== configSnapshot) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PUBLISH_CHANGED',
          message:
            'Your config file changed while we were checking the project, so nothing was uploaded. Run publish again.',
        });
        return 1;
      }

      const afterResult = collectFiles(root, targets);
      if (afterResult.errors.length > 0) {
        ctx.log.error("We couldn't put your project together. Here's what we noticed:");
        for (const message of afterResult.errors) {
          ctx.diagnostic({ severity: 'error', code: 'E_PUBLISH_FILES', message });
        }
        return 1;
      }
      if (!sameFileSnapshot(beforeResult.files, afterResult.files)) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PUBLISH_CHANGED',
          message:
            'Your project files changed while we were checking them, so nothing was uploaded. Run publish again.',
        });
        return 1;
      }
      const files = afterResult.files;

      const validatedConfig = project.config;
      const configName = relative(root, configPath).split(sep).join('/');
      const archivedConfig = files.get(configName);
      let archivedSnapshotMatches = false;
      if (archivedConfig) {
        try {
          archivedSnapshotMatches = isDeepStrictEqual(
            parseProjectConfig(archivedConfig.data.toString('utf8')),
            validatedConfig,
          );
        } catch {
          archivedSnapshotMatches = false;
        }
      }
      if (!archivedSnapshotMatches) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PUBLISH_CHANGED',
          message:
            'Your config file changed while we were checking the project, so nothing was uploaded. Run publish again.',
        });
        return 1;
      }
      let nextVersion: string | null = null;
      if (ctx.flags.bump) {
        const next =
          typeof validatedConfig.version === 'string' ? bumpVersion(validatedConfig.version, ctx.flags.bump) : null;
        if (!next) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_PUBLISH_BUMP',
            message: 'Set "version" to a SemVer version such as 1.2.0 before using --bump.',
          });
          return 1;
        }
        nextVersion = next;
      }
      const bumpedFrom: string | null = nextVersion === null ? null : (validatedConfig.version as string);
      const manifestConfig = nextVersion === null ? validatedConfig : { ...validatedConfig, version: nextVersion };
      const validatedManifest = manifestFromProject(manifestConfig);
      if (validatedManifest.errors.length > 0 || !validatedManifest.manifest) {
        ctx.log.error("We can't publish this project yet. Here's what we noticed:");
        for (const message of validatedManifest.errors) {
          ctx.diagnostic({ severity: 'error', code: 'E_PUBLISH_MANIFEST', message });
        }
        return 1;
      }
      const manifest = validatedManifest.manifest;

      let entries: ArchiveEntry[];
      let tarball: Buffer;
      try {
        entries = archiveEntries(files, ctx, root, configPath, manifest.version);
        tarball = createTarGzip(entries);
      } catch (error) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PUBLISH_READ',
          message: `We couldn't read your project files: ${errorMessage(error)}`,
        });
        return 1;
      }

      const limit = product.marketplace.maxSourceBytes ?? 1024 * 1024;
      if (tarball.length > limit) {
        ctx.diagnostic({
          severity: 'error',
          code: 'E_PUBLISH_SIZE',
          message: `Your project is ${kib(tarball.length)} compressed, and the registry takes at most ${kib(limit)}. ${files.size} files went in. Publish includes src by default; remove files you don't want to upload and try again.`,
        });
        return 1;
      }

      if (ctx.flags['dry-run']) {
        const prefix = ctx.flags.namespace ?? storedNamespace(product);
        const bumpNote = bumpedFrom ? ` (bumped from ${bumpedFrom})` : '';
        const dryRunConfigName = relative(root, configPath).split(sep).join('/');
        const fileNames = [...files.keys()]
          .map((name) => (name === dryRunConfigName ? PUBLISHED_CONFIG_FILENAME : name))
          .sort();
        ctx.log.info(`Files to publish (${fileNames.length}):\n${fileNames.map((name) => `  ${name}`).join('\n')}`, {
          meta: { files: fileNames },
        });
        ctx.log.ok(
          `Ready to publish ${prefix ? `@${prefix}/` : ''}${manifest.id}@${manifest.version}${bumpNote}: ${files.size} files, ${kib(tarball.length)}.`,
          {
            meta: {
              dryRun: true,
              namespace: prefix,
              id: manifest.id,
              version: manifest.version,
              ...(bumpedFrom && { bumpedFrom }),
              files: files.size,
              bytes: tarball.length,
            },
          },
        );
        return 0;
      }

      if (!context) return 1;
      const { apiUrl, token, namespace } = context;
      const spinner = ctx.spinner({ text: `Uploading @${namespace}/${manifest.id}@${manifest.version}...` });
      spinner.start();
      const idempotencyKey = randomUUID();
      let response: ApiResponse<PublishResponse> | undefined;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const uploadPath = `${extensionPath(namespace, manifest.id)}/versions${
            tag ? `?tag=${encodeURIComponent(tag)}` : ''
          }`;
          response = await apiRequest<PublishResponse>(apiUrl, uploadPath, {
            method: 'POST',
            token,
            body: tarball,
            headers: {
              'content-type': 'application/gzip',
              'idempotency-key': idempotencyKey,
            },
            timeoutMs: product.marketplace.publishTimeoutMs ?? 120000,
          });
          break;
        } catch (error) {
          const err = asMarketplaceError(error);
          if (attempt === 0 && (err.status === 0 || err.status >= 500)) {
            spinner.text('Retrying upload...');
            ctx.diagnostic({
              severity: 'warning',
              code: 'W_PUBLISH_RETRY',
              message: "That upload didn't finish. Trying once more with the same idempotency key.",
            });
            await sleep(RETRY_DELAY_MS);
            continue;
          }
          spinner.fail('Upload failed.');
          reportPublishError(ctx, error);
          return 1;
        }
      }
      if (!response) {
        spinner.fail('Upload failed.');
        return 1;
      }
      spinner.succeed('Upload complete.');

      const data = response.data;
      const body = data && typeof data === 'object' && !Array.isArray(data) ? data : null;
      const version = body?.version ?? manifest.version;
      const status = body?.status ?? 'unknown';
      const meta = {
        namespace,
        id: manifest.id,
        version,
        status,
        warnings: (body?.warnings ?? []).length,
        ...(tag ? { tag } : {}),
      };
      let versionFailed = false;
      if (bumpedFrom) {
        try {
          const current = readFileSync(configPath, 'utf8');
          if (current !== configSnapshot) {
            ctx.diagnostic({
              severity: 'warning',
              code: 'W_PUBLISH_BUMP',
              message: `Published ${version}, but ${configPath} changed while publishing, so we left it unchanged.`,
            });
            versionFailed = true;
          } else {
            writeConfigVersion(configPath, version);
            ctx.log.info(`Updated "version" in ${configPath} to ${version}.`);
          }
        } catch (error) {
          ctx.diagnostic({
            severity: 'error',
            code: 'E_PUBLISH_BUMP',
            message: `Published ${version}, but we couldn't update the version in ${configPath}: ${errorMessage(error)}`,
          });
          versionFailed = true;
        }
      }
      const origin = new URL(apiUrl).origin;
      const location = response.headers.get('location');
      const url = location ? new URL(location, origin).toString() : null;
      if (body?.status === 'pending') {
        ctx.log.ok(
          `Uploaded @${namespace}/${manifest.id}@${version}. It's waiting for review${url ? `: ${url}` : '.'}`,
          { meta: { ...meta, url } },
        );
        ctx.log.info("An account's first publish is reviewed before it goes live.");
      } else if (body?.status === 'published') {
        ctx.log.ok(`Published @${namespace}/${manifest.id}@${version}.`, { meta: { ...meta, url } });
        if (body.dist?.downloadUrl) ctx.log.info(body.dist.downloadUrl);
        else if (url) ctx.log.info(url);
      } else {
        ctx.log.ok(`Uploaded @${namespace}/${manifest.id}@${version}.`, { meta: { ...meta, url } });
        const options = Object.entries({
          namespace: ctx.flags.namespace,
          api: ctx.flags.api,
          config: ctx.flags.config,
        })
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
          .map(([name, value]) => `    --${name}: ${JSON.stringify(value)}`);
        if (options.length > 0) {
          ctx.log.info(
            [
              "  The marketplace didn't say whether it's live yet. Run `extend versions` with these option values to check (shown as JSON strings; quote them for your shell):",
              ...options,
            ].join('\n'),
          );
        } else {
          ctx.log.info("  The marketplace didn't say whether it's live yet. Run `extend versions` to check.");
        }
        if (ctx.flags.token) {
          ctx.log.info('  Set TRIFLARE_TOKEN to the token you used with --token before running it.');
        }
      }
      if (tag) {
        ctx.log.info(
          status === 'pending'
            ? `The tag "${tag}" is set when this version is approved.`
            : `The tag "${tag}" points at ${version}.`,
        );
      }
      for (const warning of body?.warnings ?? []) {
        ctx.diagnostic({
          severity: 'warning',
          code: 'W_PUBLISH',
          message: `${warning.file}:${warning.line} — ${warning.message}`,
        });
      }
      if (response.headers.get('idempotent-replayed')) {
        ctx.log.info('That upload replayed one that already finished, so nothing was published twice.');
      }
      return versionFailed ? 1 : 0;
    },
  });
}

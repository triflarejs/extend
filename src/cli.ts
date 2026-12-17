#!/usr/bin/env node
import { createCli } from '@triflarejs/libconsole';
import type { Cli } from '@triflarejs/libconsole';
import { loadExtendProduct } from './product.ts';
import { initCommand } from './commands/init.ts';
import { validateCommand } from './commands/validate.ts';
import { doctorCommand } from './commands/doctor.ts';
import { buildCommand } from './commands/build.ts';
import { devCommand } from './commands/dev.ts';
import { packCommand } from './commands/pack.ts';
import { loginCommand } from './commands/login.ts';
import { logoutCommand } from './commands/logout.ts';
import { whoamiCommand } from './commands/whoami.ts';
import { publishCommand } from './commands/publish.ts';
import { versionsCommand } from './commands/versions.ts';
import { unpublishCommand } from './commands/unpublish.ts';
import { tokenCommand } from './commands/token.ts';
import { openCommand } from './commands/open.ts';
import type { ExtendProduct } from './types.ts';

export function createExtendCli(product: ExtendProduct): Cli {
  return createCli({
    name: product.command,
    version: product.version,
    ...(product.tagline !== undefined && { description: product.tagline }),
    branding: product.branding,
    commands: [
      initCommand(product),
      buildCommand(product),
      devCommand(product),
      validateCommand(product),
      doctorCommand(product),
      packCommand(product),
      loginCommand(product),
      logoutCommand(product),
      whoamiCommand(product),
      publishCommand(product),
      versionsCommand(product),
      unpublishCommand(product),
      tokenCommand(product),
      openCommand(product),
    ],
  });
}

const product = await loadExtendProduct();
const cli = createExtendCli(product);
process.exitCode = await cli.run(process.argv.slice(2));

import { getProductSection } from '@triflarejs/libproduct';
import { loadOwnProductManifest } from '@triflarejs/libproduct/node';
import type { ProductManifest } from '@triflarejs/libproduct';
import type { Branding } from '@triflarejs/libconsole';
import type { ExtendProduct, MarketplaceSettings, ProductDefaults } from './types.ts';
import { version } from './version.ts';

const DEFAULT_MARKETPLACE: MarketplaceSettings = {
  apiUrl: 'https://marketplace.sdisk.us/api/v1',
  clientName: 'Triflare Extend',
  configDirectory: 'triflare',
  maxSourceBytes: 1048576,
  publishTimeoutMs: 120000,
};

const DEFAULT_DEFAULTS: ProductDefaults = {
  configFilename: 'extend.yml',
  outputDirectory: 'dist',
  devPort: 8000,
  tertiaryColor: '#D46C10',
};

function readMarketplace(manifest: ProductManifest): MarketplaceSettings {
  return getProductSection(manifest, 'marketplace', DEFAULT_MARKETPLACE);
}

function readDefaults(manifest: ProductManifest): ProductDefaults {
  return getProductSection(manifest, 'defaults', DEFAULT_DEFAULTS);
}

function buildBranding(manifest: ProductManifest): Branding {
  const colors: { primary?: string; secondary?: string } = {};
  if (manifest.theme.accent !== undefined) colors.primary = manifest.theme.accent;
  if (manifest.theme.accentSecondary !== undefined) {
    colors.secondary = manifest.theme.accentSecondary;
  }
  return {
    name: manifest.name,
    ...(manifest.command !== undefined && { binary: manifest.command }),
    ...(manifest.tagline !== undefined && { tagline: manifest.tagline }),
    version,
    ...(Object.keys(colors).length > 0 && { colors }),
  };
}

export async function loadExtendProduct(): Promise<ExtendProduct> {
  const { manifest } = await loadOwnProductManifest(import.meta.url);
  return {
    manifest,
    name: manifest.name,
    command: manifest.command ?? manifest.name.toLowerCase().replace(/\s+/g, '-'),
    version,
    ...(manifest.tagline !== undefined && { tagline: manifest.tagline }),
    ...(manifest.author !== undefined && { author: manifest.author }),
    ...(manifest.homepage !== undefined && { homepage: manifest.homepage }),
    branding: buildBranding(manifest),
    marketplace: readMarketplace(manifest),
    defaults: readDefaults(manifest),
  };
}

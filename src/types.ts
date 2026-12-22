import type { Branding } from '@triflarejs/libconsole';
import type { ProductManifest } from '@triflarejs/libproduct';

export type MarketplaceSettings = {
  apiUrl: string;
  webUrl?: string;
  configDirectory: string;
  maxSourceBytes: number;
  publishTimeoutMs: number;
};

export type ProductDefaults = {
  configFilename: string;
  outputDirectory: string;
  devPort: number;
};

export interface ExtendProduct {
  manifest: ProductManifest;
  name: string;
  command: string;
  version: string;
  tagline?: string;
  branding: Branding;
  marketplace: MarketplaceSettings;
  defaults: ProductDefaults;
}

export interface BlockArgumentConfig {
  type?: string;
  defaultValue?: unknown;
  menu?: string;
  dataURI?: unknown;
  flipRTL?: unknown;
  [key: string]: unknown;
}

export interface BlockConfig {
  opcode?: string;
  func?: string;
  blockType?: string;
  text?: string;
  arguments?: Record<string, BlockArgumentConfig>;
  hideFromPalette?: unknown;
  blockIconURI?: unknown;
  filter?: unknown;
  isDynamic?: unknown;
  isTerminal?: unknown;
  disableMonitor?: unknown;
  isEdgeActivated?: unknown;
  shouldRestartExistingThreads?: unknown;
  branchCount?: unknown;
  [key: string]: unknown;
}

export interface MenuConfig {
  items?: unknown;
  acceptReporters?: unknown;
  [key: string]: unknown;
}

export interface ExtensionConfig {
  id?: string;
  name?: string;
  className?: string;
  color1?: string;
  color2?: string;
  color3?: string;
  isUnsandboxed?: unknown;
  menus?: Record<string, unknown>;
  docsURI?: unknown;
  menuIconURI?: unknown;
  blockIconURI?: unknown;
  [key: string]: unknown;
}

export interface ProjectConfig {
  name?: string;
  version?: string;
  description?: string;
  author?: string;
  license?: string;
  category?: unknown;
  tags?: unknown;
  targets?: unknown;
  changelog?: unknown;
  publicSource?: unknown;
  entryPoint?: string;
  outputPath?: string;
  packaging?: unknown;
  pack?: unknown;
  build?: unknown;
  extension?: ExtensionConfig;
  blocks?: (BlockConfig | string)[];
  [key: string]: unknown;
}

export type HandlerFunction = (...args: never[]) => unknown;

export interface ProjectModule {
  blocks: Record<string, unknown>;
  methods?: Record<string, unknown>;
  setup?: unknown;
}

export interface Project {
  config: ProjectConfig;
  root: string;
  module: ProjectModule;
}

export interface SourceLocation {
  file: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  length?: number;
}

export interface Issue {
  message: string;
  location?: SourceLocation;
  source?: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  errorIssues: Issue[];
  warningIssues: Issue[];
  project: Project | null;
}

export interface BuildProductResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  errorIssues: Issue[];
  warningIssues: Issue[];
  project: Project | null;
  output?: string;
  config?: ProjectConfig;
}

export interface ArchiveEntry {
  name: string;
  data: Buffer;
  mtime: Date;
  executable?: boolean;
}

export interface Credentials {
  apiUrl: string;
  token: string;
  kind?: 'session' | 'token';
  namespace?: string;
  issuedAt?: string;
  expiresAt?: string | null;
}

export interface PendingRevocation {
  apiUrl: string;
  token: string;
  kind: 'session' | 'token';
}

export interface Manifest {
  id: string;
  name: string;
  version: string;
  license: string;
  description: string;
  author: string | null;
  category: string | null;
  tags: string[];
  targets: string[];
  changelog: string;
  publicSource: boolean;
}

export interface MarketplaceProblem {
  title?: string;
  detail?: string;
  error?: string;
  errors?: { pointer?: string; field?: string; message?: string }[];
  buildLog?: string;
  [key: string]: unknown;
}

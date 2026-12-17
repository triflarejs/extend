import type { ExtendProduct } from '../types.ts';

export function configFlag(product: ExtendProduct) {
  return {
    type: 'string',
    alias: 'c',
    description: 'Path to your config file',
    default: product.defaults.configFilename,
  } as const;
}

export const outFlag = {
  type: 'string',
  alias: 'o',
  description: 'Save to a specific location',
} as const;

export function remoteFlags() {
  return {
    api: { type: 'string', description: 'Marketplace API to talk to' },
    token: { type: 'string', description: 'Use a token instead of the saved sign-in' },
    namespace: { type: 'string', description: 'Act as an organization you own' },
  } as const;
}

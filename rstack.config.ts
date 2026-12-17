// Configuration guide: https://rstack.rs/config

import { define } from 'rstack';

define.test({
  testEnvironment: 'node',
  include: ['test/**/*.test.ts'],
  testTimeout: 30000,
});

define.lint(({ js, ts }) => [js.configs.recommended, ts.configs.recommendedTypeChecked]);

define.fmt({
  printWidth: 120,
  singleQuote: true,
  // Semantic Release writes * lists which the formatter updates, ignore this file
  ignorePatterns: ['CHANGELOG.md'],
});

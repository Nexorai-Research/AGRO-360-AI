import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'apps/web/src/vendor/**',
      'dist/**',
      'coverage/**',
      'docs/evidence/**',
      '.tmp-smoke/**',
      'services/ai/.venv/**',
      'apps/mobile/android/**',
      'apps/mobile/node_modules/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-explicit-any': 'off', // scripts parse untyped JSON (Keycloak admin API)
    },
  },
  {
    // Module boundary rules mirror tests/architecture: no drivers/SDKs and no deep imports inside business modules.
    files: ['modules/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: ['pg', 'pg-pool', 'ioredis', 'bullmq', 'axios'], patterns: ['**/modules/*/src/**', '**/packages/**'] }],
    },
  },
  { files: ['apps/web/**/*.js'], languageOptions: { globals: globals.browser } },
);

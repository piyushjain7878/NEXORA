// ESLint flat config for the whole monorepo.
// Formatting is Prettier's job; eslint-config-prettier switches off any rule that would conflict.
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default defineConfig([
  globalIgnores(['**/node_modules/', '**/dist/', '**/build/', '**/coverage/']),

  {
    name: 'nexora/base',
    files: ['**/*.{js,jsx}'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', caughtErrors: 'all', ignoreRestSiblings: true },
      ],
      eqeqeq: ['error', 'always'],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-implicit-coercion': 'error',
    },
  },

  {
    name: 'nexora/node',
    files: ['*.js', 'server/**/*.js'],
    languageOptions: { globals: { ...globals.node } },
  },

  {
    name: 'nexora/server-tests',
    files: ['server/tests/**/*.js', 'server/qa/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.jest } },
  },

  // Independent QA boundary: QA tests may only reach the application over HTTP through
  // qa/support. Importing implementation code from server/src would let a QA test depend on
  // implementation details rather than the published API contract.
  {
    name: 'nexora/qa-boundary',
    files: ['server/qa/**/*.js'],
    ignores: ['server/qa/support/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/src', '**/src/**'],
              message:
                'QA tests are black-box: use server/qa/support only, never server/src (see server/qa/README.md).',
            },
          ],
        },
      ],
    },
  },

  {
    name: 'nexora/client',
    files: ['client/**/*.{js,jsx}'],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },

  {
    name: 'nexora/client-tests',
    files: ['client/**/*.test.js', 'client/scripts/**/*.js'],
    languageOptions: { globals: { ...globals.node } },
  },

  {
    name: 'nexora/client-config',
    files: ['client/vite.config.js'],
    languageOptions: { globals: { ...globals.node } },
  },

  prettier,
]);

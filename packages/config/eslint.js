import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import noSyncedTableWrites from './eslint-rules/no-synced-table-writes.js';

const REACT_FILES = [
  'apps/web/**/*.{ts,tsx}',
  'packages/ui/**/*.{ts,tsx}',
  'packages/editor/**/*.{ts,tsx}',
  'packages/sync-react/**/*.{ts,tsx}',
];

/** Hex colours, px lengths and colour functions inside inline style values (esquery regex). */
const INLINE_STYLE_RAW_VALUE =
  '/#[0-9a-fA-F]{3,8}\\b|\\dpx\\b|\\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\\(/';
const INLINE_STYLE_MESSAGE =
  'Inline styles use tokens only (var(--…)): no hex, px or colour functions (design-system §5.4).';

/**
 * Synced tables (SPEC-002 §4.1) and the sync-log tables only the repo layer writes: the Drizzle
 * export and the SQL name. `apps/server/test/sync-lint.test.ts` checks this list against the
 * server's `SYNCED_MODELS`, so a new synced model can't be left out.
 */
export const SYNCED_TABLES = [
  { identifier: 'debugItems', name: 'debug_items' },
  { identifier: 'workspace', name: 'workspace' },
  { identifier: 'users', name: 'users' },
  { identifier: 'userPreferences', name: 'user_preferences' },
  { identifier: 'teams', name: 'teams' },
  { identifier: 'teamMemberships', name: 'team_memberships' },
  { identifier: 'workflowStatuses', name: 'workflow_statuses' },
  { identifier: 'labels', name: 'labels' },
  { identifier: 'issues', name: 'issues' },
  { identifier: 'issueContent', name: 'issue_content' },
  { identifier: 'issueHistory', name: 'issue_history' },
  { identifier: 'drafts', name: 'drafts' },
  { identifier: 'comments', name: 'comments' },
  { identifier: 'reactions', name: 'reactions' },
  { identifier: 'attachments', name: 'attachments' },
  { identifier: 'customViews', name: 'custom_views' },
  { identifier: 'viewDefaults', name: 'view_defaults' },
  { identifier: 'viewPreferences', name: 'view_preferences' },
  { identifier: 'favorites', name: 'favorites' },
  { identifier: 'issueRelations', name: 'issue_relations' },
  { identifier: 'cycles', name: 'cycles' },
  { identifier: 'projects', name: 'projects' },
  { identifier: 'projectTeams', name: 'project_teams' },
  { identifier: 'projectMembers', name: 'project_members' },
  { identifier: 'projectMilestones', name: 'project_milestones' },
  { identifier: 'projectContent', name: 'project_content' },
  { identifier: 'recents', name: 'recents' },
  { identifier: 'documents', name: 'documents' },
  { identifier: 'documentContent', name: 'document_content' },
  { identifier: 'resourceLinks', name: 'resource_links' },
  { identifier: 'templates', name: 'templates' },
  { identifier: 'subscriptions', name: 'subscriptions' },
  { identifier: 'notifications', name: 'notifications' },
  { identifier: 'syncLog', name: 'sync_log' },
  { identifier: 'syncState', name: 'sync_state' },
];

/**
 * `emojibase` and `emoji-mart` can fetch emoji data and sprites from a CDN (rule 5: no outbound
 * calls). The editor and picker use the bundled `emojibase-data` JSON only (SPEC-013 D22, AC-16).
 * `emojibase-data` is a different package name and stays allowed.
 */
export const EMOJI_LIBRARY_BAN = {
  paths: ['emojibase', 'emoji-mart'].map((name) => ({
    name,
    message:
      'This package can load emoji from a CDN. Use the bundled `emojibase-data` JSON (SPEC-013 D22).',
  })),
  patterns: [
    {
      group: ['emojibase/*', 'emoji-mart/*', '@emoji-mart/*'],
      message:
        'This package can load emoji from a CDN. Use the bundled `emojibase-data` JSON (SPEC-013 D22).',
    },
  ],
};

/**
 * The same ban for dynamic `import('emojibase')`, which `no-restricted-imports` doesn't see. It is a
 * `no-restricted-syntax` selector, so every config block that sets that rule must include it
 * (a later block replaces an earlier one's list).
 */
export const EMOJI_DYNAMIC_IMPORT_BAN = {
  selector: 'ImportExpression[source.value=/^(emojibase|emoji-mart|@emoji-mart)(\\/|$)/]',
  message:
    'This package can load emoji from a CDN. Use the bundled `emojibase-data` JSON (SPEC-013 D22).',
};

/**
 * The editor draws its React content through portals. TipTap's React renderers call `flushSync`
 * in the middle of a transaction, which runs the editor's pending `value` effect there and takes
 * the change being made back out: a typed letter and a chip went missing (PLAN-041 S4). jsdom
 * can't reproduce it, so no test would catch it coming back.
 */
const EDITOR_RENDER_MESSAGE =
  'Draw into the editor with a portal (mention/ChipPortals.tsx): flushSync inside a transaction drops the change being made.';
const EDITOR_RENDER_BAN = [
  {
    name: '@tiptap/react',
    importNames: ['ReactNodeViewRenderer', 'ReactRenderer'],
    message: EDITOR_RENDER_MESSAGE,
  },
  { name: 'react-dom', importNames: ['flushSync'], message: EDITOR_RENDER_MESSAGE },
];

/**
 * Surface ESLint flat config.
 * @param {{ rootDir: string }} options  rootDir = repository root (for typed linting).
 */
export function surfaceEslint({ rootDir }) {
  return defineConfig(
    {
      ignores: ['**/dist/**', '**/node_modules/**', '**/.turbo/**', '**/coverage/**', 'docs/**'],
    },
    js.configs.recommended,
    tseslint.configs.recommendedTypeChecked,
    {
      languageOptions: {
        parserOptions: { projectService: true, tsconfigRootDir: rootDir },
      },
      rules: {
        '@typescript-eslint/consistent-type-imports': 'error',
        '@typescript-eslint/no-unused-vars': [
          'error',
          { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
        ],
        '@typescript-eslint/switch-exhaustiveness-check': 'error',
        eqeqeq: ['error', 'smart'],
        'no-console': 'error',
        'no-restricted-imports': ['error', EMOJI_LIBRARY_BAN],
        'no-restricted-syntax': ['error', EMOJI_DYNAMIC_IMPORT_BAN],
      },
    },
    {
      // Plain JS config files are not part of any tsconfig.
      files: ['**/*.{js,cjs,mjs}'],
      extends: [tseslint.configs.disableTypeChecked],
      languageOptions: { globals: globals.node },
    },
    {
      // The landing page's script runs in the browser as a classic script (PLAN-018).
      files: ['apps/site/public/**/*.js'],
      languageOptions: { globals: globals.browser, sourceType: 'script' },
    },
    {
      files: ['apps/server/**/*.ts'],
      languageOptions: { globals: globals.node },
    },
    {
      files: REACT_FILES,
      extends: [reactHooks.configs.flat.recommended],
      languageOptions: { globals: globals.browser },
    },
    {
      files: ['packages/editor/src/**/*.{ts,tsx}'],
      rules: {
        // A later block replaces an earlier one's list, so the emoji ban is repeated.
        'no-restricted-imports': [
          'error',
          {
            paths: [...EMOJI_LIBRARY_BAN.paths, ...EDITOR_RENDER_BAN],
            patterns: EMOJI_LIBRARY_BAN.patterns,
          },
        ],
      },
    },
    {
      // AC-11 (lint part) for TSX: Stylelint covers CSS files, this covers inline `style={…}`.
      // Values must be tokens (var(--…)) or computed numbers, never hex, px or colour functions.
      files: [
        'apps/web/src/**/*.tsx',
        'packages/ui/src/**/*.tsx',
        'packages/editor/src/**/*.tsx',
        'packages/sync-react/src/**/*.tsx',
      ],
      rules: {
        'no-restricted-syntax': [
          'error',
          EMOJI_DYNAMIC_IMPORT_BAN,
          {
            selector: `JSXAttribute[name.name='style'] Literal[value=${INLINE_STYLE_RAW_VALUE}]`,
            message: INLINE_STYLE_MESSAGE,
          },
          {
            selector: `JSXAttribute[name.name='style'] TemplateElement[value.raw=${INLINE_STYLE_RAW_VALUE}]`,
            message: INLINE_STYLE_MESSAGE,
          },
        ],
      },
    },
    {
      // SPEC-013 §4.4, AC-10: the headless schema entry runs on the server. Its build has DOM
      // *types* (TipTap's declarations need them), so the compiler can't catch DOM globals; this
      // does. Node APIs are caught by the build (no Node types) and `editor-schema-headless`.
      files: ['packages/editor/src/schema/**/*.ts'],
      rules: {
        'no-restricted-globals': [
          'error',
          ...['window', 'document', 'navigator', 'DOMParser', 'self', 'location'].map((name) => ({
            name,
            message: 'The editor schema entry runs on the server, with no DOM.',
          })),
        ],
      },
    },
    {
      // AC-12 (SPEC-002): synced tables are written only by the repo layer.
      files: ['apps/server/src/**/*.ts'],
      ignores: ['apps/server/src/sync/repo.ts'],
      plugins: { surface: { rules: { 'no-synced-table-writes': noSyncedTableWrites } } },
      rules: { 'surface/no-synced-table-writes': ['error', { tables: SYNCED_TABLES }] },
    },
    prettier,
  );
}

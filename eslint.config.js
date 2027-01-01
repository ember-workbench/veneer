import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import ember from 'eslint-plugin-ember/recommended'
import emberTemplates from 'eslint-plugin-ember/configs/template-lint-migration'
import prettier from 'eslint-config-prettier'
import globals from 'globals'

// The Ember code. All the packages are plain TypeScript: only the blog of the benchmark and the apps
// of the browser tests of @veneer-ts/engines have templates.
const emberFiles = [
  'packages/{ember,engines,query-params,router,shims}/src/**/*.ts',
  'packages/engines/tests/apps/**/*.js',
  'bench/{fastboot/app,veneer}/**/*.js',
]
const templateFiles = ['bench/shared/**/*.gjs', 'packages/engines/tests/apps/**/*.gjs']

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/*.d.ts',
      'docs/**',
      '.skillsaw/**',
      'scripts/release-kit/**',
      'scripts/workbench-footer/**',
      // The copy of buildIndex from the Scribe bundle (scripts/scribe-palette/sync.mjs).
      'scripts/scribe-palette/build-index.mjs',
      // The local environments of the host adapters (not in git).
      'python/**/.venv/**',
      'ruby/**/vendor/**',
      'php/**/vendor/**',
      // The build of the demos for Vercel.
      'demos/.vercel/**',
      // The tooling spike: prototypes, not product code (spikes/tooling/REPORT.md).
      'spikes/**',
      // The registry of `veneer add`: copies of package source, which the build writes.
      'packages/codemod/registry/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Tests and build tooling are not in the publishable projects, so they use the tools project.
    files: [
      '*.config.ts',
      'eslint.config.js',
      'packages/*/tsup.config.ts',
      'packages/*/tests/**/*.ts',
      'packages/*/tests/**/*.mjs',
      'packages/*/bench/**/*.mjs',
      'packages/*/app/**/*.js',
    ],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.tools.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // The benchmarks run in Node.
    files: ['packages/*/bench/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    // The scripts are plain Node modules. No TypeScript project has them.
    files: ['scripts/**/*.mjs', 'ember-source/**/*.mjs'],
    languageOptions: {
      parserOptions: { projectService: false, project: null },
      globals: globals.node,
    },
  },
  {
    // The copy engine of `veneer add` (the same files in each Ember Workbench library) is a plain
    // Node module. No TypeScript project has it.
    files: ['packages/codemod/lib/**/*.mjs'],
    languageOptions: {
      parserOptions: { projectService: false, project: null },
      globals: globals.node,
    },
  },
  {
    // The demos of the site are plain modules. They run in Node (the build, the functions and the
    // tests) and in the browser (the frame and the client entries).
    files: ['demos/**/*.mjs'],
    languageOptions: {
      parserOptions: { projectService: false, project: null },
      globals: { ...globals.node, ...globals.browser },
    },
  },
  {
    // ember-cli loads the v1 shim of an addon (`addon-main.cjs`) with `require`: it must be
    // CommonJS.
    files: ['packages/*/addon-main.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      parserOptions: { projectService: false, project: null },
      globals: globals.node,
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // The host app and the engines of the browser tests of @veneer-ts/engines. The Vite build of
    // the host compiles them (Babel), so no TypeScript project has them.
    files: ['packages/engines/tests/apps/**/*.js', 'packages/engines/tests/apps/**/*.mjs'],
    languageOptions: {
      parserOptions: { projectService: false, project: null },
      globals: globals.browser,
    },
  },
  {
    // ember-cli loads the config of the host app with `require`: it is CommonJS.
    files: ['packages/engines/tests/apps/host/config/*.js'],
    languageOptions: { sourceType: 'commonjs' },
  },
  {
    files: ['packages/engines/tests/apps/*/addon-main.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      parserOptions: { projectService: false, project: null },
      globals: globals.node,
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // The benchmark (bench/): plain Node modules, and the classic ember-cli app of the
    // FastBoot variant. No TypeScript project has them.
    files: ['bench/**/*.js', 'bench/**/*.mjs'],
    languageOptions: {
      parserOptions: { projectService: false, project: null },
      globals: globals.node,
    },
  },
  {
    // ember-cli loads these files with `require`: they are CommonJS.
    files: ['bench/fastboot/ember-cli-build.js', 'bench/fastboot/config/*.js'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  { ...ember.configs.base, files: emberFiles },
  // `.gjs` needs the Ember parser. The template rules are the rules of ember-template-lint, as
  // rules of eslint-plugin-ember.
  ...[ember.configs.base, ember.configs.gjs, ...emberTemplates].map(config => ({
    ...config,
    files: templateFiles,
  })),
  {
    files: templateFiles,
    languageOptions: {
      parser: ember.parser,
      parserOptions: { projectService: false, project: null },
      globals: globals.browser,
    },
  },
  prettier,
)

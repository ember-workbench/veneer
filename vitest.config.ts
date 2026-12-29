import { defineConfig, type Plugin } from 'vitest/config'
import { emberSourceCandidates } from './packages/ssr/src/ember-names.ts'

// Vitest runs the unit tests of each package (`packages/*/tests/**/*.test.ts`). A test imports
// the source of the other packages, not their build: `@veneer-ts/<name>` resolves to
// `packages/<name>/src/index.ts`, and `@veneer-ts/<name>/<entry>` to `src/<entry>.ts`.
const root = import.meta.dirname

// The tests render real Ember apps in Node. The bare Ember names (`@ember/application`) resolve
// to ember-source, as Embroider does in an app, with the table that the Node hooks use.
// With pnpm, @glimmer/component cannot find ember-source itself: when the importer cannot,
// ember-source resolves from the ssr package, which has it as a dev dependency.
const base = `${root}/packages/ssr/package.json`
// `@ember/test-helpers` imports `ember-testing`, which ember-source also serves. Only tests use it,
// so the table of the Node hooks does not have it.
const candidates = (source: string): string[] =>
  source === 'ember-testing'
    ? ['ember-source/ember-testing/index.js']
    : emberSourceCandidates(source)
const emberSource = (): Plugin => ({
  name: 'veneer:ember-source',
  enforce: 'pre',
  async resolveId(source, importer) {
    for (const from of [importer, base]) {
      for (const candidate of candidates(source)) {
        const resolved = await this.resolve(candidate, from, { skipSelf: true })
        // ember-source is an optional peer of @veneer-ts/ssr: for a path that ember-source
        // does not have, Vite gives a stub module, not null. Skip the stub.
        if (resolved && !resolved.id.startsWith('__vite-optional-peer-dep')) return resolved
      }
    }
    return null
  },
})

export default defineConfig({
  plugins: [emberSource()],
  resolve: {
    alias: [
      // Only `@ember/test-helpers` and `@ember/test-waiters` import the macros of Embroider.
      {
        find: /^@embroider\/macros$/,
        replacement: `${root}/packages/engines/tests/support/macros.ts`,
      },
      { find: /^@veneer-ts\/([\w-]+)$/, replacement: `${root}/packages/$1/src/index.ts` },
      { find: /^@veneer-ts\/([\w-]+)\/([\w-]+)$/, replacement: `${root}/packages/$1/src/$2.ts` },
    ],
  },
  test: {
    include: ['packages/*/tests/**/*.test.ts'],
    server: {
      // Vite loads Ember, so the plugin above resolves the bare names inside it.
      deps: {
        inline: [/ember-source/, /@glimmer\/component/, /@ember\/test-(?:helpers|waiters)/],
      },
    },
  },
})

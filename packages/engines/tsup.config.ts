import { defineConfig } from 'tsup'

// JS only: `tsc --build` writes the declarations next to it. The app bundles the addon, so the
// `@ember/*` and `@glimmer/*` names stay bare: the build of the app resolves them to its
// ember-source.
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    // Its own entry: only a test imports `@ember/test-helpers`.
    'test-support': 'src/test-support.ts',
  },
  format: ['esm'],
  target: 'es2022',
  outDir: 'dist',
  dts: false,
  sourcemap: true,
  clean: false,
  treeshake: true,
  external: [/^@ember\//, /^@glimmer\//],
})

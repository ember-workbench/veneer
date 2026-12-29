// `@embroider/macros` for the unit tests. In an app, Babel replaces these calls in
// `@ember/test-helpers` and `@ember/test-waiters` at the build. The unit tests have no such
// build, so `vitest.config.ts` resolves the package to these functions. Each condition that the
// two packages have is true for the ember-source of the repo.
import * as renderer from '@ember/renderer'

export const macroCondition = (condition: boolean): boolean => condition
export const appEmberSatisfies = (): boolean => true
export const dependencySatisfies = (): boolean => true
export const isDevelopingApp = (): boolean => true

export function importSync(name: string): unknown {
  if (name === '@ember/renderer') return renderer
  throw new Error(`The macros of the unit tests cannot import '${name}'. Add it to macros.ts.`)
}

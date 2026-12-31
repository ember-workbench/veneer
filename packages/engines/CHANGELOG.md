# @veneer-ts/engines

## 0.1.1

No changes in this release.

## 0.1.0

### Minor Changes

- 7613d3a: New package: `@veneer-ts/engines`. A host app loads lazy v2 Ember engines, each one when a person
  opens it, on ember-source 7.4 to 7.6 with Vite and `@embroider/compat`. The package has the base
  class `Engine`, `<LinkToExternal>`, `EngineRouterService`, and `setupEngine` and `loadEngine` in
  `@veneer-ts/engines/test-support`. It is a port of the spike in ember-engines pull request 924.

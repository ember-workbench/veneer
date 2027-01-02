# @veneer-ts/ember-source

`ember-source` with the Veneer patches. Each patch names the upstream RFC or PR that makes it
unnecessary. When an Ember release includes that change, the patch goes away.

> Veneer is not released. No version of this package is on npm yet.

## The patches

| Patch                                    | Adds                                                        | Upstream                                                                                                        | Applies to      |
| ---------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------- |
| `0001-create-context.patch`              | `createContext()` from `@ember/helper`                      | [RFC 1200](https://github.com/emberjs/rfcs/pull/1200), [#21450](https://github.com/emberjs/ember.js/pull/21450) | 7.4.2 and later |
| `0002-create-context-type-tests.patch`   | The type tests of 0001 (optional)                           | The same                                                                                                        | 7.5 and later   |
| `0003-skip-new-url-without-scheme.patch` | No exception for an attribute URL with no scheme (optional) | [#21826](https://github.com/emberjs/ember.js/pull/21826), merged on 2026-12-05                                  | 7.4.2 and later |

The patches come from the branch of ember.js #21450. They apply with no change to
`v7.4.2-ember-source`, `v7.5.0-beta.4-ember-source` and `v7.6.0-alpha.5-ember-source`.

## Use it

Pin the exact version with an npm alias. The app and each addon then get the patched Ember
under the name `ember-source`:

```json
{
  "devDependencies": {
    "ember-source": "npm:@veneer-ts/ember-source@7.4.2-veneer.1"
  }
}
```

Each version is the ember-source version and `veneer.N`: `7.4.2-veneer.1`, or
`7.5.0-beta.4.veneer.1` for a beta. Semver reads each one as a prerelease, so a range such as
`^7.4.0` does not match it. Use the exact version.

```gjs
import { createContext } from '@ember/helper'

const Theme = createContext('light')

<template>
  <Theme.Provide @value="dark">
    <Toolbar />
  </Theme.Provide>
</template>
```

Without Veneer, use the stock `ember-source` and pass the value down as an argument, or keep it
in a service.

## The build

```bash
node ember-source/build.mjs --version 7.4.2 --apply-only   # clone and patch only
node ember-source/build.mjs --version 7.4.2                # clone, patch, build, pack
node ember-source/plan.mjs                                 # the versions with no build
```

`build.mjs` clones ember.js at the tag of the version, applies each patch, builds ember.js with
its own pnpm (corepack), checks that `@ember/helper` exports `createContext`, renames the
package and packs it. A required patch that does not apply stops the build.

## The release bot

`.github/workflows/ember-source.yml` runs each Monday. It builds each version of the
ember-source tags `latest`, `beta` and `alpha` that has no Veneer build, and keeps each tarball
as an artifact for 90 days.

The bot does not publish. The Workbench release kit lets only `release.yml` publish, and
`release.yml` publishes only the packages in `packages/*`. Before the first release of this
package, the kit must learn to publish a tarball that a build makes. That is a change to the kit
in `ember-workbench/release-kit`. Then the trusted publisher of
`@veneer-ts/ember-source` names `release.yml`, as for each other package.

The bot does not run the test suite of ember.js yet. It checks that the build exports
`createContext`. The upstream PR has the tests of the patch (`create-context-test.ts`), and
they run in a browser with testem.

// A port of spike/no-compat/runtime/src/-private/root-owner.js of ember-engines pull request 924,
// commit 1c1ecb5: https://github.com/ember-engines/ember-engines/pull/924 (MIT: see
// LICENSE-ember-engines).
//
// `getEngineParent` is a private API: see engine.ts.
import { getEngineParent } from '@ember/engine'
import EngineInstance from '@ember/engine/instance'
import type Owner from '@ember/owner'

/**
 * The instance of the host app of `owner`, through each engine between them. An owner that is not
 * in an engine is its own host.
 */
export function rootOwner(owner: Owner): Owner {
  let root = owner
  while (root instanceof EngineInstance) {
    const parent = getEngineParent(root)
    if (!parent) break
    root = parent
  }
  return root
}

/** The name of the route that mounts `owner`. An app and an engine of `{{mount}}` have none. */
export const mountPointOf = (owner: Owner): string | undefined =>
  owner instanceof EngineInstance ? owner.mountPoint : undefined

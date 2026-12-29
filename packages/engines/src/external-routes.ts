// The external routes of an engine instance: the routes of the host that the engine links to.
import type Owner from '@ember/owner'

/** An engine instance that knows its external routes. */
export interface ExternalRoutes {
  /** The route of the host for the external route `name`. It throws for a name with no route. */
  _getExternalRoute(name: string): string
}

const hasExternalRoutes = (owner: object): owner is ExternalRoutes =>
  '_getExternalRoute' in owner && typeof owner._getExternalRoute === 'function'

/** The route of the host for the external route `name` of the engine instance `engine`. */
export function externalRoute(engine: Owner, name: string): string {
  if (!hasExternalRoutes(engine)) {
    throw new Error(
      `The external route '${name}' has no engine. Extend Engine of @veneer-ts/engines in the engine.`,
    )
  }
  return engine._getExternalRoute(name)
}

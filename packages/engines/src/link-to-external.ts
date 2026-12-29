// `<LinkToExternal>`: a link from an engine to a route of its host. It is a port of
// spike/no-compat/runtime/src/components/link-to-external.gjs of ember-engines pull request 924,
// commit 1c1ecb5: https://github.com/ember-engines/ember-engines/pull/924 (MIT: see
// LICENSE-ember-engines). A release of that work makes this file unnecessary.
//
// The template: `template()` of '@ember/template-compiler' (RFC 931:
// https://github.com/emberjs/rfcs/blob/main/text/0931-template-compiler-api.md). The build of the
// app (babel-plugin-ember-template-compilation) compiles the call, so the app does not load the
// template compiler. tests/browser/engines.test.mjs checks that.
//
// The private API: the `mountPoint` of an engine instance. See router-service.ts.
import Component from '@glimmer/component'
import { on } from '@ember/modifier'
import { getOwner } from '@ember/owner'
import type Owner from '@ember/owner'
import type RouterService from '@ember/routing/router-service'
import { template } from '@ember/template-compiler'
import { externalRoute } from './external-routes.js'
import { mountPointOf, rootOwner } from './root-owner.js'

export interface LinkToExternalSignature {
  Element: HTMLAnchorElement
  Args: {
    /** An external route of the engine. In a template of the host, the name of a host route. */
    route: string
    /** The model, or the id, of a route with one dynamic segment. */
    model?: unknown
    /** The models, or the ids, of a route with more than one dynamic segment. */
    models?: readonly unknown[]
    /** The query params of the URL. */
    query?: Record<string, unknown>
    /** With `true`, a click makes no new entry in the history of the browser. */
    replace?: boolean
    /**
     * The external routes, separated by spaces, that make the link active. A boolean sets the
     * active state.
     */
    'current-when'?: string | boolean
  }
  Blocks: { default: [] }
}

/** The targets that load the URL in the same frame. */
const isSameFrame = (target: string): boolean => target === '' || target === '_self'

const isPlainClick = (event: MouseEvent): boolean =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

/**
 * A link to a route of the host:
 *
 * ```gjs
 * import { LinkToExternal } from '@veneer-ts/engines';
 *
 * <template>
 *   <LinkToExternal @route="home">Home</LinkToExternal>
 *   <LinkToExternal @route="item" @model={{@item.id}} @query={{hash tab="details"}}>Item</LinkToExternal>
 * </template>
 * ```
 *
 * - `@route` is an external route of the engine. The host gives the route for it.
 * - The link has the class `active` when its route is active. `@current-when` changes that.
 * - A link with a model that is `null` or `undefined` has the URL `#`, and a click does nothing,
 *   as with `<LinkTo>`.
 * - With no mount point, `@route` is the name of a host route: in a template of the host, so that
 *   a shared component works in both, and in an engine of `{{mount}}`.
 */
export class LinkToExternal extends Component<LinkToExternalSignature> {
  static {
    template(
      '<a href={{this.href}} class={{if this.isActive "active"}} {{on "click" this.navigate}} ...attributes>{{yield}}</a>',
      { component: this, scope: () => ({ on }) },
    )
  }

  get #owner(): Owner {
    const owner = getOwner(this)
    if (!owner) throw new Error('<LinkToExternal> has no owner. Render it in an app or an engine.')
    return owner
  }

  get #router(): RouterService {
    return rootOwner(this.#owner).lookup('service:router') as RouterService
  }

  #hostRoute(name: string): string {
    const owner = this.#owner
    return mountPointOf(owner) ? externalRoute(owner, name) : name
  }

  get #models(): readonly unknown[] {
    return this.args.models ?? ('model' in this.args ? [this.args.model] : [])
  }

  get #isLoading(): boolean {
    return this.#models.some(model => model === null || model === undefined)
  }

  /** The arguments for the router service of the host. */
  get #target(): [string, ...unknown[]] {
    const { query, route } = this.args
    const target: [string, ...unknown[]] = [this.#hostRoute(route), ...this.#models]
    return query ? [...target, { queryParams: query }] : target
  }

  get href(): string | undefined {
    if (this.#isLoading) return '#'
    const router = this.#router
    const target = this.#target
    if (router.currentURL !== null) return router.urlFor(...target)
    // Before the first transition, as in a render test with no `visit()`, a route that needs the
    // params of the current route has no URL. `<LinkTo>` of Ember gives no URL then too.
    try {
      return router.urlFor(...target)
    } catch {
      return undefined
    }
  }

  get isActive(): boolean {
    if (this.#isLoading) return false
    const currentWhen = this.args['current-when']
    if (typeof currentWhen === 'boolean') return currentWhen
    const router = this.#router
    // As `<LinkTo>` does: the names of `@current-when` do not use the models or the query params.
    return typeof currentWhen === 'string'
      ? currentWhen.split(' ').some(name => router.isActive(this.#hostRoute(name)))
      : router.isActive(...this.#target)
  }

  navigate = (event: MouseEvent): void => {
    if (event.defaultPrevented || !isPlainClick(event)) return
    if (!isSameFrame((event.currentTarget as HTMLAnchorElement).target)) return
    event.preventDefault()
    if (this.#isLoading) return
    if (this.args.replace) this.#router.replaceWith(...this.#target)
    else this.#router.transitionTo(...this.#target)
  }
}

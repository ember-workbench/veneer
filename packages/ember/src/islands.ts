import { renderComponent } from '@ember/renderer'
import { destroy } from '@ember/destroyable'
import { withIslandNames } from './island-names.js'

/** The attribute of the outer element of an island. Its value is the name of the island. */
export const ISLAND_ATTRIBUTE = 'data-veneer-island'

export interface BootIslandsOptions {
  /** The components of the page, by island name, for example `{ PostCard }`. */
  islands: Record<string, object>
  /**
   * The owner of the islands, for example an app instance, so a component can use services.
   * Without it, the islands get a new empty owner, as `renderComponent` gives.
   */
  owner?: object
  /** Where to find the islands. The default is `document`. */
  root?: ParentNode
}

/** The islands that `bootIslands` rendered. */
export interface Islands {
  /** Destroys each component, and removes what it rendered. */
  destroy(): void
}

interface Found {
  name: string
  component: object
  into: Element
  props: Record<string, unknown>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const child = (element: Element, selector: string): Element | undefined =>
  [...element.children].find(node => node.matches(selector))

/** The props of an island. It throws when the text of the script is not a JSON object. */
function readProps(script: Element, name: string): Record<string, unknown> {
  let props: unknown
  try {
    props = JSON.parse(script.textContent ?? '')
  } catch {
    props = undefined
  }
  if (!isRecord(props))
    throw new Error(`bootIslands: the props of the island "${name}" are not a JSON object`)
  return props
}

/** Reads one island of the page: its component, its props and its root. */
function read(element: Element, islands: Record<string, object>): Found {
  const name = element.getAttribute(ISLAND_ATTRIBUTE) ?? ''
  const component = Object.hasOwn(islands, name) ? islands[name] : undefined
  if (!component) throw new Error(`bootIslands: no island "${name}" in islands`)
  const script = child(element, 'script[data-veneer-props]')
  const into = child(element, '[data-veneer-root]')
  if (!script || !into)
    throw new Error(`bootIslands: the island "${name}" has no props script or no root`)
  return { name, component, into, props: readProps(script, name) }
}

/**
 * Boots the islands that a Rails or Django page rendered with `veneer_island`. For each
 * `[data-veneer-island]` element under `root`, it reads the props script, finds the component
 * by the island name, and renders it into the `[data-veneer-root]` element, with the props as
 * args. The client render replaces the server HTML of the root.
 *
 * It reads each island before it renders one, so an unknown name or bad props stop the boot
 * with an error that names the island, and the page keeps its server HTML.
 *
 * It uses `renderComponent` from `@ember/renderer`
 * (https://api.emberjs.com/ember/release/functions/@ember%2Frenderer/renderComponent, RFC 1099).
 * In the debug render tree (Ember Inspector), each island root has its island name. When two
 * island names have the same component, the first name in the page wins.
 *
 * ```ts
 * import { bootIslands } from '@veneer-ts/ember'
 * import PostCard from './components/post-card'
 *
 * bootIslands({ islands: { PostCard } })
 * ```
 */
export function bootIslands({ islands, owner, root = document }: BootIslandsOptions): Islands {
  const found = [...root.querySelectorAll(`[${ISLAND_ATTRIBUTE}]`)].map(element =>
    read(element, islands),
  )
  // One owner for all the islands of the call, so they share one renderer.
  const shared = owner ?? {}
  const names = new Map<object, string>()
  for (const { name, component } of found) if (!names.has(component)) names.set(component, name)
  const results = withIslandNames(names, () =>
    found.map(({ component, into, props }) =>
      renderComponent(component, { into, owner: shared, args: props }),
    ),
  )
  return {
    destroy() {
      for (const result of results) result.destroy()
      // The renderer of an owner that bootIslands made is a child of it: destroy it too.
      if (!owner) destroy(shared)
    },
  }
}

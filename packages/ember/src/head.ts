import { capabilities, setComponentManager } from '@ember/component'
import { assert } from '@ember/debug'

/** A `<meta>` tag: a `name` or a `property` (Open Graph), and its `content`. */
export interface HeadMeta {
  name?: string
  property?: string
  content: string
}

/** A `<link>` tag. */
export interface HeadLink {
  rel: string
  href: string
}

/** The args of `<Head>`. */
export interface HeadArgs {
  /** The `<title>` of the page. */
  title?: string
  /** The `<meta>` tags. */
  meta?: readonly HeadMeta[]
  /** The `<link>` tags. */
  link?: readonly HeadLink[]
  /** The URL of `<link rel="canonical">`. */
  canonical?: string
}

export interface HeadSignature {
  Args: HeadArgs
}

/** The attribute that marks each tag that `<Head>` writes. The browser takes these tags over. */
export const HEAD_ATTRIBUTE = 'data-veneer-head'

/** One tag that a `<Head>` wants. Two tags with the same key are one tag: the later one wins. */
interface Tag {
  key: string
  name: 'title' | 'meta' | 'link'
  attributes: [string, string][]
  text?: string
}

/** The tags of one `<Head>`. */
interface Entry {
  state: HeadState
  tags: Tag[]
}

const link = (rel: string, href: string): Tag => ({
  key: rel === 'canonical' ? 'canonical' : `link ${rel} ${href}`,
  name: 'link',
  attributes: [
    ['rel', rel],
    ['href', href],
  ],
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const text = (value: unknown): string | undefined =>
  value === undefined || value === null ? undefined : String(value)

// `assert` of `@ember/debug` (https://api.emberjs.com/ember/release/functions/@ember%2Fdebug/assert)
// throws in a development build of Ember. A production build strips it: then `<Head>` skips the
// bad value, so a mistake in a tag cannot stop a server render.
const list = (value: unknown, arg: string): Record<string, unknown>[] => {
  if (value === undefined || value === null) return []
  const valid = Array.isArray(value) && value.every(isRecord)
  assert(`Head: @${arg} must be an array of objects`, valid)
  return valid ? value : []
}

/** The tag of one meta object, or undefined when it has no name and no property. */
function metaTag(meta: Record<string, unknown>): Tag | undefined {
  const content = text(meta['content']) ?? ''
  const name = text(meta['name'])
  const property = text(meta['property'])
  const [kind, value] =
    name !== undefined ? ['name', name] : property !== undefined ? ['property', property] : []
  assert('Head: each meta needs a name or a property', kind !== undefined)
  if (kind === undefined || value === undefined) return undefined
  return {
    key: `meta ${kind} ${value}`,
    name: 'meta',
    attributes: [
      [kind, value],
      ['content', content],
    ],
  }
}

/** The tags of the args of one `<Head>`, in order. Reading the args tracks them. */
function tagsOf(args: Record<string, unknown>): Tag[] {
  const tags: Tag[] = []
  const title = text(args['title'])
  if (title !== undefined) tags.push({ key: 'title', name: 'title', attributes: [], text: title })
  for (const meta of list(args['meta'], 'meta')) {
    const tag = metaTag(meta)
    if (tag) tags.push(tag)
  }
  const canonical = text(args['canonical'])
  if (canonical !== undefined) tags.push(link('canonical', canonical))
  for (const item of list(args['link'], 'link'))
    tags.push(link(text(item['rel']) ?? '', text(item['href']) ?? ''))
  return tags
}

function setIfChanged(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value)
}

/** The key of a `<meta>` tag, or undefined when it has no name and no property. */
function metaKeyOf(element: Element): string | undefined {
  const name = element.getAttribute('name')
  if (name !== null) return `meta name ${name}`
  const property = element.getAttribute('property')
  return property === null ? undefined : `meta property ${property}`
}

/** The key of a tag that a `<Head>` wrote, for example in the server render. */
function keyOf(element: Element): string | undefined {
  switch (element.tagName.toLowerCase()) {
    case 'title':
      return 'title'
    case 'meta':
      return metaKeyOf(element)
    case 'link':
      return link(element.getAttribute('rel') ?? '', element.getAttribute('href') ?? '').key
    default:
      return undefined
  }
}

/**
 * The tags of all the `<Head>` components of one document. It uses only the DOM methods that
 * SimpleDOM has too, so it works on the server and in the browser.
 */
class HeadState {
  readonly #document: Document
  readonly #entries: Entry[] = []
  readonly #elements = new Map<string, Element>()

  constructor(document: Document) {
    this.#document = document
    // Take over the tags of the server render. A tag with no key, or a second tag with the
    // same key, gets a key of its own, so the first sync removes it.
    let stale = 0
    for (let node = document.head.firstChild; node; node = node.nextSibling) {
      if (node.nodeType !== 1) continue
      const element = node as Element
      if (element.getAttribute(HEAD_ATTRIBUTE) === null) continue
      const key = keyOf(element)
      this.#elements.set(
        key === undefined || this.#elements.has(key) ? `stale ${stale++}` : key,
        element,
      )
    }
  }

  add(entry: Entry): void {
    this.#entries.push(entry)
    this.sync()
  }

  remove(entry: Entry): void {
    this.#entries.splice(this.#entries.indexOf(entry), 1)
    this.sync()
  }

  /** Makes the head of the document show the tags of the entries: the later entry wins. */
  sync(): void {
    const wanted = new Map<string, Tag>()
    for (const { tags } of this.#entries) for (const tag of tags) wanted.set(tag.key, tag)
    for (const [key, element] of this.#elements) {
      if (wanted.has(key)) continue
      this.#document.head.removeChild(element)
      this.#elements.delete(key)
    }
    for (const tag of wanted.values()) {
      const element = this.#elements.get(tag.key)
      if (element) this.#update(element, tag)
      else this.#insert(tag)
    }
  }

  #insert(tag: Tag): void {
    const { head } = this.#document
    const element = this.#create(tag)
    this.#elements.set(tag.key, element)
    // The browser shows the first <title> of the document: put ours before a static one.
    if (tag.name === 'title') head.insertBefore(element, head.firstChild)
    else head.appendChild(element)
  }

  #create(tag: Tag): Element {
    const element = this.#document.createElement(tag.name)
    for (const [name, value] of tag.attributes) element.setAttribute(name, value)
    element.setAttribute(HEAD_ATTRIBUTE, '')
    if (tag.text !== undefined) element.appendChild(this.#document.createTextNode(tag.text))
    return element
  }

  #update(element: Element, tag: Tag): void {
    for (const [name, value] of tag.attributes) setIfChanged(element, name, value)
    if (tag.text === undefined) return
    const first = element.firstChild
    if (first && first === element.lastChild && first.nodeValue === tag.text) return
    while (element.firstChild) element.removeChild(element.firstChild)
    element.appendChild(this.#document.createTextNode(tag.text))
  }
}

const states = new WeakMap<Document, HeadState>()

interface Lookup {
  lookup(name: string): unknown
}
const canLookup = (owner: object): owner is Lookup =>
  'lookup' in owner && typeof owner.lookup === 'function'
const isDocument = (value: unknown): value is Document => isRecord(value) && 'head' in value

/**
 * The document of the owner. An app instance has it at `service:-document`: a SimpleDOM
 * document on the server, the page in the browser (ember-source 7.4.2,
 * dist/dev/packages/@ember/application/instance.js, `setupRegistry`). An owner of
 * `renderComponent` with no `lookup` uses the global document.
 */
function documentOf(owner: object): Document {
  const document = canLookup(owner) ? owner.lookup('service:-document') : undefined
  return isDocument(document) ? document : globalThis.document
}

/**
 * The component manager of `<Head>`: an API of Ember for a component with no template
 * (https://api.emberjs.com/ember/release/functions/@ember%2Fcomponent/setComponentManager,
 * RFC 213). `updateHook` calls `updateComponent` when an arg changes. With no template, the
 * component renders an empty comment, and needs no template compiler.
 */
class HeadManager {
  capabilities = capabilities('3.13', { updateHook: true, destructor: true })
  readonly #owner: object

  constructor(owner: object) {
    this.#owner = owner
  }

  createComponent(_definition: object, args: { named: Record<string, unknown> }): Entry {
    const document = documentOf(this.#owner)
    let state = states.get(document)
    if (!state) states.set(document, (state = new HeadState(document)))
    const entry: Entry = { state, tags: tagsOf(args.named) }
    state.add(entry)
    return entry
  }

  updateComponent(entry: Entry, args: { named: Record<string, unknown> }): void {
    entry.tags = tagsOf(args.named)
    entry.state.sync()
  }

  destroyComponent(entry: Entry): void {
    entry.state.remove(entry)
  }

  getContext(): null {
    return null
  }
}

/**
 * The metadata of the document: the title, the meta tags, the link tags and the canonical URL.
 *
 * ```hbs
 * <Head
 *   @title={{@model.title}}
 *   @meta={{array (hash name="description" content=@model.summary)
 *                 (hash property="og:title" content=@model.title)}}
 *   @link={{array (hash rel="alternate" href="/feed.xml")}}
 *   @canonical={{@model.url}}
 * />
 * ```
 *
 * - On the server, it writes into the SimpleDOM `document.head`, so `RenderResult.head` has the
 *   tags. In the browser, it writes into `document.head`.
 * - A later or deeper `<Head>` wins for the title, the canonical link and each meta name or
 *   property. Each `<link>` is a tag of its own.
 * - When a `<Head>` is destroyed, its tags go, and the tags of the other `<Head>`s come back.
 * - Each tag has the `data-veneer-head` attribute. In the browser, `<Head>` takes over the tags
 *   of the server render, so the page has no copy.
 */
export class Head {
  private constructor() {}
  static {
    setComponentManager(owner => new HeadManager(owner), this)
  }
}

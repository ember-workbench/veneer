import type { IslandRequest, RenderRequest } from './contract.js'
import { parseFormState } from './functions.js'
import { ISLAND_NAME, isPlainObject } from './island.js'

/** A request that does not keep the contract. The message names the bad field. */
export class RenderRequestError extends Error {
  override name = 'RenderRequestError'
}

const KEYS = new Set(['url', 'headers', 'props', 'csrf', 'form'])
const ISLAND_KEYS = new Set(['name', 'props', 'headers'])

/**
 * A path on this site: it starts with one `/`, and it has no space and no control character.
 * `//host/x` is a URL of a different host, so it is refused.
 */
const isPath = (url: string): boolean =>
  url.startsWith('/') &&
  !url.startsWith('//') &&
  !/\s/.test(url) &&
  ![...url].some(char => char < ' ' || char === '\u007f')

/** Refuses each key that `keys` does not have. */
function onlyKeys(value: Record<string, unknown>, keys: Set<string>, what: string): void {
  for (const key of Object.keys(value))
    if (!keys.has(key)) throw new RenderRequestError(`${what} has no key "${key}"`)
}

/** The headers of a request, with each name in lower case. */
function readHeaders(headers: unknown): Record<string, string> {
  if (!isPlainObject(headers)) throw new RenderRequestError('headers must be an object')
  const names: Record<string, string> = {}
  for (const [name, header] of Object.entries(headers)) {
    if (typeof header !== 'string')
      throw new RenderRequestError(`headers: the value of "${name}" must be a string`)
    names[name.toLowerCase()] = header
  }
  return names
}

function readUrl(url: unknown): string {
  if (typeof url !== 'string' || !isPath(url))
    throw new RenderRequestError('url must be a path on this site, for example "/posts/1"')
  return url
}

function readProps(props: unknown): Record<string, unknown> {
  if (!isPlainObject(props)) throw new RenderRequestError('props must be an object')
  return props
}

/**
 * Reads a render request that the host sent, for example as JSON. This is the trust boundary:
 * the renderer reads only the request that this function returns. It throws a
 * `RenderRequestError` when the value does not keep the contract.
 */
export function parseRenderRequest(value: unknown): RenderRequest {
  if (!isPlainObject(value)) throw new RenderRequestError('a render request must be an object')
  onlyKeys(value, KEYS, 'a render request')

  const { url, headers = {}, props = {}, csrf, form } = value
  return {
    url: readUrl(url),
    headers: readHeaders(headers),
    props: readProps(props),
    ...(csrf === undefined ? {} : { csrf: readCsrf(csrf) }),
    ...(form === undefined ? {} : { form: readForm(form) }),
  }
}

const isFilledText = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** The CSRF field of the host: an object with only `field` and `token`, two texts that are not empty. */
function readCsrf(csrf: unknown): { field: string; token: string } {
  if (
    !isPlainObject(csrf) ||
    Object.keys(csrf).sort().join() !== 'field,token' ||
    !isFilledText(csrf['field']) ||
    !isFilledText(csrf['token'])
  )
    throw new RenderRequestError('csrf must be {"field": "<name>", "token": "<token>"}')
  return { field: csrf['field'], token: csrf['token'] }
}

function readForm(form: unknown) {
  try {
    return parseFormState(form)
  } catch (error) {
    throw new RenderRequestError(`form: ${(error as Error).message}`)
  }
}

/**
 * Reads an island request that the host sent to `POST /island`. This is the trust boundary of
 * the island renderer, as `parseRenderRequest` is for a page. `headers` and `props` are optional
 * (`{}`). It throws a `RenderRequestError` when the value does not keep the contract.
 */
export function parseIslandRequest(value: unknown): IslandRequest {
  if (!isPlainObject(value)) throw new RenderRequestError('an island request must be an object')
  onlyKeys(value, ISLAND_KEYS, 'an island request')

  const { name, headers = {}, props = {} } = value
  if (typeof name !== 'string' || !ISLAND_NAME.test(name))
    throw new RenderRequestError(`name must match ${ISLAND_NAME}, for example "PostCard"`)
  return { name, props: readProps(props), headers: readHeaders(headers) }
}

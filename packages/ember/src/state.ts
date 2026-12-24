// The state script of a page: the host writes it, and the app reads it in the browser. This
// module imports nothing from Ember, so the client of the server functions can read the CSRF
// token without the service.

/** The state that the host puts in the page: `stateScript()` of `@veneer-ts/ssr` writes it. */
export interface VeneerState {
  url: string
  props: Record<string, unknown>
  /**
   * The CSRF token of the host (Rails, Django, Laravel), when it has one. Each server function
   * call sends it in the `X-CSRF-Token` header.
   */
  csrf?: string
  /**
   * The native name of the CSRF field of the host, next to `csrf`: `authenticity_token` (Rails),
   * `csrfmiddlewaretoken` (Django) or `_token` (Laravel). `<ServerForm>` writes the hidden field.
   */
  csrfField?: string
  /**
   * The state of the last form post that failed (the form cookie of the host: `veneer-form`, or
   * `__Host-veneer-form` on HTTPS).
   */
  form?: FormState
}

/** The state of a form post that failed. The same as `FormState` of `@veneer-ts/ssr`. */
export interface FormState {
  /** The name of the function, in kebab case. */
  name: string
  error: {
    kind: 'invalid' | 'forbidden' | 'not-found' | 'failed'
    fields?: Record<string, string[]>
  }
  /** The text of each field of the form, by the name of the field. */
  values?: Record<string, string | string[]>
}

/** The id of the state script. It is the same as `STATE_ID` of `@veneer-ts/ssr`. */
export const STATE_ID = 'veneer-state'

/**
 * The media type of the props-only answer. It is the same as `PROPS_MEDIA_TYPE` of
 * `@veneer-ts/ssr`. The refresh of the props sends it in the Accept header.
 */
export const PROPS_MEDIA_TYPE = 'application/vnd.veneer.props+json'

/** The part of a document that `readState` uses. */
export interface StateSource {
  getElementById(id: string): { textContent: string | null } | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const FORM_ERROR_KINDS: readonly unknown[] = ['invalid', 'forbidden', 'not-found', 'failed']

// The host checked the cookie: this check only keeps a bad shape out of the templates.
function isFormState(form: unknown): form is FormState {
  return (
    isRecord(form) &&
    typeof form['name'] === 'string' &&
    isRecord(form['error']) &&
    FORM_ERROR_KINDS.includes(form['error']['kind']) &&
    (form['values'] === undefined || isRecord(form['values']))
  )
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function stateOf(value: Record<string, unknown>): VeneerState | undefined {
  const { url, props, csrf, csrfField, form } = value
  if (typeof url !== 'string' || !isRecord(props)) return undefined
  const state: VeneerState = { url, props }
  if (typeof csrf === 'string') state.csrf = csrf
  if (typeof csrfField === 'string') state.csrfField = csrfField
  if (isFormState(form)) state.form = form
  return state
}

/**
 * Reads the state script of a page that the sidecar rendered. Returns undefined when the page
 * has no state script, or when its text is not a state: the app then runs without Veneer. A
 * `csrf` or a `csrfField` that is not a string, or a `form` with a bad shape, is not in the
 * result.
 */
export function readState(source: StateSource): VeneerState | undefined {
  const text = source.getElementById(STATE_ID)?.textContent
  if (!text) return undefined
  const value = parseJson(text)
  return isRecord(value) ? stateOf(value) : undefined
}

// The state of the last refresh. The state script of the page stays as the host wrote it.
let refreshed: VeneerState | undefined

/**
 * Keeps the state of a refresh, so that the next server function call sends its CSRF token.
 * `VeneerService` also gives the state that it read when it boots, so an earlier app of the
 * page does not leave its state.
 */
export function setPageState(state: VeneerState | undefined): void {
  refreshed = state
}

/** The state of the page now: the state of the last refresh, else the state script. */
export function pageState(): VeneerState | undefined {
  return refreshed ?? (typeof document === 'undefined' ? undefined : readState(document))
}

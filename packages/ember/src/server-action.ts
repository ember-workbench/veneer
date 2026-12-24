// `serverAction`: the state of the calls of one server function, for a template.
//
// The state is a `trackedObject` of '@ember/reactive/collections' (RFC 1068:
// https://github.com/emberjs/rfcs/blob/main/text/1068-tracked-collections.md). It is in each
// version of the peer range: ember-source 6.8.0 (dist/packages/@ember/reactive/collections.js)
// and 7.4.2 (dist/dev/packages/@ember/reactive/collections.js) export it, and the
// `renamed-modules` of the `package.json` of each version have `@ember/reactive/collections.js`.
//
// `serverAction` is a plain function helper (RFC 756, the default helper manager:
// https://github.com/emberjs/rfcs/blob/main/text/0756-helper-default-manager.md). Glimmer runs
// a helper again when a tracked value that it read changes. `serverAction` reads no tracked
// value, so `(serverAction fn)` gives one object for the life of the block.
import { trackedObject } from '@ember/reactive/collections'
import { answerOf, ServerFunctionError, type FunctionAnswer } from './server-functions.js'

/** The state of the calls of one server function. Each field is tracked. */
export interface ServerAction<Args, Result> {
  /**
   * Calls the function. It gives the value, or undefined after an error: it does not reject, so
   * a click handler has no unhandled rejection. The error is in `error`.
   */
  readonly run: (args: Args) => Promise<Result | undefined>
  /** True while the last call that started runs. */
  readonly isPending: boolean
  /** The error of the last call, or undefined. A new call clears it. */
  readonly error: ServerFunctionError | undefined
  /** The value of the last call that gave a value. An error does not clear it. */
  readonly value: Result | undefined
  /**
   * True when the host asked the page to load its data again after the last call. The call of
   * a server function did the refresh before it resolved.
   */
  readonly refresh: boolean
}

interface State<Result> {
  isPending: boolean
  error: ServerFunctionError | undefined
  value: Result | undefined
  refresh: boolean
}

const toError = (error: unknown): ServerFunctionError =>
  error instanceof ServerFunctionError
    ? error
    : new ServerFunctionError('failed', 0, {}, { cause: error })

/**
 * The state of the calls of a server function, for a template:
 *
 * ```gjs
 * {{#let (serverAction createComment) as |post|}}
 *   <button disabled={{post.isPending}}
 *     {{on "click" (fn post.run (hash postId=@post.id body=@body))}}>Post comment</button>
 *   {{#if post.error}}<p>{{post.error.message}}</p>{{/if}}
 * {{/let}}
 * ```
 *
 * Two calls can run at the same time. The state shows the last call that started: an earlier
 * answer that comes later does not change it. The promise of each call still gives the value of
 * that call. `fn` can also be a plain async function: an error that is not a
 * `ServerFunctionError` becomes one of kind `failed`, with the error as its `cause`.
 */
export function serverAction<Args, Result>(
  fn: (args: Args) => Promise<Result>,
): ServerAction<Args, Result> {
  const call =
    answerOf(fn) ??
    (async (args: Args): Promise<FunctionAnswer<Result>> => ({
      value: await fn(args),
      refresh: false,
    }))
  const state = trackedObject<State<Result>>({
    isPending: false,
    error: undefined,
    value: undefined,
    refresh: false,
  })
  let latest = 0

  const run = async (args: Args): Promise<Result | undefined> => {
    const id = ++latest
    state.isPending = true
    state.error = undefined
    try {
      const { value, refresh } = await call(args)
      if (id === latest) {
        state.value = value
        state.refresh = refresh
        state.isPending = false
      }
      return value
    } catch (error) {
      if (id === latest) {
        state.error = toError(error)
        state.refresh = false
        state.isPending = false
      }
      return undefined
    }
  }

  return {
    run,
    get isPending() {
      return state.isPending
    },
    get error() {
      return state.error
    },
    get value() {
      return state.value
    },
    get refresh() {
      return state.refresh
    },
  }
}

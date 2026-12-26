// `<ServerForm>`: a form that posts to a server function, with or without JavaScript.
//
// A server render does not install a modifier (ember-source 7.4.2,
// dist/dev/packages/shared-chunks/render-Dsk6Ufqq.js, line 263: `scheduleInstallModifier` does
// nothing when the environment is not interactive). So the form is a component: its template
// writes the attributes and the hidden fields in the server render, and `{{on "submit"}}` adds
// the JavaScript path in the browser.
//
// The template: `template()` of '@ember/template-compiler' (RFC 931:
// https://github.com/emberjs/rfcs/blob/main/text/0931-template-compiler-api.md). A build with
// the template compiler compiles the call ahead of time. Without it, ember-source 7.4.2 compiles
// the template when the module loads (dist/dev/packages/@ember/template-compiler/index.js
// exports `template` of lib/template.js, which imports the compiler). The tests use that path.
import Component from '@glimmer/component'
import { on } from '@ember/modifier'
import { getOwner } from '@ember/owner'
import type Owner from '@ember/owner'
import { trackedObject } from '@ember/reactive/collections'
import { template } from '@ember/template-compiler'
import type VeneerService from './services/veneer.js'
import {
  camelFields,
  formPostOf,
  functionUrl,
  ServerFunctionError,
  toServerFunctionError,
  type ServerFunctionErrorKind,
} from './server-functions.js'

/** The block param of `<ServerForm>`. Each field is tracked. */
export interface ServerFormState<Result = unknown> {
  /**
   * The error of the last post: after a post with JavaScript, the error of the call; after a post
   * with no JavaScript, the error of the `form` state of the host, when it is for this function.
   * The `fields` have the paths in camel case (`body`, `author.userId`).
   */
  readonly error: ServerFunctionError | undefined
  /**
   * The text of each field after a post with no JavaScript that failed, by the name of the field
   * (`body`, `post-id`). `{}` after a post with JavaScript: the fields keep their text.
   */
  readonly values: Record<string, string | string[]>
  /** True while a post with JavaScript runs. */
  readonly isPending: boolean
  /** The value of the last post with JavaScript that gave a value, with camel case keys. */
  readonly value: Result | undefined
}

export interface ServerFormSignature<Result = unknown> {
  Element: HTMLFormElement
  Args: {
    /** A server function of the module that `veneer functions` writes. */
    fn: { readonly functionName: string } & ((args: never) => Promise<Result>)
  }
  Blocks: { default: [ServerFormState<Result>] }
}

const STATUS: Record<ServerFunctionErrorKind, number> = {
  invalid: 422,
  forbidden: 403,
  'not-found': 404,
  failed: 500,
}

/** The body of a form post: a file field gives its file name, as the browser sends it. */
function bodyOf(event: SubmitEvent): URLSearchParams {
  const data = new FormData(event.currentTarget as HTMLFormElement, event.submitter ?? null)
  const body = new URLSearchParams()
  data.forEach((value, name) => body.append(name, typeof value === 'string' ? value : value.name))
  return body
}

/**
 * A form that posts to a server function:
 *
 * ```gjs
 * <ServerForm @fn={{createComment}} as |form|>
 *   <input type="hidden" name="post-id" value={{@post.id}}>
 *   <textarea name="body">{{form.values.body}}</textarea>
 *   {{#if form.error}}<p>{{form.error.fields.body}}</p>{{/if}}
 *   <button type="submit" disabled={{form.isPending}}>Post comment</button>
 * </ServerForm>
 * ```
 *
 * - It renders `<form method="post" action="/_veneer/fn/<name>" ...attributes>`, the hidden
 *   field `_veneer_return` (the URL of the page) and the CSRF field of the host when it has one.
 * - With no JavaScript, the browser posts the form. The host answers 303 to the page, and after
 *   a 422 or a 500 the next render shows `form.error` and `form.values`.
 * - With JavaScript, a submit posts the same body with `fetch` and `Veneer-Function: 1`. The page
 *   does not load again: the block shows `isPending`, then `value` or `error`. A success loads
 *   the props of the page again (`VeneerService#refresh`).
 * - The name of a field is the key of the args in kebab case (`post-id`), with a dot for a
 *   nested object (`author.name`). A repeated field gives a list.
 */
export class ServerForm<Result = unknown> extends Component<ServerFormSignature<Result>> {
  static {
    template(
      '<form method="post" action={{this.action}} ...attributes {{on "submit" this.submit}}>' +
        '<input type="hidden" name="_veneer_return" value={{this.returnUrl}}>' +
        '{{#if this.csrf}}<input type="hidden" name={{this.csrf.field}} value={{this.csrf.token}}>{{/if}}' +
        '{{yield this.state}}</form>',
      { component: this, scope: () => ({ on }) },
    )
  }

  #post = trackedObject<{
    posted: boolean
    isPending: boolean
    error: ServerFunctionError | undefined
    value: Result | undefined
  }>({ posted: false, isPending: false, error: undefined, value: undefined })
  #latest = 0

  // An owner of `renderComponent` can have no `lookup`: then there is no service.
  get #veneer(): VeneerService | undefined {
    const owner: Partial<Owner> | undefined = getOwner(this)
    return owner?.lookup?.('service:veneer') as VeneerService | undefined
  }

  get action(): string {
    return functionUrl(this.args.fn.functionName)
  }

  get returnUrl(): string {
    return this.#veneer?.url ?? '/'
  }

  get csrf(): { field: string; token: string } | undefined {
    return this.#veneer?.csrf
  }

  /** The `form` state of the host, when it is for this function. */
  get #hostForm() {
    const form = this.#veneer?.form
    return form?.name === this.args.fn.functionName ? form : undefined
  }

  /** The block param. A template reads it again when a tracked field that it read changes. */
  get state(): ServerFormState<Result> {
    const posted = this.#post.posted
    const host = posted ? undefined : this.#hostForm
    return {
      error: posted
        ? this.#post.error
        : host &&
          new ServerFunctionError(
            host.error.kind,
            STATUS[host.error.kind],
            camelFields(host.error.fields ?? {}),
          ),
      values: host?.values ?? {},
      isPending: this.#post.isPending,
      value: this.#post.value,
    }
  }

  submit = async (event: Event): Promise<void> => {
    const post = formPostOf(this.args.fn)
    // A function that `serverFunction` did not make: the browser posts the form.
    if (!post) return
    event.preventDefault()
    const body = bodyOf(event as SubmitEvent)
    const id = ++this.#latest
    Object.assign(this.#post, { posted: true, isPending: true, error: undefined })
    try {
      const { value } = await post(body)
      if (id === this.#latest) Object.assign(this.#post, { value, isPending: false })
    } catch (error) {
      if (id !== this.#latest) return
      this.#post.error = toServerFunctionError(error)
      this.#post.isPending = false
    }
  }
}

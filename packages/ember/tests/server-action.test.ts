// `serverAction` gives a template the state of the calls of one server function: `run`,
// `isPending`, `error`, `value` and `refresh`.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fn, hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { renderComponent, renderSettled } from '@ember/renderer'
import { template } from '@ember/template-compiler/runtime'
import { serverAction, serverFunction, ServerFunctionError } from '@veneer-ts/ember'
import { openPage, type Page } from './support/dom'

/** A promise and the functions that settle it. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

/** A fake `fetch`: each call waits for the test to give it an answer. */
function queuedFetch() {
  const answers: ((status: number, body: unknown) => void)[] = []
  vi.stubGlobal('fetch', () => {
    const answer = deferred<Response>()
    answers.push((status, body) => answer.resolve(new Response(JSON.stringify(body), { status })))
    return answer.promise
  })
  return answers
}

const createComment = serverFunction<
  { postId: number; body: string },
  { id: number; body: string }
>(
  'create-comment',
  { properties: { 'post-id': {}, body: {} } },
  { properties: { id: {}, body: {} } },
)

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('serverAction', () => {
  it('shows a pending call, then the value and the refresh flag', async () => {
    const answers = queuedFetch()
    const post = serverAction(createComment)
    expect(post).toMatchObject({
      isPending: false,
      error: undefined,
      value: undefined,
      refresh: false,
    })
    const done = post.run({ postId: 1, body: 'Hi' })
    expect(post.isPending).toBe(true)
    answers[0]!(200, { ok: true, value: { id: 3, body: 'Hi' }, refresh: true })
    expect(await done).toEqual({ id: 3, body: 'Hi' })
    expect(post).toMatchObject({
      isPending: false,
      error: undefined,
      value: { id: 3, body: 'Hi' },
      refresh: true,
    })
  })

  it('does not reject: the error is in error, and the promise gives undefined', async () => {
    const answers = queuedFetch()
    const post = serverAction(createComment)
    const done = post.run({ postId: 1, body: '' })
    answers[0]!(422, { ok: false, error: { kind: 'invalid', fields: { body: ['too short'] } } })
    expect(await done).toBeUndefined()
    expect(post.isPending).toBe(false)
    expect(post.error).toBeInstanceOf(ServerFunctionError)
    expect(post.error).toMatchObject({
      kind: 'invalid',
      status: 422,
      fields: { body: ['too short'] },
    })
  })

  it('clears the error when a new call starts, and keeps the last value after an error', async () => {
    const answers = queuedFetch()
    const post = serverAction(createComment)
    const first = post.run({ postId: 1, body: 'Hi' })
    answers[0]!(200, { ok: true, value: { id: 1, body: 'Hi' }, refresh: false })
    await first
    const second = post.run({ postId: 1, body: '' })
    answers[1]!(500, { ok: false, error: { kind: 'failed' } })
    await second
    expect(post.error?.kind).toBe('failed')
    expect(post.value).toEqual({ id: 1, body: 'Hi' })
    post.run({ postId: 1, body: 'Again' })
    expect(post.error).toBeUndefined()
    expect(post.isPending).toBe(true)
  })

  it('clears the refresh flag after an error: the last call asked for no refresh', async () => {
    const cause = new Error('boom')
    const results = [{ ok: true, value: { id: 1, body: 'Hi' }, refresh: true }]
    vi.stubGlobal('fetch', async () => {
      const body = results.shift()
      if (!body) throw cause
      return new Response(JSON.stringify(body))
    })
    const post = serverAction(createComment)
    await post.run({ postId: 1, body: 'Hi' })
    expect(post.refresh).toBe(true)
    await post.run({ postId: 1, body: 'Again' })
    expect(post).toMatchObject({ refresh: false, error: { kind: 'failed' } })
  })

  it('shows the last call that started: an earlier answer that comes later does not replace it', async () => {
    const answers = queuedFetch()
    const post = serverAction(createComment)
    const first = post.run({ postId: 1, body: 'one' })
    const second = post.run({ postId: 1, body: 'two' })
    answers[1]!(200, { ok: true, value: { id: 2, body: 'two' }, refresh: false })
    await second
    expect(post).toMatchObject({ isPending: false, value: { id: 2, body: 'two' } })
    answers[0]!(500, { ok: false, error: { kind: 'failed' } })
    // Each call still gives its own result.
    expect(await first).toBeUndefined()
    expect(post).toMatchObject({
      isPending: false,
      error: undefined,
      value: { id: 2, body: 'two' },
    })
  })

  it('stays pending while the last call runs, also when an earlier call ends', async () => {
    const answers = queuedFetch()
    const post = serverAction(createComment)
    const first = post.run({ postId: 1, body: 'one' })
    post.run({ postId: 1, body: 'two' })
    answers[0]!(200, { ok: true, value: { id: 1, body: 'one' }, refresh: false })
    expect(await first).toEqual({ id: 1, body: 'one' })
    expect(post).toMatchObject({ isPending: true, value: undefined })
  })

  it('takes a plain async function too: its error becomes a ServerFunctionError of kind failed', async () => {
    const cause = new Error('boom')
    const post = serverAction(async (n: number) => {
      if (n < 0) throw cause
      return n * 2
    })
    expect(await post.run(2)).toBe(4)
    expect(post).toMatchObject({ value: 4, refresh: false })
    await post.run(-1)
    expect(post.error).toMatchObject({ kind: 'failed', status: 0, cause })
  })
})

describe('serverAction in a template', () => {
  let page: Page | undefined
  afterEach(async () => {
    await page?.close()
    page = undefined
  })

  // The example of the guide: one button, with the state of the call in the DOM.
  const source =
    '{{#let (serverAction createComment) as |post|}}' +
    '<button type="button" disabled={{post.isPending}} ' +
    '{{on "click" (fn post.run (hash postId=@postId body=@body))}}>Post</button>' +
    '{{#if post.isPending}}<p class="pending">Posting</p>{{/if}}' +
    '{{#if post.error}}<p class="error">{{post.error.message}}</p>' +
    '<p class="field">{{post.error.fields.body}}</p>{{/if}}' +
    '{{#if post.value}}<p class="value">Comment {{post.value.id}}: {{post.value.body}}</p>{{/if}}' +
    '{{/let}}'
  const scope = () => ({ serverAction, createComment, on, fn, hash })

  function render(args: Record<string, unknown>) {
    page = openPage()
    const into = page.document.createElement('div')
    page.document.body.appendChild(into)
    renderComponent(template(source, { scope }), { into, args })
    return {
      button: () => into.querySelector('button')!,
      text: (selector: string) => into.querySelector(selector)?.textContent ?? null,
    }
  }

  it('shows pending, then the value', async () => {
    const answers = queuedFetch()
    const view = render({ postId: 1, body: 'Hi' })
    expect(view.button().disabled).toBe(false)
    view.button().click()
    await renderSettled()
    expect(view.button().disabled).toBe(true)
    expect(view.text('.pending')).toBe('Posting')
    answers[0]!(200, { ok: true, value: { id: 3, body: 'Hi' }, refresh: false })
    await tick()
    await renderSettled()
    expect(view.button().disabled).toBe(false)
    expect(view.text('.pending')).toBeNull()
    expect(view.text('.value')).toBe('Comment 3: Hi')
  })

  it('shows the message and the field messages of a 422', async () => {
    const answers = queuedFetch()
    const view = render({ postId: 1, body: '' })
    view.button().click()
    answers[0]!(422, {
      ok: false,
      error: { kind: 'invalid', fields: { body: ['must have 1 character or more'] } },
    })
    await tick()
    await renderSettled()
    expect(view.text('.error')).toBe('Some fields are not valid.')
    expect(view.text('.field')).toBe('must have 1 character or more')
    expect(view.text('.value')).toBeNull()
  })
})

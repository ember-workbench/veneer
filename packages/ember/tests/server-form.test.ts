// `<ServerForm>`: a form that posts to a server function. With no JavaScript, the browser posts
// it, and the host answers 303; the next server render shows the `form` state of the host. With
// JavaScript, the component posts the same body with `fetch` and shows the answer.
import { afterEach, describe, expect, it, vi } from 'vitest'
import Application from '@ember/application'
import type ApplicationInstance from '@ember/application/instance'
import { renderSettled } from '@ember/renderer'
import EmberRouter from '@ember/routing/router'
import { template } from '@ember/template-compiler/runtime'
import { stateScript, type FormState, type VeneerState } from '@veneer-ts/ssr'
import { createEmberRenderer } from '@veneer-ts/ssr/ember'
import { renderRequest } from '@veneer-ts/test-support'
import { serverFunction, VeneerService } from '@veneer-ts/ember'
import { ServerForm } from '@veneer-ts/ember/server-form'
import { openPage, type Page } from './support/dom'

class Router extends EmberRouter {
  override location = 'none'
  override rootURL = '/'
}
Router.map(function () {
  this.route('post', { path: '/posts/:id' })
})

class Resolver {
  static create() {
    return new this()
  }
  resolve() {
    return undefined
  }
}

const createComment = serverFunction<
  { postId: number; body: string },
  { id: number; body: string }
>(
  'create-comment',
  { properties: { 'post-id': {}, body: {} } },
  { properties: { id: {}, body: {} } },
)

// The example of the guide.
const source =
  '<ServerForm @fn={{createComment}} class="new" as |form|>' +
  '<input type="hidden" name="post-id" value="1">' +
  '<textarea name="body">{{form.values.body}}</textarea>' +
  '{{#if form.error}}<p class="error">{{form.error.message}}</p>' +
  '<p class="field">{{form.error.fields.body}}</p>' +
  '<p class="post-id">{{form.error.fields.postId}}</p>{{/if}}' +
  '{{#if form.value}}<p class="value">Comment {{form.value.id}}</p>{{/if}}' +
  '<button type="submit" disabled={{form.isPending}}>Post</button>' +
  '</ServerForm>'

function createApp() {
  const app = Application.create({ autoboot: false, Resolver })
  app.register('router:main', Router)
  app.register('service:veneer', VeneerService)
  app.register('template:application', template('{{outlet}}'))
  app.register('template:post', template(source, { scope: () => ({ ServerForm, createComment }) }))
  return app
}

const failed: FormState = {
  name: 'create-comment',
  error: { kind: 'invalid', fields: { body: ['is required'], 'post-id': ['must be an integer'] } },
  values: { 'post-id': '1x', body: '</b>' },
}

describe('<ServerForm> in a server render', () => {
  const render = createEmberRenderer({ app: createApp })

  it('writes the form, the return URL and the CSRF field of the host', async () => {
    const csrf = { field: 'authenticity_token', token: 'k9+/Zx==' }
    const { body } = await render(renderRequest({ url: '/posts/1?tab=x', csrf }))
    expect(body).toContain(
      '<form method="post" action="/_veneer/fn/create-comment" class="new">' +
        '<input name="_veneer_return" value="/posts/1?tab=x" type="hidden">' +
        '<input name="authenticity_token" value="k9+/Zx==" type="hidden">' +
        '<input name="post-id" value="1" type="hidden"><textarea name="body"></textarea>' +
        '<!----><!----><button type="submit">Post</button></form>',
    )
  })

  it('writes no CSRF field on a host with no CSRF', async () => {
    const { body } = await render(renderRequest({ url: '/posts/1' }))
    expect(body).toContain(
      '<input name="_veneer_return" value="/posts/1" type="hidden"><!----><input name="post-id"',
    )
  })

  it('shows the error and the values of the form state of the host', async () => {
    const { body } = await render(renderRequest({ url: '/posts/1', form: failed }))
    expect(body).toContain('<textarea name="body">&lt;/b&gt;</textarea>')
    expect(body).toContain('<p class="error">Some fields are not valid.</p>')
    expect(body).toContain('<p class="field">is required</p>')
    expect(body).toContain('<p class="post-id">must be an integer</p>')
  })

  it('shows no error for the form state of a different function', async () => {
    const form = { ...failed, name: 'delete-comment' }
    const { body } = await render(renderRequest({ url: '/posts/1', form }))
    expect(body).toContain('<textarea name="body"></textarea>')
    expect(body).not.toContain('class="error"')
  })
})

interface Sent {
  method: string
  url: string
  headers: Record<string, string>
  body: string | undefined
}

/** A fake `fetch`: a POST gets `answer`, a GET (the refresh) gets the state `next`. */
function fakeHost(answer: () => Response, next: VeneerState) {
  const sent: Sent[] = []
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    sent.push({
      method,
      url: String(url),
      headers: init.headers as Record<string, string>,
      body: init.body === undefined ? undefined : String(init.body),
    })
    return method === 'POST' ? answer() : new Response(JSON.stringify(next))
  })
  return sent
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

const STATE: VeneerState = {
  url: '/posts/1',
  props: {},
  csrf: 't1',
  csrfField: 'authenticity_token',
}

let page: Page | undefined
let instance: ApplicationInstance | undefined
afterEach(async () => {
  instance?.destroy()
  await renderSettled()
  instance = undefined
  await page?.close()
  page = undefined
  vi.unstubAllGlobals()
})

async function boot(state: VeneerState = STATE) {
  page = openPage(stateScript(state))
  page.window.history.replaceState(null, '', state.url)
  const into = page.document.createElement('div')
  into.id = 'root'
  page.document.body.appendChild(into)
  const app = createApp()
  await app.boot()
  instance = app.buildInstance()
  // `isInteractive`: the default comes from `hasDOM` when Ember loads, and Node has no DOM then
  // (ember-source 7.4.2, dist/dev/packages/@ember/application/instance.js, lines 400-436).
  await instance.boot({
    isBrowser: true,
    isInteractive: true,
    location: 'none',
    rootElement: '#root',
  })
  await instance.visit(state.url)
  await renderSettled()
  const form = into.querySelector('form')!
  return {
    form,
    text: (selector: string) => into.querySelector(selector)?.textContent ?? null,
    async submit(body: string) {
      into.querySelector('textarea')!.value = body
      const event = new page!.window.Event('submit', { cancelable: true, bubbles: true })
      form.dispatchEvent(event as unknown as Event)
      return event
    },
  }
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0))
  await renderSettled()
}

describe('<ServerForm> with JavaScript', () => {
  it('posts the form body with fetch, shows the value and refreshes the props', async () => {
    const sent = fakeHost(
      () => json(200, { ok: true, value: { id: 3, body: 'Hi' }, refresh: false }),
      {
        ...STATE,
        csrf: 't2',
      },
    )
    const view = await boot()
    const event = await view.submit('Hi')
    expect(event.defaultPrevented).toBe(true)
    await settle()

    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: '/_veneer/fn/create-comment',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Veneer-Function': '1',
        'X-CSRF-Token': 't1',
      },
    })
    // The fields of the form, in order. happy-dom 21 loses the value of an input that becomes
    // hidden after its value is set (Glimmer sets `type` last), so the values of the hidden
    // fields are not checked here: the server render tests and the Chromium test (the body of
    // the post with JavaScript) check them.
    expect(sent[0]!.body).toMatch(
      /^_veneer_return=[^&]*&authenticity_token=[^&]*&post-id=1&body=Hi$/,
    )
    // A success loads the props again, as the page after a 303 does.
    expect(sent.slice(1).map(call => call.method)).toEqual(['GET'])
    expect(view.text('.value')).toBe('Comment 3')
    expect(view.text('.error')).toBe(null)
  })

  it('posts the button of the submit, and the name of a file', async () => {
    const sent = fakeHost(() => json(500, {}), STATE)
    const { form } = await boot()
    const { document, window } = page!
    const file = document.createElement('input')
    Object.assign(file, { type: 'file', name: 'photo' })
    const button = document.createElement('button')
    Object.assign(button, { type: 'submit', name: 'mode', value: 'draft' })
    form.append(file, button)
    const event = new window.SubmitEvent('submit', {
      cancelable: true,
      submitter: button,
    } as object)
    form.dispatchEvent(event as unknown as Event)
    await settle()
    // No file is chosen, so the browser sends an empty name.
    expect(sent[0]!.body).toMatch(/&photo=&mode=draft$/)
  })

  it('shows the fields of a 422 in camel case, with no refresh', async () => {
    const sent = fakeHost(
      () =>
        json(422, {
          ok: false,
          error: { kind: 'invalid', fields: { body: ['is required'], 'post-id': ['is bad'] } },
        }),
      STATE,
    )
    const view = await boot()
    await view.submit('')
    await settle()
    expect(sent.map(call => call.method)).toEqual(['POST'])
    expect(view.text('.error')).toBe('Some fields are not valid.')
    expect(view.text('.field')).toBe('is required')
    expect(view.text('.post-id')).toBe('is bad')
  })

  it('shows the form state of the page after a post with no JavaScript', async () => {
    fakeHost(() => json(200, {}), STATE)
    const view = await boot({ ...STATE, form: failed })
    expect(view.text('.field')).toBe('is required')
    expect(view.form.querySelector('textarea')!.value).toBe('</b>')
  })
})

import { afterEach, describe, expect, it } from 'vitest'
import Application from '@ember/application'
import EmberRouter from '@ember/routing/router'
import Route from '@ember/routing/route'
import { array, concat, hash } from '@ember/helper'
import { renderComponent, renderSettled } from '@ember/renderer'
import { trackedObject } from '@ember/reactive/collections'
import { template } from '@ember/template-compiler/runtime'
import { createEmberRenderer } from '@veneer-ts/ssr/ember'
import { renderRequest } from '@veneer-ts/test-support'
import { Head } from '@veneer-ts/ember'
import { openPage, type Page } from './support/dom'

const scope = () => ({ Head, array, concat, hash })

class Router extends EmberRouter {
  override location = 'none'
  override rootURL = '/'
}
Router.map(function () {
  this.route('post', { path: '/posts/:id' })
})

class PostRoute extends Route {
  override model(params: { id: string }) {
    return { id: params.id, title: `Post ${params.id} & more`, summary: `About ${params.id}` }
  }
}

class Resolver {
  static create() {
    return new this()
  }
  resolve() {
    return undefined
  }
}

function createApp() {
  const app = Application.create({ autoboot: false, Resolver }) as Application
  app.register('router:main', Router)
  app.register('route:post', PostRoute)
  app.register(
    'template:application',
    template(
      '<Head @title="Blog" @meta={{array (hash name="description" content="All posts")}} />' +
        '<main>{{outlet}}</main>',
      { scope },
    ),
  )
  app.register('template:index', template('<h1>Home</h1>'))
  app.register(
    'template:post',
    template(
      '<Head @title={{@model.title}} ' +
        '@meta={{array (hash name="description" content=@model.summary) ' +
        '(hash property="og:title" content=@model.title)}} ' +
        '@link={{array (hash rel="alternate" href="/feed.xml")}} ' +
        '@canonical={{concat "https://blog.example/posts/" @model.id}} />' +
        '<h1>{{@model.title}}</h1>',
      { scope },
    ),
  )
  return app
}

describe('<Head> on the server', () => {
  it('writes the tags into the head of the render', async () => {
    const result = await createEmberRenderer({ app: createApp })(renderRequest({ url: '/' }))
    expect(result.head).toBe(
      '<title data-veneer-head>Blog</title>' +
        '<meta name="description" content="All posts" data-veneer-head>',
    )
    // A Head renders nothing in the body but an empty comment.
    expect(result.body).toBe('<!----><main><h1>Home</h1></main>')
  })

  it('lets a deeper Head win for the title, the canonical link and each meta key', async () => {
    const result = await createEmberRenderer({ app: createApp })(renderRequest({ url: '/posts/7' }))
    expect(result.head).toBe(
      '<title data-veneer-head>Post 7 &amp; more</title>' +
        '<meta name="description" content="About 7" data-veneer-head>' +
        '<meta property="og:title" content="Post 7 &amp; more" data-veneer-head>' +
        '<link rel="canonical" href="https://blog.example/posts/7" data-veneer-head>' +
        '<link rel="alternate" href="/feed.xml" data-veneer-head>',
    )
  })

  it('keeps the heads of the requests apart', async () => {
    const render = createEmberRenderer({ app: createApp })
    const [a, b] = await Promise.all([
      render(renderRequest({ url: '/posts/1' })),
      render(renderRequest({ url: '/posts/2' })),
    ])
    expect(a.head).toContain('<title data-veneer-head>Post 1 &amp; more</title>')
    expect(a.head).not.toContain('Post 2')
    expect(b.head).toContain('<title data-veneer-head>Post 2 &amp; more</title>')
  })
})

describe('<Head> in the browser', () => {
  let page: Page | undefined
  afterEach(async () => {
    await page?.close()
    page = undefined
  })

  // Renders `source` into a new element of the page, as an app or an island does.
  function render(source: string, args: Record<string, unknown> = {}) {
    const into = page!.document.createElement('div')
    page!.document.body.appendChild(into)
    return renderComponent(template(source, { scope }), { into, args })
  }
  const head = () => page!.document.head.innerHTML

  it('updates document.head, and removes its tags when it is destroyed', async () => {
    page = openPage()
    const result = render(
      '<Head @title="Hi" @meta={{array (hash name="robots" content="none")}} @canonical="/a" />',
    )
    expect(page.document.title).toBe('Hi')
    expect(head()).toBe(
      '<title data-veneer-head="">Hi</title>' +
        '<meta name="robots" content="none" data-veneer-head="">' +
        '<link rel="canonical" href="/a" data-veneer-head="">',
    )
    result.destroy()
    await renderSettled()
    expect(head()).toBe('')
  })

  it('lets a later Head win for the title, until it is destroyed', async () => {
    page = openPage()
    const state = trackedObject({ show: true })
    const result = render('<Head @title="App" />{{#if @state.show}}<Head @title="Page" />{{/if}}', {
      state,
    })
    expect(page.document.title).toBe('Page')
    state.show = false
    await renderSettled()
    expect(page.document.title).toBe('App')
    expect(head()).toBe('<title data-veneer-head="">App</title>')
    result.destroy()
  })

  it('updates the tags in place when the args change', async () => {
    page = openPage()
    const state = trackedObject({ title: 'One', description: 'First' })
    const result = render(
      '<Head @title={{@state.title}} ' +
        '@meta={{array (hash name="description" content=@state.description)}} />',
      { state },
    )
    const [title, meta] = [...page.document.head.children]
    state.title = 'Two'
    state.description = 'Second'
    await renderSettled()
    expect(page.document.title).toBe('Two')
    expect(page.document.head.children[0]).toBe(title)
    expect(page.document.head.children[1]).toBe(meta)
    expect(meta!.getAttribute('content')).toBe('Second')
    result.destroy()
  })

  it('takes over the tags of the server render, with no copy', async () => {
    page = openPage()
    page.document.head.innerHTML =
      '<title data-veneer-head>Server</title>' +
      '<meta name="description" content="From the server" data-veneer-head>' +
      '<meta name="old" content="Gone" data-veneer-head>'
    const serverTitle = page.document.head.querySelector('title')
    const result = render(
      '<Head @title="Client" @meta={{array (hash name="description" content="From the client")}} />',
    )
    expect(head()).toBe(
      '<title data-veneer-head="">Client</title>' +
        '<meta name="description" content="From the client" data-veneer-head="">',
    )
    expect(page.document.head.querySelector('title')).toBe(serverTitle)
    result.destroy()
  })

  it('keeps the element of each tag of the server render that it still wants', async () => {
    page = openPage()
    page.document.head.innerHTML =
      '<!-- a comment --> <meta name="static" content="stays">' +
      '<meta name="robots" content="none" data-veneer-head>' +
      '<meta property="og:title" content="Old" data-veneer-head>' +
      '<link rel="canonical" href="/old" data-veneer-head>' +
      '<link rel="alternate" href="/feed.xml" data-veneer-head>' +
      // A second tag with the same key, a tag with no key, and a tag that `<Head>` cannot write.
      '<meta name="robots" content="twice" data-veneer-head>' +
      '<meta content="no key" data-veneer-head>' +
      '<style data-veneer-head></style>'
    const elements = [...page.document.head.children]
    const result = render(
      '<Head @canonical="/new" @link={{array (hash rel="alternate" href="/feed.xml")}} ' +
        '@meta={{array (hash name="robots" content="none") (hash property="og:title" content="New")}} />',
    )
    expect([...page.document.head.children]).toEqual(elements.slice(0, 5))
    for (const [i, element] of elements.slice(0, 5).entries())
      expect(page.document.head.children[i]).toBe(element)
    expect(elements[2]!.getAttribute('content')).toBe('New')
    expect(elements[3]!.getAttribute('href')).toBe('/new')
    result.destroy()
    await renderSettled()
    expect(page.document.head.querySelectorAll('*')).toHaveLength(1)
  })

  it('asserts in development that each meta has a name or a property', () => {
    page = openPage()
    expect(() => render('<Head @meta={{array (hash content="no name")}} />')).toThrow(
      'Head: each meta needs a name or a property',
    )
    expect(() => render('<Head @link="/not/an/array" />')).toThrow(
      'Head: @link must be an array of objects',
    )
  })

  it('puts its title before the static title of the page, so the browser shows it', async () => {
    page = openPage()
    page.document.head.innerHTML = '<title>Static</title>'
    const result = render('<Head @title="Dynamic" />')
    expect(page.document.title).toBe('Dynamic')
    result.destroy()
    await renderSettled()
    expect(page.document.title).toBe('Static')
  })
})

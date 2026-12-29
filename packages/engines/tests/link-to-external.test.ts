// `<LinkToExternal>`: a link from an engine to a route of its host.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type ApplicationInstance from '@ember/application/instance'
import { destroy } from '@ember/destroyable'
import { array, hash } from '@ember/helper'
import { renderComponent, renderSettled } from '@ember/renderer'
import { trackedObject } from '@ember/reactive/collections'
import { template } from '@ember/template-compiler/runtime'
import { dom } from '@harnessed-ts/dom'
import '@harnessed-ts/should/register'
import userEvent from '@testing-library/user-event'
import { LinkToExternal } from '@veneer-ts/engines'
import { openPage, type Page } from '../../ember/tests/support/dom'
import { LinkHarness } from './support/harnesses'
import { bootHost, engineClass, hostRouter, mount } from './support/host'

let page: Page
let host: ApplicationInstance
let state: { model: unknown }

beforeEach(() => {
  page = openPage()
  state = trackedObject<{ model: unknown }>({ model: undefined })
})
afterEach(async () => {
  destroy(host)
  await page.close()
})

/** Boots a host that mounts an engine at two places. The engine renders `source`. */
async function start(source: string): Promise<void> {
  const scope = () => ({ LinkToExternal, array, hash, state })
  host = await bootHost(
    {
      map() {
        this.route('account')
        this.route('item', { path: '/items/:item_id' })
        this.mount('blog')
        this.mount('blog', { as: 'news' })
      },
      engines: {
        blog: {
          dependencies: { externalRoutes: { home: 'account', item: 'item', other: 'news' } },
        },
      },
      modules: {
        './templates/application': template(
          '<LinkToExternal @route="account">Account of the host</LinkToExternal>{{outlet}}',
          { scope },
        ),
        './engines/blog': engineClass(
          'blog',
          { externalRoutes: ['home', 'item', 'other'] },
          { './templates/application': template(source, { scope }) },
        ),
        './route-maps/blog': () => undefined,
      },
    },
    page.document,
  )
}

/** Opens `url` in the host of `start`. */
async function open(source: string, url = '/blog'): Promise<LinkHarness> {
  await start(source)
  await host.visit(url)
  await renderSettled()
  return new LinkHarness(
    dom({
      user: userEvent.setup({ document: page.document }),
      container: page.document.body as HTMLElement,
      afterAction: renderSettled,
    }),
  )
}

/** Sends a click to the link with `text`, and says if the link left it to the browser. */
function click(text: string, init: MouseEventInit = {}): boolean {
  const link = [...page.document.querySelectorAll('a')].find(a => a.textContent === text)
  if (!link) throw new Error(`no link "${text}"`)
  const event = new page.window.MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    ...(init as object),
  })
  // The page of the test does not navigate.
  let isPrevented = false
  page.document.addEventListener(
    'click',
    last => {
      isPrevented = last.defaultPrevented
      last.preventDefault()
    },
    { once: true },
  )
  link.dispatchEvent(event as unknown as Event)
  return !isPrevented
}

describe('the URL', () => {
  it('is the URL of the route that the host gives', async () => {
    const links = await open('<LinkToExternal @route="home">Home</LinkToExternal>')
    await (await links.named('Home')).href.should.equal('/account')
  })

  it('has the model, the models and the query params', async () => {
    const links = await open(
      '<LinkToExternal @route="item" @model="42" @query={{hash tab="details"}}>One</LinkToExternal>' +
        '<LinkToExternal @route="item" @models={{array 7}}>List</LinkToExternal>',
    )
    await (await links.named('One')).href.should.equal('/items/42?tab=details')
    await (await links.named('List')).href.should.equal('/items/7')
  })

  it('is "#" until the model is there', async () => {
    const links = await open(
      '<LinkToExternal @route="item" @model={{state.model}}>Item</LinkToExternal>',
    )
    const link = await links.named('Item')
    await link.href.should.equal('#')
    await link.isActive.should.equal(false)
    state.model = '7'
    await renderSettled()
    await link.href.should.equal('/items/7')
  })

  it('is absent before the first transition when the route needs a model', async () => {
    await start('')
    const engine = mount(host, 'blog')
    await engine.boot()
    const links = template(
      '<LinkToExternal @route="home">Home</LinkToExternal>' +
        '<LinkToExternal @route="item">Item</LinkToExternal>',
      { scope: () => ({ LinkToExternal }) },
    )
    renderComponent(links, {
      owner: engine,
      into: page.document.body,
      env: { document: page.document, isInteractive: true, hasDOM: true },
    })
    await renderSettled()
    const urls = [...page.document.querySelectorAll('a')].map(link => link.getAttribute('href'))
    expect(urls).toEqual(['/account', null])
  })

  it('takes the name of a host route in a template of the host', async () => {
    const links = await open('')
    await (await links.named('Account of the host')).href.should.equal('/account')
  })

  it('gives the attributes and the block to the link', async () => {
    await open('<LinkToExternal @route="home" class="nav" title="Go home">Home</LinkToExternal>')
    const link = page.document.querySelector('a[title="Go home"]')
    expect(link?.classList.contains('nav')).toBe(true)
    expect(link?.textContent).toBe('Home')
  })
})

describe('the class `active`', () => {
  const source =
    '<LinkToExternal @route="other">Other</LinkToExternal>' +
    '<LinkToExternal @route="home" @current-when="item other">Home when other</LinkToExternal>' +
    '<LinkToExternal @route="home" @current-when={{true}}>Home always</LinkToExternal>' +
    '<LinkToExternal @route="other" @current-when={{false}}>Other never</LinkToExternal>'

  it('shows that the host route is current', async () => {
    const links = await open(source, '/news')
    await (await links.named('Other')).isActive.should.equal(true)
    await (await links.named('Home when other')).isActive.should.equal(true)
    await (await links.named('Home always')).isActive.should.equal(true)
    await (await links.named('Other never')).isActive.should.equal(false)
  })

  it('is absent on a different route', async () => {
    const links = await open(source, '/blog')
    await (await links.named('Other')).isActive.should.equal(false)
    await (await links.named('Home when other')).isActive.should.equal(false)
    await (await links.named('Home always')).isActive.should.equal(true)
  })
})

describe('a click', () => {
  it('goes to the route of the host', async () => {
    const links = await open('<LinkToExternal @route="home">Home</LinkToExternal>')
    await (await links.named('Home')).follow()
    expect(hostRouter(host).currentURL).toBe('/account')
  })

  it('replaces the URL with @replace', async () => {
    await open(
      '<LinkToExternal @route="home">Home</LinkToExternal>' +
        '<LinkToExternal @route="home" @replace={{true}}>Replace</LinkToExternal>',
    )
    const router = hostRouter(host)
    const replaceWith = vi.spyOn(router, 'replaceWith').mockReturnValue(undefined as never)
    const transitionTo = vi.spyOn(router, 'transitionTo').mockReturnValue(undefined as never)
    expect(click('Replace')).toBe(false)
    expect(replaceWith).toHaveBeenCalledExactlyOnceWith('account')
    expect(transitionTo).not.toHaveBeenCalled()
    expect(click('Home')).toBe(false)
    expect(transitionTo).toHaveBeenCalledExactlyOnceWith('account')
  })

  it('does nothing until the model is there', async () => {
    await open('<LinkToExternal @route="item" @model={{state.model}}>Item</LinkToExternal>')
    const transitionTo = vi.spyOn(hostRouter(host), 'transitionTo')
    expect(click('Item')).toBe(false)
    expect(transitionTo).not.toHaveBeenCalled()
  })

  it('that a listener of the page stopped does nothing', async () => {
    await open('<LinkToExternal @route="home">Home</LinkToExternal>')
    const transitionTo = vi.spyOn(hostRouter(host), 'transitionTo')
    page.document.addEventListener('click', event => event.preventDefault(), {
      capture: true,
      once: true,
    })
    click('Home')
    expect(transitionTo).not.toHaveBeenCalled()
  })

  it.each([
    { metaKey: true },
    { ctrlKey: true },
    { shiftKey: true },
    { altKey: true },
    { button: 1 },
  ])('with %o is for the browser', async init => {
    await open('<LinkToExternal @route="home">Home</LinkToExternal>')
    const transitionTo = vi.spyOn(hostRouter(host), 'transitionTo')
    expect(click('Home', init)).toBe(true)
    expect(transitionTo).not.toHaveBeenCalled()
  })

  it('on a link with target="_blank" is for the browser, and "_self" is not', async () => {
    await open(
      '<LinkToExternal @route="home" target="_blank">Blank</LinkToExternal>' +
        '<LinkToExternal @route="home" target="_self">Self</LinkToExternal>',
    )
    const transitionTo = vi
      .spyOn(hostRouter(host), 'transitionTo')
      .mockReturnValue(undefined as never)
    expect(click('Blank')).toBe(true)
    expect(transitionTo).not.toHaveBeenCalled()
    expect(click('Self')).toBe(false)
    expect(transitionTo).toHaveBeenCalledExactlyOnceWith('account')
  })
})

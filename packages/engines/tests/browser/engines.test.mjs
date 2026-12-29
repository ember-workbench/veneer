// Lazy engines in a real host app. `@embroider/compat` and Vite build the host in `tests/apps/host`
// for production, with its three engines, and Chromium (Playwright) opens it.
//
// Run it after the build of @veneer-ts/engines:
//   node --test packages/engines/tests/browser/engines.test.mjs
// It needs Playwright and Chromium on the machine. Vitest does not run it (it is not a .test.ts).
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { extname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { pw } from '@harnessed-ts/playwright'
import '@harnessed-ts/should/register'
import { AppPage } from '../support/harnesses.ts'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const app = fileURLToPath(new URL('../apps/host/', import.meta.url))
const dist = join(app, 'dist')
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' }
const ORIGIN = 'http://host.test'

/** A text that only the code of the engine has, and that the minifier keeps. */
const MARKS = { blog: 'reads the blog', comments: 'Leave the comments', shop: 'buys in the shop' }

let browser
before(
  async () => {
    // FORCE_BUILD_TESTS also builds tests/index.html, the page that calls `loadEngine`.
    await promisify(execFile)('pnpm', ['exec', 'vite', 'build', '--logLevel', 'warn'], {
      cwd: app,
      env: { ...process.env, FORCE_BUILD_TESTS: 'true' },
    })
    browser = await chromium.launch()
  },
  { timeout: 180_000 },
)
after(() => browser?.close())

/** Opens `url` in a new page. `engines()` gives the engines whose code the page has. */
async function open(t, url) {
  const page = await browser.newPage()
  t.after(() => page.close())
  const errors = []
  const scripts = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => message.type() === 'error' && errors.push(message.text()))
  await page.route(`${ORIGIN}/**`, route => {
    const { pathname } = new URL(route.request().url())
    const isFile = extname(pathname) !== ''
    // Each URL with no file is a route of the host.
    const body = readFileSync(join(dist, isFile ? pathname : 'index.html'), 'utf8')
    if (pathname.endsWith('.js')) scripts.push(body)
    return route.fulfill({ contentType: TYPES[isFile ? extname(pathname) : '.html'], body })
  })
  await page.goto(`${ORIGIN}${url}`)
  return {
    page,
    app: new AppPage(pw(page)),
    path: () => page.evaluate(() => globalThis.location.pathname + globalThis.location.search),
    scripts,
    engines: () =>
      Object.keys(MARKS).filter(name => scripts.some(code => code.includes(MARKS[name]))),
    // The end of each test: the page has no error.
    noErrors: () => assert.deepEqual(errors, []),
  }
}

test('an engine loads only when a person opens it', async t => {
  const { app, path, engines, noErrors } = await open(t, '/')
  await app.title.should.equal('Home')
  assert.deepEqual(engines(), [])
  // The host has the route maps, so it makes the URL of a route in an engine that is not loaded.
  await app.href('Post 7').should.equal('/blog/posts/7')

  await app.follow('Blog')
  await app.title.should.equal('Blog')
  assert.equal(await path(), '/blog')
  assert.deepEqual(engines(), ['blog'])
  noErrors()
})

test('the host does not load the template compiler', async t => {
  const { app, scripts, noErrors } = await open(t, '/blog')
  await app.title.should.equal('Blog')
  // An error text of the parser of Handlebars, which only the template compiler has.
  assert.ok(!scripts.some(code => code.includes('Parse error on line')))
  noErrors()
})

test('nested routes: a link in the engine, a link of the host, and the URL', async t => {
  const { app, path, noErrors } = await open(t, '/blog')
  await app.section.should.equal('Posts, new first')
  await app.href('Post 1').should.equal('/blog/posts/1')
  await app.follow('Post 1')
  await app.section.should.equal('Post 1')
  assert.equal(await path(), '/blog/posts/1')

  await app.follow('Post 7')
  await app.section.should.equal('Post 7')
  assert.equal(await path(), '/blog/posts/7')
  noErrors()

  const direct = await open(t, '/blog/posts/5')
  await direct.app.section.should.equal('Post 5')
  direct.noErrors()
})

test('a query param of an engine stays when a person comes back', async t => {
  const { app, path, noErrors } = await open(t, '/blog')
  await app.follow('Old first')
  await app.section.should.equal('Posts, old first')
  assert.equal(await path(), '/blog?sort=old')
  await app.follow('Post 1')
  await app.section.should.equal('Post 1')
  await app.follow('All posts')
  await app.section.should.equal('Posts, old first')
  noErrors()
})

test('an engine in an engine loads when a person opens it, with its own routes', async t => {
  const { app, path, engines, noErrors } = await open(t, '/blog')
  await app.title.should.equal('Blog')
  await app.follow('Comments')
  await app.section.should.equal('Comments')
  assert.equal(await path(), '/blog/comments')
  assert.deepEqual(engines(), ['blog', 'comments'])
  // `home` is the route `account` for the blog, and `index` for the comments.
  await app.href('Your account').should.equal('/account')
  await app.href('Leave the comments').should.equal('/')
  await app.follow('Leave the comments')
  await app.title.should.equal('Home')
  noErrors()
})

test('links between the engine and the host', async t => {
  const { app, path, noErrors } = await open(t, '/blog')
  await app.href('Your account').should.equal('/account')
  await app.follow('Your account')
  await app.title.should.equal('Account')
  assert.equal(await path(), '/account')

  await app.follow('Blog')
  await app.href('Item 42').should.equal('/items/42?tab=details')
  await app.follow('Item 42')
  await app.title.should.equal('Item 42, details')
  assert.equal(await path(), '/items/42?tab=details')
  noErrors()
})

test('the router service of the engine: a route of the engine, and a route of the host', async t => {
  const { app, path, noErrors } = await open(t, '/blog')
  await app.press('Open post 3')
  await app.section.should.equal('Post 3')
  assert.equal(await path(), '/blog/posts/3')
  await app.press('Leave the blog')
  await app.title.should.equal('Account')
  noErrors()
})

test('two engines in one host use the same service of the host', async t => {
  const { app, path, engines, noErrors } = await open(t, '/shop')
  await app.title.should.equal('Shop')
  assert.deepEqual(engines(), ['shop'])
  await app.person.should.equal('Ada buys in the shop')
  await app.press('Sign in as Grace')
  await app.person.should.equal('Grace buys in the shop')

  // From one engine to the other: the host gives the route.
  await app.follow('Post 9')
  await app.title.should.equal('Blog')
  await app.section.should.equal('Post 9')
  assert.equal(await path(), '/blog/posts/9')
  assert.deepEqual(engines(), ['blog', 'shop'])
  await app.person.should.equal('Grace reads the blog')

  await app.follow('Your cart')
  await app.section.should.equal('Cart')
  assert.equal(await path(), '/shop/cart')
  noErrors()
})

test('one engine at two places: each has its own URLs', async t => {
  const { app, path, noErrors } = await open(t, '/news')
  await app.title.should.equal('Blog')
  await app.href('Post 1').should.equal('/news/posts/1')
  await app.press('Open post 3')
  await app.section.should.equal('Post 3')
  assert.equal(await path(), '/news/posts/3')
  await app.follow('Blog')
  await app.href('Post 1').should.equal('/blog/posts/1')
  noErrors()
})

test('`loadEngine` loads a lazy engine of the build', async t => {
  const { page, noErrors } = await open(t, '/tests/index.html')
  const output = await page.waitForFunction(
    () => globalThis.document.querySelector('output')?.value,
  )
  assert.deepEqual(JSON.parse(await output.jsonValue()), {
    engine: 'blog',
    mountPoint: 'fixture-blog',
    isSessionOfHost: true,
    externalUrl: '/items/42',
  })
  noErrors()
})

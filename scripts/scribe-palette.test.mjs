// The Scribe palette of the site: the search index, and the palette on each page.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { SITE, indexOf, pagesOf } from './scribe-palette/index.mjs'

test('the search index has the headings of the landing page and the demos', () => {
  const titles = indexOf().map(entry => entry.title)
  for (const heading of ['Eight changes to Ember', 'Plugins on stock Ember', 'The island boots'])
    assert.ok(titles.includes(heading), `no entry for "${heading}"`)
  const eight = indexOf().find(entry => entry.title === 'Eight changes to Ember')
  assert.equal(eight.url, 'index.html#adds-title')
})

test('the index has the hand-written pages, not the knowledge base copy', () => {
  const urls = pagesOf().map(page => page.url)
  assert.ok(urls.includes('index.html') && urls.includes('demos/ssr-islands/index.html'))
  assert.ok(!urls.some(url => /^(docs|vendor)\/|^social-card/.test(url)))
})

test('each page loads the palette and has one target for it', () => {
  for (const file of ['palette.js', 'palette.css'])
    assert.ok(existsSync(join(SITE, 'vendor/scribe-palette', file)), `no vendor/${file}`)
  for (const { url, html } of pagesOf()) {
    assert.equal(html.match(/data-scribe-palette\b/g)?.length, 1, url)
    assert.match(html, /<script src="(\.\.\/)*site\.js" defer><\/script>/, url)
    assert.match(html, /data-label="Search the guide"/, url)
    assert.match(html, /href="(\.\.\/)*vendor\/scribe-palette\/palette\.css"/, url)
    assert.match(
      html,
      /<script type="module" src="(\.\.\/)*vendor\/scribe-palette\/palette\.js"><\/script>/,
      url,
    )
  }
})

test('no title of the search index has the "#" of a section link', () => {
  for (const entry of indexOf()) assert.doesNotMatch(entry.title, /#$/, entry.url)
})

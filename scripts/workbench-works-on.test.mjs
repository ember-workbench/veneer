// The site shows the shared Ember Workbench "Works on" rack at the top of #servers: a gem for each
// host that a package of the repo plugs into. Its source is workbench-works-on.json. The copy of
// the kit in scripts/workbench-works-on/ writes the rack into docs/site/index.html (do not edit
// either). After a release, run `node scripts/workbench-works-on/works-on.mjs --registries`.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const KIT = new URL('./workbench-works-on/works-on.mjs', import.meta.url)
const SETTINGS = join(ROOT, 'workbench-works-on.json')
const read = path => readFileSync(join(ROOT, path), 'utf8')
// The start marker of the kit (START of works-on.mjs).
const START =
  '<!-- workbench-works-on: written by scripts/workbench-works-on/works-on.mjs; do not edit -->'

test('the rack is current, the kit has no hand edit, and each entry names a package folder', async () => {
  assert.ok(existsSync(SETTINGS), 'workbench-works-on.json is missing')
  assert.ok(existsSync(KIT), 'scripts/workbench-works-on/ is missing')
  const { check } = await import(KIT.href)
  assert.deepEqual(check(ROOT), [])
})

test('the rack has the host packages that the release publishes, with Django', () => {
  const config = JSON.parse(read('workbench-works-on.json'))
  const all = config.shelves.flatMap(shelf => shelf.entries)
  assert.deepEqual(
    all.map(entry => [entry.host, entry.package, entry.registry]),
    [
      ['rails', 'veneer-rails', 'rubygems'],
      ['django', 'veneer-django', 'pypi'],
      ['fastapi', 'veneer-fastapi', 'pypi'],
      ['express', '@veneer-ts/express', 'npm'],
      ['fastify', '@veneer-ts/fastify', 'npm'],
      ['hono', '@veneer-ts/hono', 'npm'],
      ['nestjs', '@veneer-ts/nestjs', 'npm'],
      ['nextjs', '@veneer-ts/next', 'npm'],
    ],
  )
  // The release kit publishes each gem and each PyPI package of the rack, with its core.
  const kit = JSON.parse(read('release-kit.json'))
  assert.equal(kit.repo, 'ember-workbench/veneer')
  assert.deepEqual(
    kit.pypi.map(p => p.name),
    ['veneer-core', 'veneer-django', 'veneer-fastapi'],
  )
  assert.deepEqual(
    kit.rubygems.map(g => g.name),
    ['veneer-core', 'veneer-rails'],
  )
})

test('the Python packages and the gems have a version to release, and pin the same core', () => {
  // 0.0.0 is a claim stub, not a release, so the rack would keep "Next release" after it.
  const version = /^version = "(.+)"$/m.exec(read('python/veneer-core/pyproject.toml'))[1]
  assert.notEqual(version, '0.0.0')
  for (const pkg of ['veneer-django', 'veneer-fastapi']) {
    const text = read(`python/${pkg}/pyproject.toml`)
    assert.equal(/^version = "(.+)"$/m.exec(text)[1], version, pkg)
    assert.match(
      text,
      new RegExp(`"veneer-core\\[[a-z,]+\\]==${version.replaceAll('.', '\\.')}"`),
      pkg,
    )
  }
  assert.match(read('ruby/veneer-core/lib/veneer/version.rb'), new RegExp(`VERSION = "${version}"`))
})

test('the site has a Servers section with the rack at its top, and a link to it in the bar', () => {
  const html = read('docs/site/index.html')
  const at = html.indexOf('<section class="section soft" id="servers"')
  assert.ok(at >= 0, 'the page has no #servers section')
  const top = html.slice(at, html.indexOf(START))
  assert.match(top, /<p class="eyebrow">Works on<\/p>/)
  assert.match(top, /Server packages for Rails, Django, FastAPI and Node/)
  assert.ok(html.indexOf(START) > at, 'the rack is not in #servers')
  assert.ok(
    html.indexOf('id="servers"') < html.indexOf('id="status"'),
    '#servers comes before #status',
  )
  assert.match(html, /<li class="wide-only"><a href="#servers">Servers<\/a><\/li>/)
})

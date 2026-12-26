// The registry of this repo: copy.config.json gives the Veneer parts that an app can own, and a
// copy of each part has every file that it imports.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRegistry } from '../lib/build-registry.mjs'
import { run } from '../lib/copy.mjs'

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = mkdtempSync(join(tmpdir(), 'veneer-registry-'))
const manifest = buildRegistry({ configFile: join(pkg, 'copy.config.json'), outDir })

test('the registry has <Head>, the islands, withArgs and the query params', () => {
  assert.deepEqual(Object.keys(manifest.items), ['head', 'islands', 'query-params', 'with-args'])
  assert.equal(manifest.command, 'veneer')
  assert.equal(manifest.config, 'veneer.json')
  assert.equal(manifest.path, 'app/veneer')
  assert.equal(
    manifest.version,
    JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version,
  )
})

test('each part has the files that it imports, and no server code', () => {
  assert.deepEqual(manifest.items.head.files, ['ember/head.ts'])
  assert.deepEqual(manifest.items.islands.files, ['ember/islands.ts', 'ember/island-names.ts'])
  assert.deepEqual(manifest.items['with-args'].files, ['shims/with-args.ts', 'shims/version.ts'])
  assert.deepEqual(manifest.items['query-params'].files.toSorted(), [
    'query-params/codecs.ts',
    'query-params/define.ts',
    'query-params/index.ts',
    'query-params/router.ts',
  ])
  for (const [name, item] of Object.entries(manifest.items)) {
    for (const file of item.files) {
      assert.ok(existsSync(join(outDir, 'files', file)), `${name}: ${file}`)
      assert.doesNotMatch(file, /^(?:ssr|compiler|router|express|fastify|hono|nestjs|next)\//)
    }
    for (const other of item.registryDependencies)
      assert.ok(manifest.items[other], `${name}: ${other}`)
    // Each part imports only Ember: a copy installs no npm package.
    assert.deepEqual(item.dependencies, [], name)
  }
})

test('add head islands copies the files into app/veneer and records them in veneer.json', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'veneer-app-'))
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({ name: 'my-app', devDependencies: { typescript: '^5.9.0' } }),
  )
  const installs = []
  const out = []
  const code = await run(['add', 'head', 'islands'], {
    cwd,
    registryDir: outDir,
    isTTY: false,
    stdout: text => out.push(text),
    stderr: text => out.push(text),
    install: (pm, specs) => installs.push({ pm, specs }),
  })
  assert.equal(code, 0, out.join(''))
  for (const file of ['ember/head.ts', 'ember/islands.ts', 'ember/island-names.ts']) {
    assert.equal(
      readFileSync(join(cwd, 'app/veneer', file), 'utf8'),
      readFileSync(join(pkg, '../ember/src', file.slice('ember/'.length)), 'utf8'),
      file,
    )
  }
  const record = JSON.parse(readFileSync(join(cwd, 'veneer.json'), 'utf8'))
  assert.equal(record.path, 'app/veneer')
  assert.deepEqual(Object.keys(record.files), [
    'ember/head.ts',
    'ember/island-names.ts',
    'ember/islands.ts',
  ])
  assert.deepEqual(installs, [])
  assert.match(out.join(''), /Created app\/veneer\/ember\/head\.ts/)
})

// The docs name the items of this registry: each `add` command in the site, the guide page and
// the READMEs names an item, and the guide page lists each item.
const repo = join(pkg, '../..')
const DOCS = [
  'docs/site/index.html',
  'docs/site/guide/copy/index.html',
  'README.md',
  'packages/codemod/README.md',
]
/**
 * The text of a page. The site highlights each code block with a span for each token, so the
 * tags go. The end of an inline code ends a command.
 */
const textOf = file =>
  readFileSync(join(repo, file), 'utf8')
    .replace(/<\/code\s*>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x3C;|&lt;/g, '<')
    .replace(/&gt;/g, '>')

/** The items of each `npx @veneer-ts/codemod add <items>` command of a text. */
const addCommands = text =>
  [...text.matchAll(/@veneer-ts\/codemod(?:@[\w.-]+)? add((?:[ \t]+[a-z][\w-]*)+)/g)].map(match =>
    match[1].trim().split(/\s+/),
  )

test('each add command of the docs names an item of the registry', () => {
  for (const file of DOCS) {
    const commands = addCommands(textOf(file))
    assert.ok(commands.length > 0, `${file} has no add command`)
    for (const names of commands)
      for (const name of names) assert.ok(manifest.items[name], `${file}: add ${names.join(' ')}`)
  }
})

test('the guide page has an add command for each item of the registry', () => {
  const named = addCommands(textOf('docs/site/guide/copy/index.html')).flat()
  for (const name of Object.keys(manifest.items))
    assert.ok(named.includes(name), `the guide has no "add ${name}"`)
})

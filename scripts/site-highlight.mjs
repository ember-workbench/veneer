#!/usr/bin/env node
// `pnpm site:highlight`: highlights the code blocks of the landing page (docs/site/index.html),
// of each demo page (docs/site/demos/<name>/index.html) and of each guide page
// (docs/site/guide/<name>/index.html)
// with Shiki, in the page itself, so that the page loads no highlighter from off the page.
// First, it gives each block two variants, Veneer and stock Ember (plan:
// ~/dev/workbench-dogfood-plan.md, Phase 5). Write the stock Ember block. The codemod writes the
// Veneer variant. When the codemod cannot make the change, write the Veneer block after the stock
// block, with `data-variant="veneer"`. docs/site/code-variants.js is the toggle.
// Each block names its language: `<pre data-lang="ts"><code>…</code></pre>`. The script reads
// the text of each block again, so you can run it after you change a block. The same script
// highlights the landing page of Lattice.
//
//   pnpm site:highlight

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codeToHtml } from 'shiki'
import { codeVariants } from './code-variants/code-variants.mjs'

const site = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'docs', 'site')
const demos = join(site, 'demos')

/** The `index.html` of each folder of `folder`. */
const pagesIn = folder =>
  existsSync(folder)
    ? readdirSync(folder, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && existsSync(join(folder, entry.name, 'index.html')))
        .map(entry => join(folder, entry.name, 'index.html'))
    : []

/** The page of each demo: docs/site/demos/<name>/index.html. */
export const demoPages = pagesIn(demos)

/** The page of each guide: docs/site/guide/<name>/index.html. */
export const guidePages = pagesIn(join(site, 'guide'))

/** The landing page, each demo page and each guide page. */
const pages = [join(site, 'index.html'), ...demoPages, ...guidePages]

// The code blocks are dark in the two schemes, so one theme. Its tokens meet WCAG AA contrast on
// a dark background.
const THEME = 'github-dark-high-contrast'

/** The colours of the theme, and the code colours of the Workbench pages that take their place. */
const COLORS = {
  '#72f088': '#F49A8B',
  '#91cbff': '#E6B962',
  '#addcff': '#7BCF9D',
  '#bdc4cc': '#9DA0A6',
  '#dbb7ff': '#8FB7F0',
  '#f0f3f6': '#EDEDEE',
  '#ff9492': '#CF9BEE',
  '#ffb1af': '#F49A8B',
  '#ffb757': '#E6B962',
}

/** The text of an HTML fragment: no tags, and the entities that the page uses decoded. */
export const text = fragment =>
  fragment
    .replace(/<[^>]+>/g, '')
    .replace(/&#x3C;|&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')

/** The page with each `<pre data-lang>` block highlighted. */
export async function highlightPage(html) {
  // Prettier can break the opening tag over lines, so allow white space in it.
  const blocks = /<pre\s+data-lang="([\w-]+)"\s*><code>([\s\S]*?)<\/code><\/pre>/g
  let out = html
  for (const [whole, lang, body] of html.matchAll(blocks)) {
    const shiki = await codeToHtml(text(body), {
      lang,
      theme: THEME,
      colorReplacements: COLORS,
    })
    const tokens = shiki.match(/<code>([\s\S]*)<\/code>/)[1]
    out = out.replace(whole, `<pre data-lang="${lang}"><code>${tokens}</code></pre>`)
  }
  return out
}

/** Veneer is on no registry yet. Set it to true at the first release. */
const RELEASED = false

const escape = code => code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const block = (lang, code) => `<pre data-lang="${lang}"><code>${escape(code)}</code></pre>`
const note = line => `<p class="code-variant-note">${line}</p>`

/** The source form of a group that variantsPage wrote: the stock block, and a hand-written one. */
function unwrap(group) {
  const pre = /<pre\s+data-lang="([\w-]+)"\s*><code>([\s\S]*?)<\/code><\/pre>/
  const after = attributes => group.match(new RegExp(`${attributes}[\\s\\S]*?${pre.source}`))
  const [, lang, stock] = after('data-variant="stock"')
  const hand = after('data-variant="veneer"\\s+data-source="hand"')
  const veneer = hand
    ? `\n<pre data-lang="${hand[1]}" data-variant="veneer"><code>${hand[2]}</code></pre>`
    : ''
  return `<pre data-lang="${lang}"><code>${stock}</code></pre>${veneer}`
}

/**
 * The page with each `<pre data-lang>` block in a group of two variants, Veneer first: the
 * Veneer view is the default (decision D12). It runs again on its own output.
 */
export function variantsPage(html, rewriteModule) {
  const groups =
    /<div\s+class="code-variants"\s*>\s*<!-- code-variants -->[\s\S]*?<!-- \/code-variants -->\s*<\/div>/g
  const source = html.replace(groups, unwrap)
  const pairs =
    /<pre\s+data-lang="([\w-]+)"\s*><code>([\s\S]*?)<\/code><\/pre>(?:\s*<pre\s+data-lang="([\w-]+)"\s+data-variant="veneer"\s*><code>([\s\S]*?)<\/code><\/pre>)?/g
  return source.replace(pairs, (_, lang, stockBody, veneerLang, veneerBody) => {
    const hand = veneerBody === undefined ? undefined : text(veneerBody)
    const v = codeVariants(text(stockBody), lang, { rewriteModule, veneer: hand })
    const notes = [
      RELEASED ? '' : note('Veneer is not released yet.'),
      v.same ? note('No change on Veneer.') : '',
    ]
    return [
      '<div class="code-variants">',
      '<!-- code-variants -->',
      '<div class="code-variants-toggle" role="group" aria-label="Code variant">' +
        '<button type="button" data-code-variant="veneer" aria-pressed="true">Veneer</button>' +
        '<button type="button" data-code-variant="stock" aria-pressed="false">Stock Ember</button>' +
        '</div>',
      `<div class="code-variant" data-variant="veneer" data-source="${v.source}">`,
      ...notes.filter(Boolean),
      block(veneerLang ?? lang, v.veneer),
      '</div>',
      '<div class="code-variant" data-variant="stock">',
      block(lang, v.stock),
      '</div>',
      '<!-- /code-variants -->',
      '</div>',
    ].join('\n')
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Build the codemod first (`pnpm build`). It is not on npm yet, so this reads the workspace copy.
  const { rewriteModule } = await import('../packages/codemod/dist/index.js')
  for (const page of pages) {
    const html = variantsPage(readFileSync(page, 'utf8'), rewriteModule)
    writeFileSync(page, await highlightPage(html))
    console.log(page.slice(site.length - 'docs/site'.length))
  }
}

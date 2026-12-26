// Writes SITE/search-index.json, the index of the Scribe palette: one entry for each page and
// one for each h2 and h3. The Pages workflow runs it before the upload.
//
//   node scripts/scribe-palette/index.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildIndex } from './build-index.mjs'

export const SITE = join(dirname(fileURLToPath(import.meta.url)), '../..', 'docs/site')

/**
 * The files and folders that are not guide pages: the vendored bundle, the source of the
 * link-preview image, and the knowledge base that `pnpm site:build` copies into `docs/`.
 */
const SKIP = ['vendor/', 'social-card.html', 'docs/']

/** Each HTML page of the site. The URL is the file path, as the links of the site are. */
export function pagesOf(root = SITE) {
  return readdirSync(root, { recursive: true })
    .map(file => file.split(sep).join('/'))
    .filter(file => file.endsWith('.html') && !SKIP.some(folder => file.startsWith(folder)))
    .sort()
    .map(file => ({
      url: file,
      html: readFileSync(join(root, file), 'utf8'),
    }))
}

/** The "#" link at the end of a section heading (BRAND.md section 10). It is not part of a title. */
const SECTION_LINK = /<a\s+class="section-link"[^>]*>\s*#\s*<\/a\s*>/g

export const indexOf = (root = SITE) =>
  buildIndex(pagesOf(root).map(page => ({ ...page, html: page.html.replace(SECTION_LINK, '') })))

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = indexOf()
  const json = JSON.stringify(index)
  writeFileSync(join(SITE, 'search-index.json'), json)
  console.log(`search-index.json: ${index.length} entries, ${json.length} bytes`)
}

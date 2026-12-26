import type { RenderResult, VeneerState } from './contract.js'
import { stateScript } from './state.js'

/** The script and style tags of the app in the browser. */
export interface PageAssets {
  /** The URLs of the style sheets. Each URL gives `<link rel="stylesheet" href="URL">`. */
  styles?: readonly string[]
  /**
   * The URLs of the module scripts. Each URL gives `<script type="module" src="URL"></script>`.
   * A module script runs after the parser reads the page, so the state script is there.
   */
  scripts?: readonly string[]
  /** More HTML for the end of the `<head>`, as it is. */
  head?: string
  /** More HTML for the end of the `<body>`, after the state script, as it is. */
  body?: string
}

/** The options of the document. Each one is optional. */
export interface PageHtmlOptions {
  /** The tags of the app. The `<head>` gets the style sheets, the scripts and `head`. */
  assets?: PageAssets
  /** The `lang` attribute of `<html>`, for example `en`. Without it, `<html>` has no `lang`. */
  lang?: string
  /**
   * The id of a `<div>` around the body HTML. Without it, the body HTML goes directly in
   * `<body>`, as in the Rails layout: the root element of the app is then `<body>`. The Django
   * template uses `veneer-root`.
   */
  rootId?: string
}

/** The parts of a render result that the document uses. */
export type PageParts = Pick<RenderResult, 'head' | 'body' | 'state'>

const ATTRIBUTE: Record<string, string> = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }

/** A value for a double-quoted attribute: it escapes `&`, `"`, `<` and `>`. */
const attribute = (value: string): string => value.replace(/[&"<>]/g, char => ATTRIBUTE[char]!)

/** The parts of the `<head>` after the two meta lines, with no empty part. */
const headParts = (head: string, assets: PageAssets): string[] =>
  [
    head,
    ...(assets.styles ?? []).map(url => `<link rel="stylesheet" href="${attribute(url)}">`),
    ...(assets.scripts ?? []).map(url => `<script type="module" src="${attribute(url)}"></script>`),
    assets.head ?? '',
  ].filter(part => part !== '')

/**
 * The full HTML document of a rendered page, with the shape of the layout of the Rails gem
 * (`ruby/veneer-rails/app/views/layouts/veneer.html.erb`):
 *
 * ```html
 * <!DOCTYPE html>
 * <html lang="{LANG}">
 *   <head>
 *     <meta charset="utf-8">
 *     <meta name="viewport" content="width=device-width, initial-scale=1">
 *     {HEAD}
 *     <link rel="stylesheet" href="{STYLE}">
 *     <script type="module" src="{SCRIPT}"></script>
 *     {ASSETS.HEAD}
 *   </head>
 *   <body><div id="{ROOT}">{BODY}</div>{STATE}{ASSETS.BODY}</body>
 * </html>
 * ```
 *
 * - `{HEAD}` is `result.head`, `{BODY}` is `result.body` and `{STATE}` is
 *   `stateScript(result.state)`.
 * - Without `rootId`, `{BODY}` goes directly in `<body>`. Without `lang`, `<html>` has no `lang`.
 * - An empty part has no line. The body is on one line, with no space between the parts.
 * - The attributes escape `&`, `"`, `<` and `>`. The HTML of the result and of `assets.head`
 *   and `assets.body` goes into the page as it is: it must come from a source that you trust.
 * - The document ends with a newline. `tests/fixtures/page-html.json` has the shared cases.
 */
export function pageHtml(page: PageParts, options: PageHtmlOptions = {}): string {
  const { assets = {}, lang, rootId } = options
  const head = headParts(page.head, assets)
  const body =
    rootId === undefined ? page.body : `<div id="${attribute(rootId)}">${page.body}</div>`
  return [
    '<!DOCTYPE html>',
    lang === undefined ? '<html>' : `<html lang="${attribute(lang)}">`,
    '  <head>',
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    ...head.map(part => `    ${part}`),
    '  </head>',
    `  <body>${body}${stateScript(page.state)}${assets.body ?? ''}</body>`,
    '</html>',
    '',
  ].join('\n')
}

/**
 * The page for the browser only: the document of `pageHtml()` with no head HTML, an empty
 * body and the state script with the props. A host sends it when the renderer is not
 * available. The app in the browser then renders the page from the props.
 */
export function fallbackPageHtml(state: VeneerState, options: PageHtmlOptions = {}): string {
  return pageHtml({ head: '', body: '', state }, options)
}

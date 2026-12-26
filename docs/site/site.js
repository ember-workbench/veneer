// The search and the guide contents of the site. The look of a page needs no script.

// The search controls of the shared header and footer, and the "/" key, open the Scribe palette of
// this site. On ember-workbench.dev the palette of the Workbench takes its place: it searches this
// site and the other tools. The Scribe palette hears Ctrl+K itself.
const shared = () => document.querySelector('script[src*="command-palette/boot.js"]')

/** Opens the palette of this site. False when its script did not load. */
function openPalette() {
  const button = document
    .querySelector('[data-scribe-palette]')
    ?.shadowRoot?.querySelector('button')
  if (!button) return false
  // The page is dark in each scheme of the system, so the palette is dark too.
  document
    .querySelector('[data-scribe-palette-dialog]')
    ?.shadowRoot?.querySelector('.scribe-standalone')
    ?.classList.add('dark')
  button.click()
  return true
}

document.addEventListener('click', event => {
  // A click with a modifier key stays a link.
  if (event.metaKey || event.ctrlKey || event.shiftKey) return
  if (!event.target.closest?.('[data-workbench-search]') || shared()) return
  if (openPalette()) event.preventDefault()
})

document.addEventListener('keydown', event => {
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || shared()) return
  const target = event.composedPath()[0]
  if (target.matches?.('input, textarea, select, [contenteditable]')) return
  if (openPalette()) event.preventDefault()
})

// The contents of a guide start closed on a phone, so the page starts with its text. On a wide
// screen they are always open.
const contents = document.querySelector('.guide-sidebar')
if (contents) {
  const phone = matchMedia('(max-width: 860px)')
  const fit = () => (contents.open = !phone.matches)
  fit()
  phone.addEventListener('change', fit)
}

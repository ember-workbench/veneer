// The Vercel function of the render sidecar, at /api/render and /api/island. The handler of
// @veneer-ts/ssr serves /render and /island, so the function removes the /api prefix first.
//
// The sidecar is public, so it needs the token (AGENTS.md): VENEER_SIDECAR_TOKEN, a secret of the
// Vercel project that the host function sends as a Bearer token. Without it, the function does
// not render: each request but /health answers 500.
import { createSidecarHandler } from '@veneer-ts/ssr'
import { createIslandRenderer } from '@veneer-ts/ssr/ember'
import { PostLikes } from '../ssr-islands/islands.mjs'
import { render as renderSsr } from '../ssr-islands/render.mjs'
import { render as renderRouting } from '../typed-routing/render.mjs'
import { render as renderFunctions } from '../server-functions/render.mjs'
import { SyntaxDemo } from '../template-syntax/demo.mjs'

// The page renderer of each demo, by the path of the URL, and the islands of each demo.
const render = request =>
  (request.url.startsWith('/routing/')
    ? renderRouting
    : request.url.startsWith('/fn/')
      ? renderFunctions
      : renderSsr)(request)
const renderIsland = createIslandRenderer({ islands: { PostLikes, SyntaxDemo } })

let sidecar
export default function handler(request, response) {
  request.url = (request.url ?? '/').replace(/^\/api(?=\/)/, '')
  const token = process.env['VENEER_SIDECAR_TOKEN']
  if (!token && request.url !== '/health') {
    console.error('veneer-demos: VENEER_SIDECAR_TOKEN is not set')
    response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
    return response.end('{"error":"the sidecar has no token"}')
  }
  // The settings are read on the first request, so `serve.mjs` can set them after the import.
  sidecar ??= createSidecarHandler({ render, renderIsland, maxBodyBytes: 64_000, token })
  return sidecar(request, response)
}

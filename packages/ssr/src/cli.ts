#!/usr/bin/env node
// veneer-sidecar <module> [--port 4300] [--host 127.0.0.1] [--token-file <path>] [--allow-no-token]
//                [--functions <module>] [--function-timeout <ms>] [--max-functions <n>]
//
// Starts the render sidecar for the `render` export of <module>: a Vite SSR bundle of the app,
// or a module that Node runs as it is. The bare Ember names resolve to ember-source, so a module
// with no bundle also runs. An optional `renderIsland` export serves `POST /island`.
// --functions serves `POST /function` for each export of its module that `serverFunction` made:
// the JS functions that a Ruby, Python or PHP host sends to the sidecar. The wire name is the
// export name in kebab case, as `veneer manifest` writes it.
//
// The token comes from the file of --token-file, or else from the env var VENEER_SIDECAR_TOKEN.
// There is no --token option: the process list (`ps`) shows each argument to each user of the
// computer. The CLI removes VENEER_SIDECAR_TOKEN from process.env before it loads the module, so
// the code of the app and its child processes do not get the token from the env.
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { checkToken, isLoopbackHost, TOKEN_ENV } from './auth.js'
import type { HookData } from './hooks.js'
import { createSidecar, functionManifest, type Render, type RenderIsland } from './index.js'

const usage =
  'usage: veneer-sidecar <module> [--port 4300] [--host 127.0.0.1] [--token-file <path>] [--allow-no-token]\n' +
  '                      [--functions <module>] [--function-timeout <ms>] [--max-functions <n>]'

/** Writes the message and the usage to stderr, and stops with the code 2. */
function stop(message: string): never {
  console.error(`veneer-sidecar: ${message}`)
  console.error(usage)
  process.exit(2)
}

const args = process.argv.slice(2)
// Do not show the value of --token in the message: it is a secret.
if (args.some(arg => arg === '--token' || arg.startsWith('--token=')))
  stop(
    `there is no --token option, because the process list shows each argument. ` +
      `For the token, use --token-file <path> or the env var ${TOKEN_ENV}.`,
  )

let parsed
try {
  parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      port: { type: 'string', default: process.env['VENEER_PORT'] || '4300' },
      host: { type: 'string', default: process.env['VENEER_HOST'] ?? '127.0.0.1' },
      'token-file': { type: 'string' },
      'allow-no-token': { type: 'boolean', default: false },
      functions: { type: 'string' },
      'function-timeout': { type: 'string', default: '10000' },
      'max-functions': { type: 'string', default: '8' },
      help: { type: 'boolean', default: false },
    },
  })
} catch (error) {
  stop(error instanceof Error ? error.message : String(error))
}
const { values, positionals } = parsed

if (values.help || positionals.length !== 1) {
  console.log(usage)
  process.exit(values.help ? 0 : 2)
}

/** The number of a port option. Else the CLI stops. 0 gives a free port. */
function portOf(text: string): number {
  const port = text.trim() === '' ? Number.NaN : Number(text)
  if (!Number.isInteger(port) || port < 0 || port > 65_535)
    stop(`the port must be a whole number from 0 to 65535, not ${JSON.stringify(text)}`)
  return port
}
const listenPort = portOf(values.port)

/** The largest delay of `setTimeout`, as in `createSidecar`. */
const MAX_LIMIT = 2_147_483_647

/** The number of a limit option: a whole number from 1 to MAX_LIMIT. Else the CLI stops. */
function limit(name: 'function-timeout' | 'max-functions'): number {
  const value = Number(values[name])
  if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT)
    stop(`--${name} must be a whole number from 1 to ${MAX_LIMIT}, not ${values[name]}`)
  return value
}
const functionTimeoutMs = limit('function-timeout')
const maxRunningFunctions = limit('max-functions')

/** The token, if checkToken() accepts it. Else the CLI stops: the message does not show it. */
function check(token: string, source: string): string {
  try {
    checkToken(token)
  } catch (error) {
    stop(`${source}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return token
}

/** The token of --token-file, or else of the env var. An empty env var gives no token. */
function readToken(file: string | undefined): string | undefined {
  if (file === undefined) {
    const token = process.env[TOKEN_ENV]
    return token ? check(token, TOKEN_ENV) : undefined
  }
  const token = readTokenFile(file)
  if (token === '') stop(`the token file ${file} is empty`)
  return check(token, `the token file ${file}`)
}

/** The text of a token file, with no white space at the ends: a file often ends with a line break. */
function readTokenFile(file: string): string {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : String(error)
    stop(`cannot read the token file ${file}: ${code}`)
  }
  return text.trim()
}

const token = readToken(values['token-file'])
delete process.env[TOKEN_ENV]

// A function trusts the `context` of the body: with no token, each local process could call it
// as any user. --allow-no-token does not change this.
if (token === undefined && values.functions !== undefined)
  stop(
    '--functions needs a token, because a function trusts the context that the host sends. ' +
      `Give a token with --token-file <path> or the env var ${TOKEN_ENV}.`,
  )

if (token === undefined && !isLoopbackHost(values.host)) {
  const risk =
    `the host ${values.host} is not a loopback address, and the sidecar has no token. ` +
    'Each computer that can connect to the sidecar can render with it, and the HTML can show ' +
    'the props and the data that the app reads. Server functions (--functions) always need a token.'
  if (!values['allow-no-token'])
    stop(
      `${risk} Give a token with --token-file <path> or the env var ${TOKEN_ENV}, ` +
        'or start with --allow-no-token (for example on a private network that you trust).',
    )
  console.error(`veneer-sidecar: ${risk}`)
}

const entry = pathToFileURL(resolve(positionals[0]!)).href
// ember-source resolves from the module, when the importer of an Ember name cannot find it.
const data: HookData = { base: entry }
register(new URL('./hooks.js', import.meta.url), { data })
const module = (await import(entry)) as { render?: unknown; renderIsland?: unknown }
if (typeof module.render !== 'function') {
  console.error(`veneer-sidecar: ${positionals[0]} has no "render" export`)
  process.exit(2)
}
if (module.renderIsland !== undefined && typeof module.renderIsland !== 'function') {
  console.error(`veneer-sidecar: the "renderIsland" export of ${positionals[0]} is not a function`)
  process.exit(2)
}

/** The module of --functions. Else the CLI stops when it has no server function. */
async function loadFunctions(path: string): Promise<Record<string, unknown>> {
  const functions = (await import(pathToFileURL(resolve(path)).href)) as Record<string, unknown>
  try {
    if (functionManifest(functions).functions.length === 0)
      stop(`${path} exports no server function (serverFunction of @veneer-ts/ssr)`)
  } catch (error) {
    // A ManifestError names the export or the path of the schema.
    stop(`${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return functions
}
const functions = values.functions === undefined ? undefined : await loadFunctions(values.functions)

const server = createSidecar({
  render: module.render as Render,
  ...(module.renderIsland ? { renderIsland: module.renderIsland as RenderIsland } : {}),
  ...(functions ? { functions, functionTimeoutMs, maxRunningFunctions } : {}),
  ...(token === undefined ? {} : { token }),
})
server.listen(listenPort, values.host, () => {
  // With --port 0 the system gives a free port: log the port that the server got.
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : listenPort
  console.log(`veneer-sidecar: listening on http://${values.host}:${port}`)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => server.close(() => process.exit(0)))

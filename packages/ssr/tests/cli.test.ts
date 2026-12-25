import { afterEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The CLI test runs the build (`pnpm build` runs before the unit tests in `pnpm gate`).
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const app = fileURLToPath(new URL('./fixtures/blog-app.mjs', import.meta.url))

const children: ChildProcess[] = []
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGTERM')
})

/**
 * Starts the CLI with the arguments and more env vars. Gives the URL when it listens, and the
 * output (stdout and stderr) up to now. Rejects with the output when the CLI stops.
 */
function start(
  args: string[],
  env: Record<string, string> = {},
): Promise<{ url: string; output: () => string }> {
  if (!existsSync(cli)) throw new Error(`${cli} is missing: run pnpm build first`)
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  return new Promise((resolve, reject) => {
    let out = ''
    const output = () => out
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString()
      const match = /listening on (http:\/\/\S+)/.exec(out)
      if (match) resolve({ url: match[1]!, output })
    })
    child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()))
    child.on('exit', code => reject(new Error(`exit ${code}: ${out}`)))
  })
}

const startCli = async (args: string[], env: Record<string, string> = {}): Promise<string> =>
  (await start(args, env)).url

/** The error of a CLI that stops before it listens. */
async function stopped(args: string[], env: Record<string, string> = {}): Promise<Error> {
  try {
    await start(args, env)
  } catch (error) {
    if (error instanceof Error) return error
  }
  throw new Error('the CLI did not stop')
}

describe('veneer-sidecar', () => {
  it('serves the render export of a module, with Ember from ember-source', async () => {
    const base = await startCli([app, '--port', '0'])
    const port = Number(new URL(base).port)
    expect(port).toBeGreaterThan(0)
    const response = await fetch(`${base}/render`, {
      method: 'POST',
      body: JSON.stringify({
        url: '/posts/3',
        props: { post: { title: 'From Rails', tags: ['a', 'b'] } },
      }),
    })
    const result = await response.json()
    expect(result.status).toBe(200)
    expect(result.body).toBe(
      '<main><article><h1>From Rails</h1><ul class="tags"><li>a</li><li>b</li></ul></article></main>',
    )
  }, 20_000)

  it('answers 500 when a route template throws, and keeps running', async () => {
    const base = await startCli([app, '--port', '0'])
    const broken = await fetch(`${base}/render`, {
      method: 'POST',
      body: JSON.stringify({ url: '/broken' }),
    })
    expect(broken.status).toBe(500)
    expect(await broken.json()).toEqual({ error: 'the render failed' })
    const next = await fetch(`${base}/render`, {
      method: 'POST',
      body: JSON.stringify({
        url: '/posts/3',
        props: { post: { title: 'Still up', tags: ['a'] } },
      }),
    })
    expect(next.status).toBe(200)
    expect((await next.json()).body).toBe(
      '<main><article><h1>Still up</h1><ul class="tags"><li>a</li></ul></article></main>',
    )
  }, 20_000)

  it('serves the renderIsland export of a module at /island', async () => {
    const base = await startCli([app, '--port', '0'])
    const response = await fetch(`${base}/island`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'PostCard',
        props: { post: { title: 'From <Rails>', tags: ['a', 'b'] } },
      }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 200,
      html:
        '<div data-veneer-island="PostCard">' +
        '<script type="application/json" data-veneer-props>' +
        '{"post":{"title":"From \\u003cRails\\u003e","tags":["a","b"]}}</script>' +
        '<div data-veneer-root><article class="post-card"><h2>From &lt;Rails&gt;</h2>' +
        '<ul class="tags"><li>a</li><li>b</li></ul></article></div></div>',
    })
    const unknown = await fetch(`${base}/island`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Nope', props: {} }),
    })
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toEqual({ error: 'no island Nope' })
  }, 20_000)

  it('answers 404 at /island when the module has no renderIsland export', async () => {
    const base = await startCli([
      fileURLToPath(new URL('./fixtures/render-only.mjs', import.meta.url)),
      '--port',
      '0',
    ])
    const response = await fetch(`${base}/island`, {
      method: 'POST',
      body: JSON.stringify({ name: 'PostCard', props: {} }),
    })
    expect(response.status).toBe(404)
  }, 20_000)

  it('stops with a message for a port that is not a port', async () => {
    for (const port of ['abc', '-1', '65536', '1.5', '']) {
      const error = await stopped([app, `--port=${port}`])
      expect(error.message).toContain(
        `exit 2: veneer-sidecar: the port must be a whole number from 0 to 65535, not "${port}"`,
      )
    }
    // An empty env var is no env var, as for the token.
    expect((await stopped([app, '--port=x'], { VENEER_PORT: '' })).message).toContain('not "x"')
    expect((await stopped([app], { VENEER_PORT: 'x' })).message).toContain('not "x"')
  })

  it('stops with a message when the module has no render export', async () => {
    await expect(
      startCli([fileURLToPath(new URL('./fixtures/no-render.mjs', import.meta.url))]),
    ).rejects.toThrow(/has no "render" export/)
  }, 20_000)
})

const TOKEN = 'cli-test-token-0123456789abcdef0123'
const envApp = fileURLToPath(new URL('./fixtures/env-app.mjs', import.meta.url))
const props = { post: { title: 'T', tags: ['a'] } }
const renderBody = JSON.stringify({ url: '/posts/3', props })

/** Posts a render request, with the token when it is given. */
const render = (base: string, token?: string, path = '/render') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    body: path === '/island' ? JSON.stringify({ name: 'PostCard', props }) : renderBody,
  })

/** A file in a new folder in the temp folder, with the text. */
function tempFile(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'veneer-token-')), 'token')
  writeFileSync(path, text)
  return path
}

describe('veneer-sidecar with a token', () => {
  it('needs the token of VENEER_SIDECAR_TOKEN for /render and /island, and keeps /health open', async () => {
    const base = await startCli([app, '--port', '0'], { VENEER_SIDECAR_TOKEN: TOKEN })
    for (const path of ['/render', '/island']) {
      const refused = await render(base, undefined, path)
      expect(refused.status).toBe(401)
      expect(refused.headers.get('www-authenticate')).toBe('Bearer')
      expect(await refused.json()).toEqual({ error: 'unauthorized' })
      expect((await render(base, `${TOKEN}x`, path)).status).toBe(401)
      expect((await render(base, TOKEN, path)).status).toBe(200)
    }
    expect(await (await fetch(`${base}/health`)).text()).toBe('ok')
  }, 20_000)

  it('reads the token from --token-file with no white space at the ends, before the env var', async () => {
    const file = tempFile(`${TOKEN}\n`)
    const base = await startCli([app, '--port', '0', '--token-file', file], {
      VENEER_SIDECAR_TOKEN: 'a-different-token-0123456789abcdef',
    })
    expect((await render(base)).status).toBe(401)
    expect((await render(base, 'a-different-token-0123456789abcdef')).status).toBe(401)
    expect((await render(base, TOKEN)).status).toBe(200)
  }, 20_000)

  it('removes VENEER_SIDECAR_TOKEN from process.env before it loads the app', async () => {
    const base = await startCli([envApp, '--port', '0'], { VENEER_SIDECAR_TOKEN: TOKEN })
    const response = await render(base, TOKEN)
    expect((await response.json()).body).toBe('undefined')
  }, 20_000)

  it('has no token when VENEER_SIDECAR_TOKEN is empty', async () => {
    const base = await startCli([envApp, '--port', '0'], { VENEER_SIDECAR_TOKEN: '' })
    expect((await render(base)).status).toBe(200)
  }, 20_000)

  it('refuses --token, because the process list shows each argument', async () => {
    for (const args of [['--token', TOKEN], [`--token=${TOKEN}`]]) {
      const error = await stopped([app, '--port', '0', ...args])
      expect(error.message).toMatch(/^exit 2: /)
      expect(error.message).toMatch(/use --token-file <path> or the env var VENEER_SIDECAR_TOKEN/)
      expect(error.message).not.toContain(TOKEN)
    }
  }, 20_000)

  it('stops with the usage for an unknown option', async () => {
    const error = await stopped([app, '--port', '0', '--bogus'])
    expect(error.message).toMatch(/^exit 2: veneer-sidecar: Unknown option '--bogus'/)
    expect(error.message).toContain('usage: veneer-sidecar <module>')
  }, 20_000)

  it('stops with a message for a token file that it cannot read, or that is empty', async () => {
    const missing = join(tmpdir(), 'veneer-no-such-token-file')
    const error = await stopped([app, '--port', '0', '--token-file', missing])
    expect(error.message).toMatch(/^exit 2: veneer-sidecar: cannot read the token file .*ENOENT/)
    const empty = await stopped([app, '--port', '0', '--token-file', tempFile('\n')])
    expect(empty.message).toMatch(/^exit 2: veneer-sidecar: the token file .* is empty/)
  }, 20_000)

  it('stops with a message for a bad token, and does not show the token', async () => {
    const short = await stopped([app, '--port', '0'], { VENEER_SIDECAR_TOKEN: 'secret-token' })
    expect(short.message).toMatch(
      /^exit 2: veneer-sidecar: VENEER_SIDECAR_TOKEN: the token must have 32 or more characters/,
    )
    expect(short.message).not.toContain('secret-token')
    const spaced = await stopped([app, '--port', '0', '--token-file', tempFile(`${TOKEN} x`)])
    expect(spaced.message).toMatch(
      /^exit 2: veneer-sidecar: the token file .*: the token must have visible ASCII characters only/,
    )
    expect(spaced.message).not.toContain(TOKEN)
  }, 20_000)
})

const jsFunctions = fileURLToPath(new URL('./functions/js-functions.ts', import.meta.url))
const callFunction = (base: string, name: string, args: object = {}) =>
  fetch(`${base}/function`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name, args, context: { user: 'ann' } }),
  })

describe('veneer-sidecar --functions', () => {
  it('serves the server functions of a module at /function, with the time limit and the limit of running calls', async () => {
    const base = await startCli(
      [
        app,
        '--port',
        '0',
        '--functions',
        jsFunctions,
        '--function-timeout',
        '100',
        '--max-functions',
        '1',
      ],
      { VENEER_SIDECAR_TOKEN: TOKEN },
    )
    const echo = await callFunction(base, 'echo-js', { text: 'Hi', 'post-id': 3 })
    expect([echo.status, await echo.text()]).toEqual([
      200,
      '{"ok":true,"value":{"post-id":3,"text":"Hi","user":"ann"},"refresh":false}',
    ])
    expect((await callFunction(base, 'slow-js')).status).toBe(500)
    // slow-js runs on for 1 second, so the one place is not free.
    expect((await callFunction(base, 'refresh-js')).status).toBe(503)
  }, 20_000)

  it('answers 404 at /function with no --functions', async () => {
    const base = await startCli([app, '--port', '0'], { VENEER_SIDECAR_TOKEN: TOKEN })
    expect((await callFunction(base, 'echo-js', { text: 'Hi' })).status).toBe(404)
  }, 20_000)

  it('stops with --functions and no token, also with --allow-no-token', async () => {
    for (const extra of [[], ['--allow-no-token']]) {
      const error = await stopped([app, '--port', '0', '--functions', jsFunctions, ...extra])
      expect(error.message).toMatch(
        /^exit 2: veneer-sidecar: --functions needs a token, because a function trusts the context that the host sends\./,
      )
      expect(error.message).toContain(`--token-file <path> or the env var VENEER_SIDECAR_TOKEN`)
    }
  }, 20_000)

  it('stops with a message for a functions module with no server function', async () => {
    const error = await stopped([app, '--port', '0', '--functions', app], {
      VENEER_SIDECAR_TOKEN: TOKEN,
    })
    expect(error.message).toMatch(
      /^exit 2: veneer-sidecar: .*blog-app\.mjs exports no server function \(serverFunction of @veneer-ts\/ssr\)/,
    )
  }, 20_000)

  it('stops with the usage for a limit that is not a whole number from 1 to 2147483647', async () => {
    for (const [flag, value] of [
      ['--function-timeout', '0'],
      ['--function-timeout', 'soon'],
      ['--function-timeout', '2147483648'],
      ['--max-functions', '1.5'],
    ] as const) {
      const error = await stopped([app, '--port', '0', '--functions', jsFunctions, flag, value])
      expect(error.message).toMatch(
        new RegExp(`^exit 2: veneer-sidecar: ${flag} must be a whole number from 1 to 2147483647`),
      )
      expect(error.message).toContain('usage: veneer-sidecar <module>')
    }
  }, 20_000)
})

describe('veneer-sidecar: the loopback rule', () => {
  it('refuses to listen on a host that is not a loopback address with no token', async () => {
    for (const host of ['0.0.0.0', '::', '10.1.2.3', 'sidecar.internal']) {
      const error = await stopped([app, '--port', '0', '--host', host])
      expect(error.message).toMatch(/^exit 2: /)
      expect(error.message).toContain(
        `veneer-sidecar: the host ${host} is not a loopback address, and the sidecar has no token.`,
      )
      expect(error.message).toContain('--token-file <path>')
      expect(error.message).toContain('--allow-no-token')
    }
  }, 20_000)

  it('listens on 0.0.0.0 with a token', async () => {
    const { url, output } = await start([app, '--port', '0', '--host', '0.0.0.0'], {
      VENEER_SIDECAR_TOKEN: TOKEN,
    })
    const base = url.replace('0.0.0.0', '127.0.0.1')
    expect((await render(base)).status).toBe(401)
    expect((await render(base, TOKEN)).status).toBe(200)
    expect(output()).not.toContain('no token')
  }, 20_000)

  it('listens on 0.0.0.0 with no token and --allow-no-token, and writes a warning', async () => {
    const { url, output } = await start([
      app,
      '--port',
      '0',
      '--host',
      '0.0.0.0',
      '--allow-no-token',
    ])
    expect((await render(url.replace('0.0.0.0', '127.0.0.1'))).status).toBe(200)
    expect(output()).toContain(
      'veneer-sidecar: the host 0.0.0.0 is not a loopback address, and the sidecar has no token. ' +
        'Each computer that can connect to the sidecar can render with it, and the HTML can show ' +
        'the props and the data that the app reads. Server functions (--functions) always need a token.',
    )
  }, 20_000)

  it('listens on localhost with no token, and writes no warning', async () => {
    const { url, output } = await start([app, '--port', '0', '--host', 'localhost'])
    expect(await (await fetch(`${url}/health`)).text()).toBe('ok')
    expect((await render(url)).status).toBe(200)
    expect(output()).not.toContain('no token')
  }, 20_000)
})

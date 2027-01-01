// The cases of fixtures/function-forward.json. The sidecar cases test `POST /function` of the
// product. The host cases have no product code in TypeScript, because a Node host runs its
// functions itself: here they check only the fixture, with the reference forwarder of
// functions/forward-host.ts. The tests of the Ruby, Python, PHP and Go hosts run the same cases
// on their product code.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { z } from 'zod'
import {
  createSidecar,
  createSidecarHandler,
  serverFunction,
  type Render,
  type SidecarOptions,
} from '@veneer-ts/ssr'
import * as jsFunctions from './functions/js-functions'
import { forward, forwardFixture, type ForwardCase } from './functions/forward-host'

const servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
})

async function listen(server: Server): Promise<string> {
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const render: Render = async () => ({
  status: 200,
  head: '',
  body: '',
  headers: {},
  state: { url: '/', props: {} },
})
const { sidecar, host } = forwardFixture

const sidecarWith = (options: Partial<SidecarOptions> = {}) =>
  listen(
    createSidecar({
      render,
      functions: jsFunctions,
      functionTimeoutMs: sidecar.functionTimeoutMs,
      token: sidecar.token,
      onError: () => {},
      ...options,
    }),
  )

const call = (base: string, body: string, token = sidecar.token) =>
  fetch(`${base}/function`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body,
  })

const callOf = (name: string) => JSON.stringify({ name, args: {}, context: {} })

describe('POST /function of the sidecar', () => {
  it.each(sidecar.cases.map(c => [c.name, c] as const))('%s', async (_name, fixtureCase) => {
    const onError = vi.fn()
    const base = await sidecarWith({ onError })
    const response = await call(base, fixtureCase.body)
    expect({ status: response.status, body: await response.text() }).toEqual(fixtureCase.response)
    expect(response.headers.get('content-type')).toMatch(/^application\/json(;|$)/)
    if (response.status === 500) expect(onError).toHaveBeenCalledOnce()
    else expect(onError).not.toHaveBeenCalled()
  })

  it('logs the error of a function, and the time limit, with onError', async () => {
    const onError = vi.fn()
    const base = await sidecarWith({ onError })
    await call(base, callOf('fail-js'))
    await call(base, callOf('slow-js'))
    expect(onError.mock.calls).toEqual([
      [expect.objectContaining({ message: 'secret: the sidecar password is hunter2' })],
      [
        expect.objectContaining({
          message: `the server function slow-js did not end in ${sidecar.functionTimeoutMs} ms`,
        }),
      ],
    ])
  })

  it('checks the token before the body', async () => {
    const base = await sidecarWith()
    const response = await call(base, 'not json', 'a-different-token-of-32-characters-or-more')
    expect(response.status).toBe(401)
  })

  it('answers 404 with no functions, as /island with no island renderer', async () => {
    const base = await listen(createSidecar({ render }))
    const response = await call(base, callOf('echo-js'))
    expect([response.status, await response.text()]).toEqual([404, '{"error":"not found"}'])
  })

  it('answers 503 while maxRunningFunctions calls run, also after their time limit', async () => {
    const onError = vi.fn()
    const base = await sidecarWith({ maxRunningFunctions: 1, functionTimeoutMs: 20, onError })
    // slow-js answers 500 after 20 ms, and runs on for 1 second.
    expect((await call(base, callOf('slow-js'))).status).toBe(500)
    onError.mockClear()
    const busy = await call(base, callOf('refresh-js'))
    expect([busy.status, await busy.text()]).toEqual([503, '{"error":"busy"}'])
    expect(onError.mock.calls).toEqual([
      [
        expect.objectContaining({
          message:
            'busy: maxRunningFunctions (1) calls run, so the server function refresh-js did not run',
        }),
      ],
    ])
  })

  it('aborts the signal of the run at the time limit, so a function that obeys it frees its place', async () => {
    const seen: { aborted: boolean; reason: unknown }[] = []
    const obey = serverFunction({
      args: z.object({}),
      result: z.null(),
      run: (_args, { signal }) =>
        new Promise<null>((_done, fail) => {
          seen.push({ aborted: signal.aborted, reason: undefined })
          signal.addEventListener('abort', () => {
            seen.push({ aborted: signal.aborted, reason: signal.reason })
            fail(signal.reason)
          })
        }),
    })
    const base = await sidecarWith({
      functions: { obey, refreshJs: jsFunctions.refreshJs },
      functionTimeoutMs: 20,
      maxRunningFunctions: 1,
    })
    expect((await call(base, callOf('obey'))).status).toBe(500)
    await new Promise(done => setTimeout(done, 10))
    expect(seen).toEqual([
      { aborted: false, reason: undefined },
      {
        aborted: true,
        reason: expect.objectContaining({
          message: 'the server function obey did not end in 20 ms',
        }),
      },
    ])
    expect((await call(base, callOf('refresh-js'))).status).toBe(200)
  })

  it('refuses functions with no token: the context of the body is the identity that the function trusts', () => {
    expect(() => createSidecarHandler({ render, functions: jsFunctions })).toThrow(
      new TypeError(
        'veneer-sidecar: functions need a token: without it, each host that can connect can call a function with any context',
      ),
    )
    expect(() => createSidecarHandler({ render })).not.toThrow()
  })

  it.each([
    ['functionTimeoutMs', 0],
    ['functionTimeoutMs', 1.5],
    ['functionTimeoutMs', 2_147_483_648],
    ['functionTimeoutMs', Number.NaN],
    ['maxRunningFunctions', -1],
    ['maxRunningFunctions', Infinity],
  ] as const)('refuses %s %s', (option, value) => {
    expect(() =>
      createSidecarHandler({
        render,
        functions: jsFunctions,
        token: sidecar.token,
        [option]: value,
      }),
    ).toThrow(new TypeError(`${option} must be a whole number from 1 to 2147483647, not ${value}`))
  })

  it('keeps no unhandled rejection of a function that fails after its time limit', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const late = serverFunction({
        args: z.object({}),
        result: z.null(),
        run: () =>
          new Promise<null>((_done, fail) => setTimeout(() => fail(new Error('late')), 40)),
      })
      const base = await sidecarWith({ functions: { late }, functionTimeoutMs: 10 })
      expect((await call(base, callOf('late'))).status).toBe(500)
      await new Promise(done => setTimeout(done, 80))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('refuses a functions module with a schema that the manifest cannot have', () => {
    const bad = serverFunction({
      args: z.object({ at: z.iso.datetime() }),
      result: z.null(),
      run: () => null,
    })
    expect(() =>
      createSidecarHandler({ render, functions: { bad }, token: sidecar.token }),
    ).toThrow(/bad\.args/)
  })
})

/** A fake sidecar that keeps each request and gives the answer of the case. */
async function fakeSidecar(answer: ForwardCase['sidecarAnswer']) {
  const requests: { headers: IncomingMessage['headers']; body: unknown }[] = []
  const server = createServer((request, response) => {
    let text = ''
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')))
    request.on('end', () => {
      requests.push({ headers: request.headers, body: JSON.parse(text) })
      if (typeof answer === 'object') response.writeHead(answer.status).end(answer.body)
      // "timeout": no answer.
    })
  })
  const url = await listen(server)
  if (answer === 'refused') {
    servers.pop()
    await new Promise<void>(done => server.close(() => done()))
  }
  return { url, requests }
}

describe('the fixture: each host case agrees with the reference forwarder', () => {
  const cases = host.cases.flatMap(c => [
    [`${c.name} (csrf)`, c, 'csrf'] as const,
    [`${c.name} (origin)`, c, 'origin'] as const,
  ])

  it.each(cases)('%s', async (_name, fixtureCase, kind) => {
    const fake = await fakeSidecar(fixtureCase.sidecarAnswer)
    const log = vi.fn()
    const context = vi.fn(() => fixtureCase.context)
    const answer = await forward(fixtureCase.request, kind, context, {
      sidecarUrl: fake.url,
      token: host.token,
      timeoutMs: host.hostTimeoutMs,
      log,
    })
    expect(answer).toEqual(fixtureCase.response)
    if (fixtureCase.sidecarRequest === null) {
      expect(fixtureCase.sidecarAnswer).toBeUndefined()
      expect(fake.requests).toEqual([])
      return
    }
    // A refused connection keeps no request.
    if (fixtureCase.sidecarAnswer !== 'refused') {
      expect(fake.requests).toHaveLength(1)
      const [sent] = fake.requests
      expect(sent!.body).toEqual(fixtureCase.sidecarRequest)
      expect(sent!.headers['authorization']).toBe(`Bearer ${host.token}`)
      expect(sent!.headers['content-type']).toBe('application/json')
    }
    // Each 500 that the sidecar did not give has a log line, with no token.
    const passed =
      typeof fixtureCase.sidecarAnswer === 'object' &&
      fixtureCase.sidecarAnswer.status === answer.status &&
      fixtureCase.sidecarAnswer.body === answer.body
    expect(log).toHaveBeenCalledTimes(passed ? 0 : 1)
    for (const [line] of log.mock.calls) expect(line).not.toContain(host.token)
  })
})

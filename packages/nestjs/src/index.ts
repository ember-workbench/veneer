// The NestJS adapter of Veneer, for the Express platform (@nestjs/platform-express).
//
// - Dynamic modules (`forRoot`, `forRootAsync`, `global`):
//   https://docs.nestjs.com/fundamentals/dynamic-modules
// - Factory providers (`useFactory`, `inject`): https://docs.nestjs.com/fundamentals/custom-providers
// - The library-specific response (`@Res()`): https://docs.nestjs.com/controllers#library-specific-approach
//
// - The HTTP adapter (`HttpAdapterHost`, `httpAdapter.use`): https://docs.nestjs.com/faq/http-adapter
//
// The module uses no decorator: a factory provider makes the service. So the package needs no
// decorator config, and an app injects `VeneerService` by its class.
//
// The server functions are not a controller: `app.init()` adds the body parser of Nest before
// the routes, so a controller gets a body that the parser read, with its own size limit and
// errors. A factory provider adds the middleware to the Express app when `HttpAdapterHost` gets
// the adapter (`init$`). That is before `app.init()`, so the middleware is before the body parser
// (`init()` in @nestjs/core/nest-application.js).
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  Logger,
  type DynamicModule,
  type InjectionToken,
  type ModuleMetadata,
} from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'
import {
  createFunctionHandler,
  createVeneerHost,
  functionsMiddleware,
  type VeneerFunctionOptions,
  type PageAnswer,
  type VeneerHost,
  type VeneerHostOptions,
} from '@veneer-ts/ssr'

/** The injection token of the options of `VeneerModule`. */
export const VENEER_OPTIONS: InjectionToken = Symbol('VENEER_OPTIONS')

/**
 * The request of the Express platform (`@Req()`): Nest gives an Express request, and Express adds
 * `originalUrl` and `protocol`.
 */
export type NestRequest = IncomingMessage & { originalUrl?: string; protocol?: string }

/**
 * The options of `VeneerModule`: the pages, and the server functions. With `functions`, the
 * module adds `POST /_veneer/fn/<name>` to the Express app, before the body parser of Nest. The
 * middleware runs before the middleware of `main.ts` and outside the pipeline of Nest, so no
 * guard, interceptor or filter applies to a call: do the authorization in `context` or in the
 * function.
 */
export interface VeneerOptions extends VeneerHostOptions, VeneerFunctionOptions<NestRequest> {}

/** The options of one page. */
export interface RenderOptions {
  /** The status of the page. It replaces the status of the app, but not of a redirect. */
  status?: number
}

/** Adds the headers of the answer. `setHeader` replaces: keep each cookie set before the render. */
function setAnswerHeaders(res: ServerResponse, headers: Record<string, string>): void {
  for (const [name, value] of Object.entries(headers)) {
    const before = name === 'set-cookie' ? res.getHeader(name) : undefined
    res.setHeader(name, before === undefined ? value : [before].flat().map(String).concat(value))
  }
}

/** Writes the status, the headers and the body (or the redirect) of the answer to the response. */
function sendAnswer(res: ServerResponse, answer: PageAnswer): void {
  res.statusCode = answer.status
  setAnswerHeaders(res, answer.headers)
  if (answer.redirect) {
    res.setHeader('location', answer.location)
    res.end()
  } else {
    res.end(answer.html)
  }
}

/**
 * Renders the pages and the islands of the Ember app. `VeneerModule` provides it. The warning
 * of a fallback goes to the Nest `Logger` with the context `Veneer`, or to `logger`.
 */
export class VeneerService {
  readonly #host: VeneerHost

  constructor(options: VeneerHostOptions) {
    this.#host = createVeneerHost({ ...options, logger: options.logger ?? new Logger('Veneer') })
  }

  /**
   * Renders the page of the request with the Ember app, and sends it: the HTML document with the
   * status and the headers of the result, or a redirect. The handler gets the response with
   * `@Res()`, so Nest does not send a response of its own. When the renderer is not available,
   * it sends the page for the browser only. Each other error rejects the promise: the
   * exception filters of Nest then get it.
   */
  async render(
    req: NestRequest,
    res: ServerResponse,
    props?: Record<string, unknown>,
    options: RenderOptions = {},
  ): Promise<void> {
    const answer = await this.#host.page({
      url: req.originalUrl ?? req.url ?? '/',
      headers: req.headers,
      // The scheme picks the name of the form cookie. Behind a TLS proxy, set `trust proxy`.
      secure: req.protocol === 'https',
      props,
      status: options.status,
    })
    sendAnswer(res, answer)
  }

  /** The markup of one island, for a view of the host (`@Render()`) or a handler. */
  island(req: NestRequest, name: string, props?: Record<string, unknown>): Promise<string> {
    return this.#host.island({ name, props, headers: req.headers })
  }
}

/** The options of `VeneerModule.forRoot()`. */
export interface VeneerModuleOptions extends VeneerOptions {
  /** Provide `VeneerService` to each module of the app. The default is `false`. */
  isGlobal?: boolean
}

/** The options of `VeneerModule.forRootAsync()`. */
export interface VeneerModuleAsyncOptions {
  /** The modules that export the providers of `inject`. */
  imports?: ModuleMetadata['imports']
  /** The providers that `useFactory` gets, in the same order. */
  inject?: InjectionToken[]
  /** Makes the options, for example from a config service. */
  useFactory: (...args: never[]) => VeneerOptions | Promise<VeneerOptions>
  /** Provide `VeneerService` to each module of the app. The default is `false`. */
  isGlobal?: boolean
}

const service = {
  provide: VeneerService,
  useFactory: (options: VeneerOptions) => new VeneerService(options),
  inject: [VENEER_OPTIONS],
}

/** Adds the middleware of the server functions to the Express app, when there are functions. */
const functionRoute = {
  provide: Symbol('VENEER_FUNCTIONS'),
  useFactory: (options: VeneerOptions, adapterHost: HttpAdapterHost) => {
    const { functions, allowedOrigins, logger = new Logger('Veneer'), context } = options
    if (!functions) return
    const handler = createFunctionHandler({ functions, allowedOrigins, logger })
    adapterHost.init$.subscribe(() =>
      adapterHost.httpAdapter.use(functionsMiddleware<NestRequest>(handler, context)),
    )
  },
  inject: [VENEER_OPTIONS, HttpAdapterHost],
}

/**
 * The Veneer module:
 *
 * ```ts
 * @Module({ imports: [VeneerModule.forRoot({ render, renderIsland, assets })] })
 * export class AppModule {}
 * ```
 */
export class VeneerModule {
  static forRoot(options: VeneerModuleOptions): DynamicModule {
    const { isGlobal = false, ...veneer } = options
    return {
      module: VeneerModule,
      global: isGlobal,
      providers: [{ provide: VENEER_OPTIONS, useValue: veneer }, service, functionRoute],
      exports: [VeneerService],
    }
  }

  static forRootAsync(options: VeneerModuleAsyncOptions): DynamicModule {
    return {
      module: VeneerModule,
      global: options.isGlobal ?? false,
      imports: options.imports ?? [],
      providers: [
        { provide: VENEER_OPTIONS, useFactory: options.useFactory, inject: options.inject ?? [] },
        service,
        functionRoute,
      ],
      exports: [VeneerService],
    }
  }
}

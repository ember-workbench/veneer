# veneer-core

The Ruby core of [Veneer](https://ember-workbench.dev/veneer/), and the adapter for each Rack
framework. A Ruby host loads the data for a page and sends it to the Veneer render sidecar as
props. The sidecar renders the Ember app in Node. The gem writes the HTML and the state of the
page into the response. The Ember app in the browser reads the props from the page, so it does
not fetch the data again.

> Veneer is not released. Do not use this gem in production yet.

The gem is `veneer-core`. Load it with `require "veneer"`. All its code is in the module `Veneer`.
The gem has no framework dependency. It uses the Ruby standard library only:

- `Veneer::Client`: the client of the render sidecar.
- `Veneer.state_tag` and `Veneer.island_markup`: the state tag and the markup of an island. They
  have the same bytes as `stateScript()` and `islandMarkup()` of `@veneer-ts/ssr`.
- `Veneer.forwarded_headers`: the request headers that go to the sidecar.
- `Veneer.page_html` and `Veneer.fallback_page_html`: the HTML document of a page, and the page
  for the browser when the sidecar is not available. They have the same bytes as `pageHtml()`
  and `fallbackPageHtml()` of `@veneer-ts/ssr`.
- `Veneer::Rack`: the page and the islands for each Rack framework: a plain Rack app, Sinatra,
  Roda or Hanami.

For Rails, use the gem `veneer-rails` (`ruby/veneer-rails`). It adds a controller concern, a
layout and a view helper to this gem.

## How it works

1. A browser requests a page, for example `/posts/1`.
2. The app loads the data and calls `Veneer::Rack.page(env, props: { ... })`.
3. The gem sends a render request to the sidecar: `POST /render` with
   `{ "url": "/posts/1", "headers": { ... }, "props": { ... } }`.
4. The sidecar renders the Ember app for the URL and sends the result: the status, the HTML for
   the `<head>` and the `<body>`, the headers and the state.
5. The gem returns a Rack response with the HTML document of the page. The document has a state
   tag, `<script type="application/json" id="veneer-state">`, with the props.

The render contract is in `packages/ssr/src/contract.ts` of the monorepo.

## Install

The gem is not on RubyGems.org yet. Add it from the monorepo to the `Gemfile` of your app:

```ruby
gem "veneer-core", git: "https://github.com/ember-workbench/veneer.git", glob: "ruby/*/*.gemspec"
```

Then run `bundle install`. `Bundler.require` loads the gem (`lib/veneer-core.rb` requires
`veneer`). In a file that Bundler does not load, write `require "veneer"`.

The gem needs Ruby 3.2 or later. `Veneer::Rack` works with Rack 2.2 and Rack 3.

Start the render sidecar next to the Ruby server. It is the `veneer-sidecar` command of
`@veneer-ts/ssr`:

```bash
npx veneer-sidecar dist/ssr/ssr.js --port 4300 --host 127.0.0.1
```

To give the sidecar a token, see [The token](#the-token).

## Configure

Configure the gem one time, before the app starts, for example in `config.ru`:

```ruby
Veneer.configure do |config|
  config.sidecar_url = ENV.fetch("VENEER_URL", "http://127.0.0.1:4300")
  config.token = ENV["VENEER_TOKEN"]
  config.timeout = 2
  config.forward_headers = ["accept-language"]
  config.fallback = true
  config.assets = { styles: ["/assets/app.css"], scripts: ["/assets/app.js"] }
  config.lang = "en"
  config.root_id = nil
end
```

| Setting                 | Default                                        | Description                                                                                                       |
| ----------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `sidecar_url`           | `ENV["VENEER_URL"]` or `http://127.0.0.1:4300` | The URL of the render sidecar.                                                                                    |
| `token`                 | `ENV["VENEER_TOKEN"]` or `nil`                 | The token of the sidecar. See [The token](#the-token). `nil` or `""` gives no token.                              |
| `timeout`               | `2`                                            | The time limit in seconds for each step of a request to the sidecar: to connect, to send and to read.             |
| `forward_headers`       | `["accept-language"]`                          | The request headers that go to the sidecar. The gem writes each name in lower case. No other header goes.         |
| `fallback`              | `true`                                         | When the sidecar is not available, send the page for the browser only. When `false`, raise `Veneer::Unavailable`. |
| `assets`                | `{}`                                           | The tags of the Ember app in the document. See [The document](#the-document).                                     |
| `lang`                  | `nil`                                          | The `lang` attribute of `<html>` in the document. With `nil`, `<html>` has no `lang`.                             |
| `root_id`               | `nil`                                          | The id of a `<div>` around the body HTML in the document. With `nil`, the body HTML goes directly in `<body>`.    |
| `js_functions_manifest` | `nil`                                          | The path of the JS manifest. See [JS functions in the sidecar](#js-functions-in-the-sidecar).                     |
| `function_timeout`      | `12`                                           | The time limit in seconds for each step of the request of a JS function to the sidecar. It is not `timeout`.      |

`veneer-rails` adds the setting `layout`. Rails does not use `assets`, `lang` and `root_id`: the
layout of `veneer-rails` writes the partial `veneer/_assets`.

## A Rack app

Without Veneer, a Rack app sends the page of a client-only Ember app. The browser loads the app,
and the app fetches the data:

```ruby
# config.ru
run ->(env) { [200, { "content-type" => "text/html" }, [File.read("public/index.html")]] }
```

With Veneer, the app loads the data and sends it to the Ember app as props:

```ruby
# config.ru
require "veneer"

Veneer.configure { |config| config.assets = { scripts: ["/assets/app.js"] } }

run lambda { |env|
  post = Post.find(env["PATH_INFO"][%r{\A/posts/(\d+)\z}, 1])
  Veneer::Rack.page(env, props: { post: post.to_h })
}
```

`Veneer::Rack.page(env, props: {}, status: nil, assets:, lang:, root_id:)` returns a Rack
response, `[status, headers, body]`:

- `env`: the Rack env of the request.
- `props`: the data of the page: a Hash of JSON values (strings, numbers, `true`, `false`, `nil`,
  arrays and hashes). For a different value, the method raises `ArgumentError` and sends no
  request.
- `status`: the HTTP status of the response. Without it, the status of the sidecar applies. For
  example, the sidecar sends 404 when no route of the Ember app matches the URL.
- `assets`, `lang`, `root_id`: the options of the document (see [The document](#the-document)).
  The defaults come from the configuration.

The sidecar gets the path and the query of the request as the URL (`SCRIPT_NAME`, `PATH_INFO`
and `QUERY_STRING`, as `Rack::Request#fullpath` gives them), the request headers of
`forward_headers`, and the props. The response has the headers of the result, the content type
`text/html; charset=utf-8`, and the document of the page.

When the Ember app redirects, the sidecar sends status 302 and a `location` header. The response
is then the redirect, with no body. The location must be a path on this site (see
`Veneer.site_path?`). For a different location, for example `https://evil.example/` or
`//evil.example/`, the method raises `Veneer::UnsafeRedirectError`.

When the URL of the request is not a path on this site, for example `//evil.example/x`, the
response is `404 Not Found`, and no request goes to the sidecar.

The response to a `HEAD` request has the status and the headers, and no body, as the Rack SPEC
tells.

### Sinatra, Roda and Hanami

`Veneer::Rack::Helpers` gives `render_veneer` (the response of `Veneer::Rack.page`) and
`veneer_island` (see [Islands](#islands)) to a class that has the Rack env as `#env`, or the
request as `#request`.

Sinatra. A route can return a Rack response:

```ruby
class Blog < Sinatra::Base
  helpers Veneer::Rack::Helpers

  get "/posts/:id" do
    render_veneer(props: { post: Post.find(params[:id]).to_h })
  end
end
```

Roda. `r.halt` sends a Rack response:

```ruby
class Blog < Roda
  include Veneer::Rack::Helpers

  route do |r|
    r.get "posts", Integer do |id|
      r.halt render_veneer(props: { post: Post.find(id).to_h })
    end
  end
end
```

Hanami. Copy the Rack response into the response of the action:

```ruby
class Show < Hanami::Action
  def handle(request, response)
    status, headers, body = Veneer::Rack.page(request.env, props: { post: Post.find(request.params[:id]).to_h })
    response.status = status
    response.headers.merge!(headers)
    response.body = body.join
  end
end
```

The tests of the gem use a plain Rack app. They do not use Sinatra, Roda or Hanami.

## The document

`Veneer.page_html(page, assets:, lang:, root_id:)` gives the HTML document of a page. `page` is
an object with `head`, `body` and `state`, for example a `Veneer::Result`. The defaults of the
options come from the configuration. The document has the same bytes as `pageHtml()` of
`@veneer-ts/ssr`, and the shape of the layout `veneer` of `veneer-rails`:

```text
<!DOCTYPE html>
<html lang="LANG">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    HEAD HTML OF THE SIDECAR
    <link rel="stylesheet" href="STYLE">
    <script type="module" src="SCRIPT"></script>
    ASSETS HEAD
  </head>
  <body><div id="ROOT_ID">BODY HTML OF THE SIDECAR</div><script type="application/json" id="veneer-state">...</script>ASSETS BODY</body>
</html>
```

- `assets`: a Hash with the keys `styles` (the URLs of the style sheets), `scripts` (the URLs of
  the module scripts), `head` (more HTML for the end of the `<head>`) and `body` (more HTML for
  the end of the `<body>`, after the state tag). Each key is optional. For a different key or
  value, the method raises `ArgumentError`.
- `lang`: the `lang` attribute of `<html>`. With `nil`, `<html>` has no `lang`.
- `root_id`: the id of a `<div>` around the body HTML. With `nil`, the body HTML goes directly in
  `<body>`: the root element of the app is then `<body>`, as in the layout of `veneer-rails`.

An empty part has no line. The attributes escape `&`, `"`, `<` and `>`. The HTML of the sidecar
and of `assets[:head]` and `assets[:body]` goes into the page as it is. The state tag has the
same bytes as `stateScript()` of `@veneer-ts/ssr`.

`Veneer.fallback_page_html(state, **options)` gives the page for the browser: no head HTML, an
empty body, and the state tag. To use a template of your app, write the page with
`result.head`, `result.body` and `Veneer.state_tag(result.state)`.

## The fallback

When the sidecar is not available, `Veneer::Rack.page` sends the page for the browser: the
document of `Veneer::Result.fallback(url:, props:)`, with no head HTML, an empty body and the
state tag with the props. The Ember app then renders the page in the browser from the props.
The status is 200, or the `status:` of `Veneer::Rack.page`. The gem writes a warning to
`env["rack.logger"]`, or to `env["rack.errors"]` when the env has no logger.

The sidecar is not available when:

- the connection fails, for example because the sidecar does not run,
- the time limit (`timeout`) goes by,
- the sidecar sends a 5xx status,
- the answer does not keep the render contract.

When the sidecar refuses the request (a 4xx status), `Veneer::Rack.page` raises
`Veneer::RenderError` with the message of the sidecar. A fallback does not help in this case: the
request does not keep the contract. Fix the code of the host. A 401 also raises
`Veneer::RenderError`: the message tells that the client has no token, or that its token is
incorrect. Fix the `token` setting.

To turn off the fallback, set `config.fallback = false`. `Veneer::Rack.page` then raises
`Veneer::Unavailable`.

## Islands

An island is one Ember component in a page that the host renders. The sidecar renders the
component on the server, and the Ember app boots the component in the browser. An island does
not use the Ember router. Thus a page can have host templates and one or more islands.

The module of the sidecar must export `renderIsland` next to `render`.
`createIslandRenderer({ islands: { PostCard } })` of `@veneer-ts/ssr/ember` makes it.

`Veneer::Rack.island(env, name, props = {})` gives the markup of one island as a String. Use it
in each template engine. With `Veneer::Rack::Helpers`, write `veneer_island` in a template, for
example in ERB:

```erb
<h1><%= @post[:title] %></h1>
<%= veneer_island "PostCard", post: @post %>
```

- `name`: the name of the island in `renderIsland`, for example `"PostCard"`. The name must match
  `/^[A-Za-z][A-Za-z0-9_.-]*$/`. For a different name, the method raises `ArgumentError` and
  sends no request.
- `props`: the args of the component: a Hash of JSON values.

The sidecar gets the request headers of `forward_headers`, the name and the props:
`POST /island` with `{ "name": "PostCard", "props": { ... }, "headers": { ... } }`. The markup
is on one line. It has the props and the server HTML of the component:

```text
<div data-veneer-island="PostCard"><script type="application/json" data-veneer-props>{"post":{"title":"Hello"}}</script><div data-veneer-root><article>...</article></div></div>
```

The props script has the same escapes as the state tag. In the browser,
`bootIslands({ islands: { PostCard }, owner })` of `@veneer-ts/ember` finds each island, reads its
props and renders the component into the `data-veneer-root` element.

`Veneer.island_markup(name, props, body)` gives the markup with no sidecar. It has the same bytes
as `islandMarkup()` of `@veneer-ts/ssr`.

When the sidecar is not available, `Veneer::Rack.island` gives the markup with the props and an
empty `data-veneer-root` element, and writes a warning to the log of the env. The Ember app then
renders the island in the browser from the props. When the sidecar refuses the request (a 4xx
status), the method raises `Veneer::RenderError`. For example, the sidecar sends 404 when
`renderIsland` has no island with the name. When `config.fallback` is `false`, the method raises
`Veneer::Unavailable`.

A template engine that escapes HTML (for example Hanami views) must write the markup as it is.
When Active Support is loaded, the markup is `html_safe`.

## Server functions

A server function is a Ruby function that an Ember component calls. Declare it in a subclass of
`Veneer::Functions`. The names are in snake case in Ruby and in kebab case on the wire.

```ruby
class CommentFunctions < Veneer::Functions
  function :create_comment do
    params do
      integer :post_id, min: 1
      string :body, min: 1, max: 2000
    end
    returns { integer :id; string :body }
    run do |post_id:, body:|
      comment = User.from_env(env).comments.create!(post_id:, body:)
      refresh!                 # the client gets the props again
      { id: comment.id, body: comment.body }
    end
  end
end
```

The schema DSL:

| Method                          | Schema                             | Options                     |
| ------------------------------- | ---------------------------------- | --------------------------- |
| `string :name`                  | `string`                           | `min:`, `max:` (characters) |
| `integer :name`                 | `integer`                          | `min:`, `max:`              |
| `number :name`                  | `number`                           | `min:`, `max:`              |
| `boolean :name`                 | `boolean`                          |                             |
| `null :name`                    | `null`                             |                             |
| `enum :name, %w[a b]`           | `enum` (strings and integers)      |                             |
| `array(:name) { string }`       | `array`, the block gives the items | `min:`, `max:` (items)      |
| `object(:name) { string :key }` | `object`, the block gives the keys |                             |

Each method also takes `null: true` (the value can be null; not on `enum`) and `optional: true`
(the key can be absent). Each key is required by default. In `array` and in `returns`, a method
with no name gives the one type: `returns :integer`, `returns(:array, max: 3) { string }`. With no
`params`, the function has no args. With no `returns`, the result is null.

The run block gets the checked args as keywords. An optional key that the call does not send is
not a keyword: give it a default (`count: nil`), or use `**args`. In the block, `env` is the Rack env and
`refresh!` asks the client to get the props again. The block returns a Hash with Symbol or String
keys. Only the keys of the result schema go to the client.

Serve the functions with the middleware. It refuses a call with no `Origin`, an `Origin` that is
not the site or an origin of `allowed_origins`, and a JSON call with no `Veneer-Function: 1`
header.

```ruby
# config.ru
Veneer.configure { |config| config.allowed_origins = ["https://blog.example"] }

use Veneer::Rack::Functions, CommentFunctions   # POST /_veneer/fn/<name>
run App
```

Write the manifest for the Ember build with the rake task. Require the tasks and the files of the
functions in the `Rakefile`:

```ruby
require "veneer/tasks"
require_relative "functions/comment_functions"
```

```sh
bundle exec rake veneer:functions OUT=frontend/server-functions.json
```

### Forms with no JavaScript

A server form of the Ember app (`<ServerForm @fn={{createComment}}>`) posts
`application/x-www-form-urlencoded` to the same path. The middleware accepts a form post with
the `Origin` check only, because a plain HTML form cannot send `Veneer-Function: 1`. A form post
with no `Origin` gets 403. A `multipart/form-data` body gets 415.

The middleware makes the args from the fields with the args schema of the function. A field name
is a kebab key path (`post-id`, `author.name`). Repeated fields make a list. The text of an
`integer`, `number`, `boolean` or integer `enum` field becomes that type, and an unchecked box is
`false`. The fields that start with `_veneer_` are not args.

- With `Veneer-Function: 1` (the JavaScript path of the form), the answer is the JSON of a call.
- With no `Veneer-Function` header, the answer is `303 See Other` to the path of the
  `_veneer_return` field (else `/`). On a 422 or a 500, the answer also sets a cookie for 60
  seconds, with the error and the text of the fields. On HTTP, the cookie is `veneer-form`. On
  HTTPS, the cookie is `__Host-veneer-form` with `Secure`, so a subdomain cannot set it. The
  cookie does not keep the text of a password field (`password`, `current-password`,
  `user.password`; not `passwords`). The function gets all the fields.
- 400, 403, 404, 413 and 415 are always the JSON of a call.

The next page render (`Veneer::Rack.page`) reads the cookie of its scheme only, sends its state to the sidecar as
`form`, puts it in the state script after the props, and deletes the cookie. The props-only
answer does the same. The page then shows the errors and the values with no JavaScript.

An origin in `allowed_origins` can send a form post with no CORS preflight: a form body does not
need `Veneer-Function: 1`. Put only origins that you trust in `allowed_origins`.

A page with `Referrer-Policy: no-referrer` makes the browser send `Origin: null` with a form post
(https://fetch.spec.whatwg.org/#serializing-a-request-origin). The middleware refuses it with 403. Use a different policy, for example `strict-origin-when-cross-origin` (the default of the
browsers), on a page with a server form.

### JS functions in the sidecar

The sidecar runs functions only with a token (`--token-file <path>` or
`VENEER_SIDECAR_TOKEN`), because a function trusts the context that the host sends.

A function can also be a JS function that the render sidecar runs (`veneer-sidecar --functions
<module>`). Write the JS manifest with `veneer manifest <module> --runtime js --out
js-functions.json`, and give its path to the configuration:

```ruby
Veneer.configure do |config|
  config.js_functions_manifest = "frontend/js-functions.json"
  config.function_timeout = 12   # seconds; not the render timeout
end

use Veneer::Rack::Functions, CommentFunctions,
    context: ->(env) { { user: env["rack.session"]["user_id"] } }
```

The middleware reads the JS manifest when it starts. It raises `Veneer::ManifestError` for a file
that is not a JS manifest, and `ArgumentError` when a JS function and a Ruby function have the
same name. The rake task writes the JS functions into the manifest too: set the configuration in
the `Rakefile`.

For a call of a JS function, the middleware does each check of a Ruby function (the `Origin`,
`Veneer-Function: 1`, the name, the content type, the size, the JSON body and the schema of the
JS manifest). Then it sends `{"name", "args", "context"}` to `POST <sidecar_url>/function`, with
the token. `context:` gets the Rack env and gives a Hash of JSON values. The default gives `{}`.
The client gets the status and the body of the sidecar when they are an answer of the contract
(200, 404, 422 or 500). Each other answer, a failure of the connection, the time limit
(`function_timeout`) and a context that is not a Hash give 500 `failed`, and one line in the log.
The log line does not contain the token.

## The client

```ruby
require "veneer"

client = Veneer::Client.new(sidecar_url: "http://127.0.0.1:4300", timeout: 2, token: ENV["VENEER_TOKEN"])
result = client.render(url: "/posts/1", headers: { "accept-language" => "en" }, props: { post: { title: "Hello" } })
result.status    # => 200
result.head      # => "<title>Hello</title>"
result.body      # => "<main>...</main>"
result.redirect? # => false
Veneer.state_tag(result.state) # => "<script type=\"application/json\" id=\"veneer-state\">...</script>"
client.island(name: "PostCard", props: { post: { title: "Hello" } }, headers: { "accept-language" => "en" })
# => "<div data-veneer-island=\"PostCard\">...</div>"
client.healthy?  # => true when GET /health answers 200
```

`render` and `island` raise `Veneer::RenderError` for a 4xx status and `Veneer::Unavailable` for
the other failures. Both are kinds of `Veneer::Error`. `island` raises `ArgumentError` for a bad
name or props that are not a Hash, and then sends no request. The client opens a new connection
for each request. It does not use the HTTP proxy of the environment.

The default of `token:` is `Veneer.config.token`. With a token, each request (also
`healthy?`) has the header `Authorization: Bearer TOKEN`. A token that is not a String of
visible ASCII characters raises `ArgumentError`, and the message does not show it.

## The token

Give the same token to the sidecar and to the Ruby app. Use a token of 32 or more visible ASCII
characters, with no space, for example the output of `openssl rand -hex 32`.

- The sidecar reads the token from the file of `--token-file <path>`, or else from the env var
  `VENEER_SIDECAR_TOKEN`. There is no `--token` option: the process list shows each argument.

  ```bash
  npx veneer-sidecar dist/ssr/ssr.js --host 10.0.0.5 --token-file /run/secrets/veneer-token
  ```

- The gem reads `ENV["VENEER_TOKEN"]`, or the `token` setting:
  `config.token = File.read("/run/secrets/veneer-token").strip`.

With a token, the sidecar answers 401 to each request with no token or an incorrect token. Only
`GET /health` does not need it. The 401 raises `Veneer::RenderError`, with no fallback.

Without a token, the sidecar renders for each computer that can connect to it. So it does not
start with no token on a host that is not a loopback address (`127.0.0.0/8`, `::1` or
`localhost`), for example `--host 0.0.0.0` in a container. To start it on such a host with no
token, for example on a private network that you trust, add `--allow-no-token`.

The gem does not write the token to a log or into the message of an error. `#inspect` of
`Veneer::Client` and of `Veneer.config` shows `[FILTERED]` in place of the token. With an http
URL, the token goes on the network as clear text: on a network that you do not trust, put the
sidecar behind HTTPS.

## For an adapter

An adapter for a different framework uses these parts. `Veneer::Rack` and `veneer-rails` use
them too:

- `Veneer.forwarded_headers(request)`: the headers of `forward_headers` that the request has.
  `request` is a Rack env, a request with `#env` (for example `Rack::Request` or
  `ActionDispatch::Request`), or `nil`. The key of a header in the Rack env is `HTTP_` and the
  name in upper case, with `_` for `-`. `content-type` and `content-length` have no `HTTP_`.
- `Veneer.render_page(url:, headers: {}, props: {}) { |error| ... }`: the `Veneer::Result` of the
  sidecar, or `Veneer::Result.fallback(url:, props:)` when the sidecar is not available and the
  fallback is on. The block gets the error, to write a warning.
- `Veneer.render_island(name:, props: {}, headers: {}) { |error| ... }`: the markup of the island,
  or the markup with an empty body when the sidecar is not available and the fallback is on.
- `Veneer.page_html(page, assets:, lang:, root_id:)` and `Veneer.fallback_page_html(state)`: the
  HTML document of a page.
- `Veneer.site_path?(url)`: true when `url` is a path on this site.

## Security

- Run the sidecar on a private address, for example `127.0.0.1`, and give it a token. The
  sidecar renders for each client that has its token. See [The token](#the-token). The gem
  writes the HTML of the sidecar into the page as it is.
- The props are in the source of the page, in the state tag or in the props script of an
  island. Each user who can see the page can read them. Send only the data that the user may
  see. Do not send a secret, a token or the data of a different user.
- Only the headers of `forward_headers` go to the sidecar. Do not add `cookie` or
  `authorization`: load the data in the host and send it as props.
- The state tag and the props script of an island escape `<`, `>`, `&`, U+2028 and U+2029, so a
  prop cannot close the tag. The name of an island must match `/^[A-Za-z][A-Za-z0-9_.-]*$/`, so
  it cannot close the attribute.
- `Veneer::Rack.page` sends a redirect only to a path on this site.

## Tests

```bash
bundle config set --local path vendor/bundle
bundle install
bundle exec rake test
```

`rake test` needs no Node: a small HTTP server in the test process acts as the sidecar. The tests
of `Veneer::Rack` use `Rack::MockRequest` and `Rack::Lint` of the `rack` gem (a development
dependency). To test a different Rack version, set `RACK_VERSION`, for example
`RACK_VERSION="~> 2.2" bundle update`.

`bundle exec rake e2e` starts the real sidecar with the blog app of the tests of
`@veneer-ts/ssr`, and sends requests to a plain Rack app. A second sidecar has a token: the tests
render with the token, and get `Veneer::RenderError` with no token and with an incorrect token. It needs Node 24 on the `PATH` and the
built packages: run `pnpm build` in the root of the monorepo first. `VENEER_NODE` sets the node
command. The task fails when it cannot start the sidecar.

The expected state tags of the tests come from `stateScript()` in Node. To make them again, run
`bundle exec rake state_tag_fixtures` and copy the output into `test/support/state_tag_cases.rb`.
The expected island markup comes from `islandMarkup()` in Node. To make it again, run
`bundle exec rake island_markup_fixtures` and copy the output into
`test/support/island_markup_cases.rb`. The expected documents come from `pageHtml()` in Node. To
make them again, run `bundle exec rake page_html_fixtures` and copy the output into
`test/support/page_html_cases.rb`. The tests also read the shared cases of `@veneer-ts/ssr` in
`packages/ssr/tests/fixtures` (`island-markup.json` and `page-html.json`). The tests of
`veneer-rails` use the same files.

## License

MIT. See [LICENSE](LICENSE).

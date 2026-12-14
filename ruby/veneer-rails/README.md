# veneer-rails

The Rails adapter of [Veneer](https://ember-workbench.dev/veneer/). A Rails controller loads the data
for a page and sends it to the Veneer render sidecar as props. The sidecar renders the Ember app
in Node. The gem writes the HTML and the state of the page into a Rails layout. The Ember app in
the browser reads the props from the page, so it does not fetch the data again.

> Veneer is not released. Do not use this gem in production yet.

The gem is built on the core gem `veneer-core` (`ruby/veneer-core`). The core gem has the
client of the sidecar, the state tag, the markup of an island, the forwarded headers and the
fallback, with no framework dependency. For a Rack app with no Rails (Sinatra, Roda, Hanami), use
the core gem and `Veneer::Rack`. See `ruby/veneer-core/README.md`.

## How it works

1. A browser requests a page from Rails, for example `/posts/1`.
2. The action loads the data and calls `render_veneer(props: { ... })`.
3. The gem sends a render request to the sidecar: `POST /render` with
   `{ "url": "/posts/1", "headers": { ... }, "props": { ... } }`.
4. The sidecar renders the Ember app for the URL and sends the result: the status, the HTML for
   the `<head>` and the `<body>`, the headers and the state.
5. The gem renders the layout with the HTML and a state tag,
   `<script type="application/json" id="veneer-state">`. The tag has the same bytes as
   `stateScript()` of `@veneer-ts/ssr`.

The render contract is in `packages/ssr/src/contract.ts` of the monorepo.

## Install

The gem is not on RubyGems.org. Add it from the monorepo to the `Gemfile` of your app. The glob
finds the two gemspecs of the monorepo, so Bundler gets the core gem `veneer-core` from the same
source:

```ruby
gem "veneer-rails", git: "https://github.com/ember-workbench/veneer.git", glob: "ruby/*/*.gemspec"
```

Then run `bundle install`.

The gem needs Ruby 3.2 or later and Rails 7.1 or later. The core gem (`Veneer::Client`,
`Veneer.state_tag` and `Veneer.island_markup`) uses the Ruby standard library only.

Start the render sidecar next to the Rails server. It is the `veneer-sidecar` command of
`@veneer-ts/ssr`:

```bash
npx veneer-sidecar dist/ssr/ssr.js --port 4300 --host 127.0.0.1
```

To give the sidecar a token, see [The token](#the-token).

## Configure

Add `config/initializers/veneer.rb`:

```ruby
Veneer.configure do |config|
  config.sidecar_url = ENV.fetch("VENEER_URL", "http://127.0.0.1:4300")
  config.token = ENV["VENEER_TOKEN"] || Rails.application.credentials.veneer_token
  config.timeout = 2
  config.forward_headers = ["accept-language"]
  config.fallback = true
  config.layout = "veneer"
end
```

| Setting                 | Default                                        | Description                                                                                                         |
| ----------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `sidecar_url`           | `ENV["VENEER_URL"]` or `http://127.0.0.1:4300` | The URL of the render sidecar.                                                                                      |
| `token`                 | `ENV["VENEER_TOKEN"]` or `nil`                 | The token of the sidecar. See [The token](#the-token). `nil` or `""` gives no token.                                |
| `timeout`               | `2`                                            | The time limit in seconds for each step of a request to the sidecar: to connect, to send and to read.               |
| `forward_headers`       | `["accept-language"]`                          | The request headers that go to the sidecar. The gem writes each name in lower case. No other header goes.           |
| `fallback`              | `true`                                         | When the sidecar is not available, render the page for the browser only. When `false`, raise `Veneer::Unavailable`. |
| `layout`                | `"veneer"`                                     | The layout of `render_veneer`. `"veneer"` is the layout of the gem.                                                 |
| `js_functions_manifest` | `nil`                                          | The path of the JS manifest. See [JS functions in the sidecar](#js-functions-in-the-sidecar).                       |
| `function_timeout`      | `12`                                           | The time limit in seconds for each step of the request of a JS function to the sidecar. It is not `timeout`.        |
| `function_context`      | `nil`                                          | A proc that gets the controller and gives the context of a call of a JS function. With `nil`, the context is `{}`.  |

`layout` and `function_context` are the settings of this gem. The other settings are the settings of the core gem. Rails
does not use the settings `assets`, `lang` and `root_id` of the core gem: the layout writes the
partial `veneer/_assets` (see [The layout](#the-layout)).

## The controller

Without Veneer, the action renders a Rails view, or the page of a client-only Ember app:

```ruby
class PostsController < ApplicationController
  def show
    @post = Post.find(params[:id])
    render
  end
end
```

With Veneer, the action sends the data to the Ember app as props:

```ruby
class PostsController < ApplicationController
  include Veneer::Rendering

  def show
    @post = Post.find(params[:id])
    render_veneer(props: { post: PostSerializer.new(@post) })
  end
end
```

`render_veneer(props: {}, status: nil, layout: Veneer.config.layout)`:

- `props`: the data of the page. Rails converts it with `as_json`, so it can hold models and
  serializers. The result must be a Hash.
- `status`: the HTTP status of the response. Without it, the status of the sidecar applies. For
  example, the sidecar sends 404 when no route of the Ember app matches the URL.
- `layout`: the layout. `false` renders no layout.

The sidecar gets `request.fullpath` as the URL, the request headers of `forward_headers`, and the
props. The gem adds the headers of the result to the response.

When the Ember app redirects, the sidecar sends status 302 and a `location` header. The action
then redirects to that location. The location must be a path on the same site: Rails refuses a
location on a different host (`allow_other_host: false`).

When the URL of the request is not a path on this site, for example `//evil.example/x`, the
action answers `404 Not Found`, and no request goes to the sidecar. The HTML page has `Accept`
in its `Vary` header, also for a URL with a format such as `/posts/1.html`.

The Ember app reads the props with the `veneer` service of `@veneer-ts/ember`:

```ts
export default class PostRoute extends Route {
  @service declare veneer: VeneerService
  model({ id }: { id: string }) {
    return this.veneer.take<Post>('post') ?? this.store.findRecord('post', id)
  }
}
```

## The layout

The layout of the gem is `veneer`. It writes the head HTML of the sidecar in the `<head>`. It
writes the body HTML and the state tag in the `<body>`. The sidecar renders the app into the
`<body>`, so the `<body>` is the root element of the app.

The layout of the gem does not know the script and style tags of your Ember app. Put them in
`app/views/veneer/_assets.html.erb` of your app. The layout writes this partial in the `<head>`:

```erb
<%= javascript_include_tag "/assets/app.js", type: "module" %>
<%= stylesheet_link_tag "/assets/app.css" %>
```

To use a layout of your app, set `config.layout`, or give `layout:` to `render_veneer`. Write
the page in the layout with the helpers:

```erb
<!DOCTYPE html>
<html lang="en">
  <head>
    <%= veneer_head %>
    <%= javascript_include_tag "/assets/app.js", type: "module" %>
  </head>
  <body>
    <%= veneer_body %>
    <%= veneer_state %>
  </body>
</html>
```

- `veneer_head`: the HTML for the `<head>`: the title and the meta tags of the page.
- `veneer_body`: the HTML of the app. It is empty in the page for the browser (the fallback).
- `veneer_state`: the state tag. Put it after `veneer_body`.

`<%= yield %>` in a layout gives the body HTML and the state tag together.

The layout `veneer` and `Veneer.page_html` of the core gem (the page of `Veneer::Rack`) give the
same bytes for the same page and the same asset tags, when the page has head HTML.

## The fallback

When the sidecar is not available, `render_veneer` renders the page for the browser. The layout
gets an empty body and the state tag with the props. The Ember app then renders the page in the
browser from the props. The status is 200, or the `status:` of `render_veneer`. The gem writes a
warning to the Rails log.

The sidecar is not available when:

- the connection fails, for example because the sidecar does not run,
- the time limit (`timeout`) goes by,
- the sidecar sends a 5xx status,
- the answer does not keep the render contract.

When the sidecar refuses the request (a 4xx status), `render_veneer` raises `Veneer::RenderError`
with the message of the sidecar. A fallback does not help in this case: the request does not keep
the contract. Fix the code of the host. A 401 also raises `Veneer::RenderError`: the message tells
that the client has no token, or that its token is incorrect. Fix the `token` setting.

To turn off the fallback, set `config.fallback = false`. `render_veneer` then raises
`Veneer::Unavailable`.

## Islands

An island is one Ember component in a page that Rails renders. The sidecar renders the component
on the server, and the Ember app boots the component in the browser. An island does not use the
Ember router. Thus a page can have Rails views and one or more islands.

The module of the sidecar must export `renderIsland` next to `render`.
`createIslandRenderer({ islands: { PostCard } })` of `@veneer-ts/ssr/ember` makes it.

Write an island in a view with `veneer_island(name, props = {})`:

```erb
<h1><%= @post.title %></h1>
<%= veneer_island "PostCard", post: PostSerializer.new(@post) %>
```

- `name`: the name of the island in `renderIsland`, for example `"PostCard"`. The name must match
  `/^[A-Za-z][A-Za-z0-9_.-]*$/`. For a different name, the helper raises `ArgumentError` and
  sends no request.
- `props`: the args of the component. Rails converts them with `as_json`, so they can hold models
  and serializers. The result must be a Hash.

The helper is in each view of the app. The controller does not need `Veneer::Rendering`. The
sidecar gets the request headers of `forward_headers`, the name and the props:
`POST /island` with `{ "name": "PostCard", "props": { ... }, "headers": { ... } }`.

The helper writes this markup on one line. It has the props and the server HTML of the component:

```text
<div data-veneer-island="PostCard"><script type="application/json" data-veneer-props>{"post":{"title":"Hello"}}</script><div data-veneer-root><article>...</article></div></div>
```

The props script has the same escapes as the state tag. In the browser,
`bootIslands({ islands: { PostCard }, owner })` of `@veneer-ts/ember` finds each island, reads its
props and renders the component into the `data-veneer-root` element. The component replaces the
server HTML.

`Veneer.island_markup(name, props, body)` gives the markup with no sidecar. It has the same bytes
as `islandMarkup()` of `@veneer-ts/ssr`.

### The fallback of an island

When the sidecar is not available (for the causes in [The fallback](#the-fallback)),
`veneer_island` writes the markup with the props and an empty `data-veneer-root` element:

```text
<div data-veneer-island="PostCard"><script type="application/json" data-veneer-props>{"post":{"title":"Hello"}}</script><div data-veneer-root></div></div>
```

The gem writes a warning to the Rails log. The Ember app then renders the island in the browser
from the props. The status of the page does not change.

When the sidecar refuses the request (a 4xx status), `veneer_island` raises
`Veneer::RenderError`. For example, the sidecar sends 404 when `renderIsland` has no island with
the name. Rails shows the error as an `ActionView::Template::Error`.

To turn off the fallback, set `config.fallback = false`. `veneer_island` then raises
`Veneer::Unavailable`.

## Server functions

Declare the functions in a subclass of `Veneer::Functions` (see the README of veneer-core for the
schema DSL), for example in `app/functions/comment_functions.rb`. In the run block, each method of
the controller is available, for example `current_user`.

```ruby
class CommentFunctions < Veneer::Functions
  function :create_comment do
    params do
      integer :post_id, min: 1
      string :body, min: 1, max: 2000
    end
    returns { integer :id; string :body }
    run do |post_id:, body:|
      comment = current_user.comments.create!(post_id:, body:)
      refresh!                 # the client gets the props again
      { id: comment.id, body: comment.body }
    end
  end
end
```

Add the route. Call `veneer_functions` one time, with each class:

```ruby
Rails.application.routes.draw do
  veneer_functions CommentFunctions   # POST /_veneer/fn/:name
end
```

The route goes to `Veneer::FunctionsController`, which inherits from your `ApplicationController`.
The controller does its checks before the filters of your app. The one exception is the CSRF
token of a form post: the controller checks it in the action, after it reads the body (see
[Forms with no JavaScript](#forms-with-no-javascript)). With forgery protection, it
checks the `Origin` (when it is there) and the CSRF token in `X-CSRF-Token`. `render_veneer` puts
the token (`csrf`) and the name of the CSRF field (`csrfField`, from
`request_forgery_protection_token`, normally `authenticity_token`) in the state script. With no forgery protection (for example
`config.action_controller.allow_forgery_protection = false`, or an `ActionController::API` app),
the `Origin` must be there and be the site or an origin of `Veneer.config.allowed_origins`, and
the header `Veneer-Function: 1` must be there. Else the answer is 403. The controller does
not let Rails parse the body, so a filter of your app that reads `params` gets no body keys.

Write the manifest for the Ember build:

```sh
bin/rails veneer:functions OUT=app/frontend/server-functions.json
```

### Forms with no JavaScript

A server form of the Ember app (`<ServerForm @fn={{createComment}}>`) posts
`application/x-www-form-urlencoded` to the same route. `render_veneer` sends the CSRF field and
the token to the sidecar as `csrf`, so the server render writes the hidden CSRF field of Rails in
the form. With forgery protection, the controller checks the `Origin` (when it is there), and the
token in `X-CSRF-Token` or in the field `request_forgery_protection_token`. It reads the token
after the size check of the body. With no forgery protection, the `Origin` must be there, and
`Veneer-Function: 1` is not necessary. A `multipart/form-data` body gets 415.

The filters of your app run before the check of the form token. For a form post with no `Origin`
(permitted with forgery protection), no check of the controller runs before your filters. Do not
let a filter change data on such a request.

The controller makes the args from the fields with the args schema of the function (see the
README of veneer-core for the rules).

- With `Veneer-Function: 1` (the JavaScript path of the form), the answer is the JSON of a call.
- With no `Veneer-Function` header, the answer is `303 See Other` to the path of the
  `_veneer_return` field (else `/`). On a 422 or a 500, the answer also sets a cookie for 60
  seconds, with the error and the text of the fields. On HTTP, the cookie is `veneer-form`. On
  HTTPS, the cookie is `__Host-veneer-form` with `Secure`, so a subdomain cannot set it. The
  cookie does not keep the text of a password field (`password`, `current-password`,
  `user.password`; not `passwords`). The function gets all the fields.
- 400, 403, 404, 413 and 415 are always the JSON of a call.

The next `render_veneer` reads the cookie of its scheme only, sends its state to the sidecar as `form`, puts it in
the state script after `csrf` and `csrfField`, and deletes the cookie. The props-only answer does
the same.

An origin in `Veneer.config.allowed_origins` can send a form post with no CORS preflight: a form body does not
need `Veneer-Function: 1`. Put only origins that you trust in `allowed_origins`.

A page with `Referrer-Policy: no-referrer` makes the browser send `Origin: null` with a form post
(https://fetch.spec.whatwg.org/#serializing-a-request-origin). The controller refuses it with 403. The default policy of Rails (`strict-origin-when-cross-origin`) sends the `Origin`.

### JS functions in the sidecar

The sidecar runs functions only with a token (`--token-file <path>` or
`VENEER_SIDECAR_TOKEN`), because a function trusts the context that the host sends.

A function can also be a JS function that the render sidecar runs (`veneer-sidecar --functions
<module>`). Write the JS manifest with `veneer manifest <module> --runtime js --out
app/frontend/js-functions.json`, and give its path to the configuration:

```ruby
# config/initializers/veneer.rb
Veneer.configure do |config|
  config.js_functions_manifest = Rails.root.join("app/frontend/js-functions.json").to_s
  config.function_timeout = 12   # seconds; not the render timeout
  config.function_context = ->(controller) { { user: controller.send(:current_user)&.id } }
end
```

The app reads the JS manifest when it draws the routes. It raises `Veneer::ManifestError` for a
file that is not a JS manifest, and `ArgumentError` when a JS function and a Ruby function have
the same name. `bin/rails veneer:functions` writes the JS functions into the manifest too.

For a call of a JS function, the controller does each check of a Ruby function. Then it sends
`{"name", "args", "context"}` to `POST <sidecar_url>/function`, with the token. The context is
the Hash of `function_context`, or `{}`. The client gets the status and the body of the sidecar
when they are an answer of the contract (200, 404, 422 or 500). Each other answer, a failure of
the connection, the time limit (`function_timeout`) and a context that is not a Hash give 500
`failed`, and one line in the log of Rails. The log line does not contain the token.

## The client

The client is in the core gem. It works without Rails:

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
for each request. It does not use the HTTP proxy of the environment. The default of `token:` is
`Veneer.config.token`.

## The token

Give the same token to the sidecar and to Rails. Use a token of 32 or more visible ASCII
characters, with no space, for example the output of `openssl rand -hex 32`.

- The sidecar reads the token from the file of `--token-file <path>`, or else from the env var
  `VENEER_SIDECAR_TOKEN`. There is no `--token` option: the process list shows each argument.

  ```bash
  npx veneer-sidecar dist/ssr/ssr.js --host 10.0.0.5 --token-file /run/secrets/veneer-token
  ```

- Rails reads `ENV["VENEER_TOKEN"]`, or the `token` setting. To keep the token in the encrypted
  credentials of Rails, run `bin/rails credentials:edit`, add `veneer_token: ...`, and set
  `config.token = Rails.application.credentials.veneer_token` in the initializer.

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

## Security

- Run the sidecar on a private address, for example `127.0.0.1`, and give it a token. The
  sidecar renders for each client that has its token. See [The token](#the-token). The gem
  writes the HTML of the sidecar into the page as it is.
- The props are in the source of the page, in the state tag or in the props script of an
  island. Each user who can see the page can read them. Send only the data that the user may
  see. Do not send a secret, a token or the data of a different user.
- Only the headers of `forward_headers` go to the sidecar. Do not add `cookie` or
  `authorization`: load the data in Rails and send it as props.
- The state tag and the props script of an island escape `<`, `>`, `&`, U+2028 and U+2029, so a
  prop cannot close the tag. The name of an island must match `/^[A-Za-z][A-Za-z0-9_.-]*$/`, so
  it cannot close the attribute.

## Tests

```bash
bundle config set --local path vendor/bundle
bundle install
bundle exec rake test
```

`rake test` needs no Node: a small HTTP server in the test process acts as the sidecar. The tests
of the concern boot a small Rails app. To test a different Rails version, set `RAILS_VERSION`, for
example `RAILS_VERSION="~> 7.1.0" bundle update`.

`bundle exec rake e2e` starts the real sidecar with the blog app of the tests of
`@veneer-ts/ssr`. A second sidecar has a token: the tests render with the token, and get
`Veneer::RenderError` with no token and with an incorrect token. It needs Node 24 on the `PATH` and the built packages: run `pnpm build` in the
root of the monorepo first. `VENEER_NODE` sets the node command. The task fails when it cannot
start the sidecar.

The `Gemfile` gets the core gem from `../veneer-core` (a path source). The tests use the fake
sidecar and the expected state tags and island markup of the tests of the core gem
(`ruby/veneer-core/test/support`). The expected state tags come from `stateScript()` in Node, and
the expected island markup comes from `islandMarkup()` in Node. To make them again, run
`bundle exec rake state_tag_fixtures` and `bundle exec rake island_markup_fixtures` in
`ruby/veneer-core`. See `ruby/veneer-core/README.md`.

## License

MIT. See [LICENSE](LICENSE).

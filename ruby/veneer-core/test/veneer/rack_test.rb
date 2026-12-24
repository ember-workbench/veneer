# frozen_string_literal: true

require "test_helper"
require "rack"

# Veneer::Rack.page in a plain Rack app, with the fake sidecar. Rack::Lint checks each response
# against the Rack SPEC. Rack::MockRequest sends the requests.
class RackPageTest < Minitest::Test
  include Veneer::ResetConfiguration

  PROPS = { "post" => { "title" => "From Rack", "tags" => ["a", "b"] } }.freeze

  PAGE = {
    "status" => 200,
    "head" => "<title>From Rack</title>",
    "body" => "<main><h1>From Rack</h1></main>",
    "headers" => { "x-rendered-by" => "veneer" },
    "state" => { "url" => "/posts/1?tab=comments", "props" => PROPS }
  }.freeze

  ASSETS = { scripts: ["/assets/app.js"] }.freeze

  SCRIPT = '<script type="module" src="/assets/app.js"></script>'

  STATE_TAG = '<script type="application/json" id="veneer-state">' \
              '{"url":"/posts/1?tab=comments","props":{"post":{"title":"From Rack","tags":["a","b"]}}}' \
              "</script>"

  # The page that the app sends for PAGE.
  DOCUMENT = "<!DOCTYPE html>\n<html>\n  <head>\n    <meta charset=\"utf-8\">\n" \
             "    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n" \
             "    <title>From Rack</title>\n    #{SCRIPT}\n  </head>\n" \
             "  <body><main><h1>From Rack</h1></main>#{STATE_TAG}</body>\n</html>\n".freeze

  # The page for the browser when the sidecar is not available: no head HTML and no body HTML.
  FALLBACK = "<!DOCTYPE html>\n<html>\n  <head>\n    <meta charset=\"utf-8\">\n" \
             "    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n" \
             "    #{SCRIPT}\n  </head>\n" \
             "  <body>#{STATE_TAG}</body>\n</html>\n".freeze

  # A logger for rack.logger: Rack::Lint checks that it has these methods.
  class Log
    attr_reader :lines

    def initialize = @lines = []

    %i[debug info warn error fatal].each do |level|
      define_method(level) { |message = nil| @lines << [level, message] }
    end
  end

  def setup
    @sidecar = FakeSidecar.new
    Veneer.configure do |config|
      config.sidecar_url = @sidecar.url
      config.timeout = 0.5
      config.assets = ASSETS
    end
  end

  def teardown
    @sidecar.stop
    super
  end

  def test_renders_the_page_of_the_sidecar
    @sidecar.answer_json(200, PAGE)

    response = get("/posts/1?tab=comments")

    assert_equal 200, response.status
    assert_equal "text/html; charset=utf-8", response.headers["content-type"]
    assert_equal DOCUMENT, response.body
  end

  def test_a_head_request_gets_the_status_and_the_headers_with_no_body
    @sidecar.answer_json(200, PAGE)

    response = Rack::MockRequest.new(Rack::Lint.new(page_app)).request("HEAD", "/posts/1?tab=comments")

    assert_equal 200, response.status
    assert_equal "text/html; charset=utf-8", response.headers["content-type"]
    assert_equal "veneer", response.headers["x-rendered-by"]
    assert_equal "", response.body
  end

  def test_the_document_is_veneer_page_html
    @sidecar.answer_json(200, PAGE)

    assert_equal Veneer.page_html(Veneer::Result.from_json(PAGE), assets: ASSETS), get("/posts/1?tab=comments").body
  end

  def test_sends_the_path_the_forwarded_headers_and_the_props
    @sidecar.answer_json(200, PAGE)

    get("/posts/1?tab=comments",
        { "HTTP_ACCEPT_LANGUAGE" => "fr-CA", "HTTP_COOKIE" => "session=secret", "HTTP_AUTHORIZATION" => "Bearer x" })

    assert_equal(
      { "url" => "/posts/1?tab=comments", "headers" => { "accept-language" => "fr-CA" }, "props" => PROPS },
      @sidecar.requests.last.json
    )
  end

  def test_sends_the_headers_of_the_configuration
    @sidecar.answer_json(200, PAGE)
    Veneer.config.forward_headers = ["X-Request-Id"]

    get("/posts/1", { "HTTP_ACCEPT_LANGUAGE" => "fr-CA", "HTTP_X_REQUEST_ID" => "abc" })

    assert_equal({ "x-request-id" => "abc" }, @sidecar.requests.last.json["headers"])
  end

  def test_the_url_has_the_script_name_of_a_mounted_app
    @sidecar.answer_json(200, PAGE)
    app = Rack::Lint.new(Rack::URLMap.new("/blog" => page_app))

    Rack::MockRequest.new(app).get("/blog/posts/1?tab=comments")

    assert_equal "/blog/posts/1?tab=comments", @sidecar.requests.last.json["url"]
  end

  def test_adds_the_headers_of_the_sidecar
    @sidecar.answer_json(200, PAGE)

    assert_equal "veneer", get("/posts/1").headers["x-rendered-by"]
  end

  def test_the_content_type_is_html_also_when_the_sidecar_sends_a_content_type
    @sidecar.answer_json(200, PAGE.merge("headers" => { "content-type" => "application/json" }))

    assert_equal "text/html; charset=utf-8", get("/posts/1").headers["content-type"]
  end

  def test_the_headers_of_the_body_of_the_sidecar_do_not_go_into_the_response
    body_headers = { "content-length" => "5", "content-type" => "text/plain", "x-reason" => "moved" }
    @sidecar.answer_json(200, PAGE.merge("headers" => body_headers))
    env = Rack::MockRequest.env_for("/posts/1")

    _status, headers, _body = Veneer::Rack.page(env)

    assert_equal({ "x-reason" => "moved", "content-type" => "text/html; charset=utf-8", "vary" => "Accept" }, headers)

    page = redirect_page("/posts/2")
    @sidecar.answer_json(200, page.merge("headers" => page["headers"].merge(body_headers)))
    status, headers, _body = Veneer::Rack.page(env)

    assert_equal [302, "/posts/2", "moved"], [status, *headers.values_at("location", "x-reason")]
    assert_empty headers.keys & %w[content-length content-type]
  end

  def test_adds_accept_to_the_vary_header_one_time
    { nil => "Accept", "" => "Accept", "Accept-Language" => "Accept-Language, Accept", "accept" => "accept",
      "Cookie, Accept" => "Cookie, Accept", "*" => "*" }.each do |sent, expected|
      @sidecar.answer_json(200, PAGE.merge("headers" => { "vary" => sent }.compact))

      assert_equal expected, Veneer::Rack.page(Rack::MockRequest.env_for("/posts/1"))[1]["vary"]
    end
  end

  def test_keeps_the_status_of_the_sidecar
    state = { "url" => "/nothing", "props" => {} }
    @sidecar.answer_json(200, PAGE.merge("status" => 404, "head" => "", "body" => "", "state" => state))

    response = get("/nothing")

    assert_equal 404, response.status
    assert_includes response.body, "<body>#{Veneer.state_tag(state)}</body>"
  end

  def test_the_status_argument_sets_the_status
    @sidecar.answer_json(200, PAGE)

    response = get("/posts/1", app: page_app(status: 422))

    assert_equal 422, response.status
    assert_includes response.body, "<main><h1>From Rack</h1></main>"
  end

  def test_the_options_of_the_document
    @sidecar.answer_json(200, PAGE)

    response = get("/posts/1", app: page_app(assets: { styles: ["/app.css"] }, lang: "en", root_id: "app"))

    assert_includes response.body, %(<html lang="en">)
    assert_includes response.body, %(<title>From Rack</title>\n    <link rel="stylesheet" href="/app.css">\n  </head>)
    assert_includes response.body, %(<body><div id="app"><main><h1>From Rack</h1></main></div>#{STATE_TAG}</body>)
  end

  def test_redirects_to_the_location_of_the_sidecar
    @sidecar.answer_json(200, redirect_page("/posts/2"))

    response = get("/posts/1")

    assert_equal 302, response.status
    assert_equal "/posts/2", response.headers["location"]
    assert_equal "veneer", response.headers["x-rendered-by"]
    assert_equal "", response.body
  end

  def test_refuses_a_redirect_to_a_different_host
    locations = ["https://evil.example/x", "//evil.example/x", "/\\evil.example/x", "/x y", "/x\r\nset-cookie: a=b"]
    locations.each do |location|
      @sidecar.answer_json(200, redirect_page(location))

      error = assert_raises(Veneer::UnsafeRedirectError) { get("/posts/1") }

      assert_includes error.message, location.inspect
    end
  end

  def test_answers_404_for_a_url_that_is_not_a_path_on_this_site
    env = Rack::MockRequest.env_for("/posts/1")
    env["PATH_INFO"] = "//evil.example/posts/1"

    status, headers, body = Rack::Lint.new(page_app).call(env)

    assert_equal 404, status
    assert_equal "text/plain; charset=utf-8", headers["content-type"]
    assert_equal ["Not Found"], body.to_enum(:each).to_a
    assert_empty @sidecar.requests
  end

  def test_answers_404_with_no_body_to_a_head_request_for_a_url_that_is_not_a_path
    env = Rack::MockRequest.env_for("/posts/1", method: "HEAD")
    env["PATH_INFO"] = "//evil.example/posts/1"

    status, _headers, body = Rack::Lint.new(page_app).call(env)
    parts = body.to_enum(:each).to_a
    body.close

    assert_equal 404, status
    assert_empty parts
  end

  def test_renders_the_page_for_the_browser_when_the_sidecar_is_down
    @sidecar.stop

    response = get("/posts/1?tab=comments")

    assert_equal 200, response.status
    assert_equal "text/html; charset=utf-8", response.headers["content-type"]
    assert_equal FALLBACK, response.body
    assert_match(/veneer: the sidecar is not available .*The page renders in the browser only/, response.errors)
  end

  def test_renders_the_page_for_the_browser_when_the_sidecar_answers_500
    @sidecar.answer_json(500, { "error" => "the render failed" })

    response = get("/posts/1?tab=comments")

    assert_equal 200, response.status
    assert_equal FALLBACK, response.body
    assert_includes response.errors, "the sidecar answered 500: the render failed"
  end

  def test_renders_the_page_for_the_browser_on_a_timeout
    Veneer.config.timeout = 0.2
    @sidecar.answer do
      sleep 2
      [200, { "content-type" => "application/json" }, JSON.generate(PAGE)]
    end

    assert_equal FALLBACK, get("/posts/1?tab=comments").body
  end

  def test_the_warning_goes_to_the_rack_logger_when_the_env_has_one
    @sidecar.stop
    log = Log.new

    response = get("/posts/1?tab=comments", { "rack.logger" => log })

    assert_equal FALLBACK, response.body
    assert_equal :warn, log.lines.last[0]
    assert_match(/veneer: the sidecar is not available .*The page renders in the browser only/, log.lines.last[1])
    assert_empty response.errors
  end

  def test_the_page_for_the_browser_keeps_the_status_argument
    @sidecar.stop

    assert_equal 422, get("/posts/1", app: page_app(status: 422)).status
  end

  def test_raises_unavailable_when_the_fallback_is_off
    @sidecar.stop
    Veneer.config.fallback = false

    assert_raises(Veneer::Unavailable) { get("/posts/1") }
  end

  def test_raises_a_render_error_on_400
    @sidecar.answer_json(400, { "error" => "props must be an object" })

    error = assert_raises(Veneer::RenderError) { get("/posts/1") }

    assert_equal "props must be an object", error.message
  end

  TOKEN = "rack-test-token-0123456789abcdef0123"

  def test_sends_the_token_of_the_configuration
    Veneer.config.token = TOKEN
    @sidecar.answer_json(200, PAGE)

    get("/posts/1?tab=comments")

    assert_equal "Bearer #{TOKEN}", @sidecar.requests.last.headers["authorization"]
  end

  def test_raises_a_render_error_on_401_and_does_not_fall_back
    Veneer.config.token = TOKEN
    @sidecar.answer_json(401, { "error" => "unauthorized" })

    error = assert_raises(Veneer::RenderError) { get("/posts/1") }

    assert_equal 401, error.status
    assert_equal "the sidecar answered 401: the token of the client is incorrect. " \
                 "Give the client the token of the sidecar.", error.message
  end

  def test_the_warning_of_the_fallback_does_not_have_the_token
    Veneer.config.token = TOKEN
    @sidecar.stop

    response = get("/posts/1?tab=comments")

    assert_equal FALLBACK, response.body
    assert_match(/veneer: the sidecar is not available/, response.errors)
    refute_includes response.errors, TOKEN
  end

  def test_refuses_props_that_are_not_a_hash_and_sends_no_request
    error = assert_raises(ArgumentError) { get("/posts/1", app: ->(env) { Veneer::Rack.page(env, props: [1, 2]) }) }

    assert_equal "Veneer::Rack.page: props must be a Hash", error.message
    assert_empty @sidecar.requests
  end

  def test_symbol_keys_give_the_same_request_as_string_keys
    @sidecar.answer_json(200, PAGE)

    get("/posts/1", app: ->(env) { Veneer::Rack.page(env, props: { post: { title: "From Rack", tags: ["a", "b"] } }) })

    assert_equal PROPS, @sidecar.requests.last.json["props"]
  end

  private

  def page_app(**options)
    ->(env) { Veneer::Rack.page(env, props: PROPS, **options) }
  end

  def get(path, env = {}, app: page_app)
    Rack::MockRequest.new(Rack::Lint.new(app)).get(path, env)
  end

  def redirect_page(location)
    PAGE.merge("status" => 302, "body" => "", "headers" => { "location" => location, "x-rendered-by" => "veneer" })
  end
end

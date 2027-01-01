# frozen_string_literal: true

require "test_helper"
require_relative "../support/rails_app"

class RenderingTest < ActionDispatch::IntegrationTest
  include Veneer::ResetConfiguration

  PROPS = { "post" => { "title" => "From Rails", "tags" => %w[a b] } }.freeze

  PAGE = {
    "status" => 200,
    "head" => "<title>From Rails</title>",
    "body" => "<main><h1>From Rails</h1></main>",
    "headers" => { "x-rendered-by" => "veneer" },
    "state" => { "url" => "/posts/1?tab=comments", "props" => PROPS }
  }.freeze

  STATE_TAG = '<script type="application/json" id="veneer-state">' \
              '{"url":"/posts/1?tab=comments","props":{"post":{"title":"From Rails","tags":["a","b"]}}}' \
              "</script>"

  def setup
    @sidecar = FakeSidecar.new
    Veneer.configure do |config|
      config.sidecar_url = @sidecar.url
      config.timeout = 0.5
    end
    VeneerTestApp::LOG.truncate(0)
    VeneerTestApp::LOG.rewind
  end

  def teardown
    @sidecar.stop
    super
  end

  def test_renders_the_page_of_the_sidecar_in_the_default_layout
    @sidecar.answer_json(200, PAGE)

    get "/posts/1?tab=comments"

    assert_response 200
    assert_equal "text/html", response.media_type
    assert_match(/\A<!DOCTYPE html>\n<html>/, response.body)
    assert_match %r{<head>.*<title>From Rails</title>.*</head>}m, response.body
    assert_includes response.body, "<body><main><h1>From Rails</h1></main>#{STATE_TAG}</body>"
  end

  def test_the_app_can_replace_the_assets_partial_of_the_default_layout
    @sidecar.answer_json(200, PAGE)

    get "/posts/1?tab=comments"

    assert_match %r{<head>.*<script type="module" src="/assets/app.js"></script>.*</head>}m,
                 response.body
  end

  def test_adds_the_headers_of_the_sidecar
    @sidecar.answer_json(200, PAGE)

    get "/posts/1?tab=comments"

    assert_equal "veneer", response.headers["x-rendered-by"]
  end

  def test_sends_the_path_the_forwarded_headers_and_the_props
    @sidecar.answer_json(200, PAGE)

    get "/posts/1?tab=comments",
        headers: { "Accept-Language" => "fr-CA", "Cookie" => "session=secret", "Authorization" => "Bearer x" }

    assert_equal(
      { "url" => "/posts/1?tab=comments", "headers" => { "accept-language" => "fr-CA" }, "props" => PROPS },
      @sidecar.requests.last.json
    )
  end

  def test_does_not_send_a_header_that_the_request_does_not_have
    @sidecar.answer_json(200, PAGE)

    get "/posts/1"

    assert_equal({}, @sidecar.requests.last.json["headers"])
  end

  def test_sends_the_headers_of_the_configuration
    @sidecar.answer_json(200, PAGE)
    Veneer.config.forward_headers = ["X-Request-Id"]

    get "/posts/1", headers: { "Accept-Language" => "fr-CA", "X-Request-Id" => "abc" }

    assert_equal({ "x-request-id" => "abc" }, @sidecar.requests.last.json["headers"])
  end

  def test_converts_the_props_with_as_json
    @sidecar.answer_json(200, PAGE)

    get "/presented"

    assert_equal({ "post" => { "title" => "Shown", "presented" => true } },
                 @sidecar.requests.last.json["props"])
  end

  def test_refuses_props_that_are_not_a_hash
    error = assert_raises(ArgumentError) { get "/invalid" }

    assert_equal "render_veneer: props must be a Hash", error.message
    assert_empty @sidecar.requests
  end

  def test_redirects_to_the_location_of_the_sidecar
    @sidecar.answer_json(200, redirect_page("/posts/2"))

    get "/posts/1"

    assert_response 302
    assert_redirected_to "http://www.example.com/posts/2"
  end

  def test_refuses_a_redirect_to_a_different_host
    ["https://evil.example/x", "//evil.example/x"].each do |location|
      @sidecar.answer_json(200, redirect_page(location))

      assert_raises(ActionController::Redirecting::UnsafeRedirectError) { get "/posts/1" }
    end
  end

  def test_keeps_the_status_of_the_sidecar
    state = { "url" => "/posts/1", "props" => PROPS }
    @sidecar.answer_json(200, PAGE.merge("status" => 404, "head" => "", "body" => "", "state" => state))

    get "/posts/1"

    assert_response 404
    assert_includes response.body, "<body>#{Veneer.state_tag(state)}</body>"
  end

  def test_the_status_argument_sets_the_status
    @sidecar.answer_json(200, PAGE)

    get "/form"

    assert_response 422
    assert_includes response.body, "<main><h1>From Rails</h1></main>"
  end

  def test_renders_a_page_for_the_browser_when_the_sidecar_is_down
    @sidecar.stop

    get "/posts/1?tab=comments"

    assert_response 200
    assert_equal "text/html", response.media_type
    assert_includes response.body, "<body>#{STATE_TAG}</body>"
    refute_includes response.body, "<title>"
    assert_match(/veneer: the sidecar is not available .*The page renders in the browser only/,
                 VeneerTestApp::LOG.string)
  end

  def test_renders_a_page_for_the_browser_when_the_sidecar_answers_500
    @sidecar.answer_json(500, { "error" => "the render failed" })

    get "/posts/1?tab=comments"

    assert_response 200
    assert_includes response.body, "<body>#{STATE_TAG}</body>"
  end

  def test_the_page_for_the_browser_keeps_the_status_argument
    @sidecar.stop

    get "/form"

    assert_response 422
  end

  def test_raises_when_the_sidecar_is_down_and_the_fallback_is_off
    @sidecar.stop
    Veneer.config.fallback = false

    assert_raises(Veneer::Unavailable) { get "/posts/1" }
  end

  def test_raises_a_render_error_on_400
    @sidecar.answer_json(400, { "error" => "props must be an object" })

    error = assert_raises(Veneer::RenderError) { get "/posts/1" }

    assert_equal "props must be an object", error.message
  end

  TOKEN = "rails-test-token-0123456789abcdef0123"

  def test_sends_the_token_of_the_configuration
    Veneer.config.token = TOKEN
    @sidecar.answer_json(200, PAGE)

    get "/posts/1?tab=comments"

    assert_response 200
    assert_equal "Bearer #{TOKEN}", @sidecar.requests.last.headers["authorization"]
  end

  def test_raises_a_render_error_on_401_and_does_not_fall_back
    @sidecar.answer_json(401, { "error" => "unauthorized" })

    error = assert_raises(Veneer::RenderError) { get "/posts/1" }

    assert_equal 401, error.status
    assert_equal "the sidecar answered 401: the client has no token. Give the client the token of the sidecar.",
                 error.message
  end

  def test_the_warning_of_the_fallback_does_not_have_the_token
    Veneer.config.token = TOKEN
    @sidecar.stop

    get "/posts/1?tab=comments"

    assert_response 200
    assert_match(/veneer: the sidecar is not available/, VeneerTestApp::LOG.string)
    refute_includes VeneerTestApp::LOG.string, TOKEN
  end

  def test_an_app_layout_uses_the_helpers
    @sidecar.answer_json(200, PAGE)

    get "/custom"

    head = '<head><title>From Rails</title><script type="module" src="/assets/app.js"></script></head>'
    body = %(<body><div id="app"><main><h1>From Rails</h1></main></div>#{STATE_TAG}</body>)
    assert_includes response.body, head
    assert_includes response.body, body
  end

  def test_the_layout_of_the_configuration
    @sidecar.answer_json(200, PAGE)
    Veneer.config.layout = "custom"

    get "/posts/1"

    assert_includes response.body, '<div id="app"><main><h1>From Rails</h1></main></div>'
  end

  def test_no_layout
    @sidecar.answer_json(200, PAGE)

    get "/bare"

    assert_equal "<main><h1>From Rails</h1></main>#{STATE_TAG}", response.body
  end

  def test_renders_html_for_a_request_that_asks_for_json
    @sidecar.answer_json(200, PAGE)

    get "/posts/1", headers: { "Accept" => "application/json" }

    assert_response 200
    assert_equal "text/html", response.media_type
  end

  def test_render_veneer_is_not_an_action
    refute_includes PostsController.action_methods, "render_veneer"
  end

  def test_the_state_tag_is_html_safe
    assert_predicate Veneer.state_tag({ url: "/", props: {} }), :html_safe?
  end

  private

  def redirect_page(location)
    PAGE.merge("status" => 302, "body" => "", "headers" => { "location" => location })
  end
end

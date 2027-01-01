# frozen_string_literal: true

require "test_helper"
require_relative "../support/rails_app"

# The view helper veneer_island, in the views of the small Rails app, with the fake sidecar.
class IslandHelperTest < ActionDispatch::IntegrationTest
  include Veneer::ResetConfiguration

  PROPS = { "post" => { "title" => "From Rails", "tags" => %w[a b] } }.freeze

  PROPS_SCRIPT = '<script type="application/json" data-veneer-props>' \
                 '{"post":{"title":"From Rails","tags":["a","b"]}}</script>'

  # The markup that the sidecar sends.
  HTML = "<div data-veneer-island=\"PostCard\">#{PROPS_SCRIPT}" \
         "<div data-veneer-root><article><h1>From Rails</h1></article></div></div>".freeze

  # The markup of the fallback: the same props, and an empty body.
  FALLBACK = %(<div data-veneer-island="PostCard">#{PROPS_SCRIPT}<div data-veneer-root></div></div>).freeze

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

  def test_writes_the_markup_of_the_sidecar_into_the_view
    @sidecar.answer_json(200, { "status" => 200, "html" => HTML })

    get "/islands/show"

    assert_response 200
    assert_equal "<main>#{HTML}</main>\n", response.body
  end

  def test_the_helper_is_in_a_view_of_a_controller_with_no_veneer_rendering
    refute_includes IslandsController.ancestors, Veneer::Rendering
    assert_includes ActionView::Base.ancestors, Veneer::IslandHelper
  end

  def test_sends_the_name_the_props_and_the_forwarded_headers
    @sidecar.answer_json(200, { "status" => 200, "html" => HTML })

    get "/islands/show",
        headers: { "Accept-Language" => "fr-CA", "Cookie" => "session=secret", "Authorization" => "Bearer x" }

    request = @sidecar.requests.last
    assert_equal "/island", request.path
    assert_equal({ "name" => "PostCard", "props" => PROPS, "headers" => { "accept-language" => "fr-CA" } },
                 request.json)
  end

  def test_sends_the_headers_of_the_configuration
    @sidecar.answer_json(200, { "status" => 200, "html" => HTML })
    Veneer.config.forward_headers = ["X-Request-Id"]

    get "/islands/show", headers: { "Accept-Language" => "fr-CA", "X-Request-Id" => "abc" }

    assert_equal({ "x-request-id" => "abc" }, @sidecar.requests.last.json["headers"])
  end

  def test_converts_the_props_with_as_json
    @sidecar.answer_json(200, { "status" => 200, "html" => HTML })

    get "/islands/presented"

    assert_equal({ "post" => { "title" => "Shown", "presented" => true } }, @sidecar.requests.last.json["props"])
  end

  def test_raises_a_render_error_on_400
    @sidecar.answer_json(400, { "error" => "props must be an object" })

    error = assert_raises(ActionView::Template::Error) { get "/islands/show" }

    assert_instance_of Veneer::RenderError, error.cause
    assert_equal "props must be an object", error.cause.message
  end

  def test_raises_a_render_error_for_an_unknown_island
    @sidecar.answer_json(404, { "error" => "no island Nope" })

    error = assert_raises(ActionView::Template::Error) { get "/islands/unknown" }

    assert_instance_of Veneer::RenderError, error.cause
    assert_equal "no island Nope", error.cause.message
    assert_equal 404, error.cause.status
  end

  def test_the_fallback_when_the_sidecar_answers_500
    @sidecar.answer_json(500, { "error" => "the render failed" })

    get "/islands/show"

    assert_response 200
    assert_equal "<main>#{FALLBACK}</main>\n", response.body
    assert_fallback_warning
  end

  def test_the_fallback_when_the_sidecar_is_down
    @sidecar.stop

    get "/islands/show"

    assert_response 200
    assert_equal "<main>#{FALLBACK}</main>\n", response.body
    assert_fallback_warning
  end

  def test_the_fallback_on_a_timeout
    Veneer.config.timeout = 0.2
    @sidecar.answer do
      sleep 2
      [200, { "content-type" => "application/json" }, JSON.generate({ "status" => 200, "html" => HTML })]
    end

    get "/islands/show"

    assert_response 200
    assert_equal "<main>#{FALLBACK}</main>\n", response.body
    assert_fallback_warning
  end

  def test_raises_unavailable_when_the_fallback_is_off
    @sidecar.stop
    Veneer.config.fallback = false

    error = assert_raises(ActionView::Template::Error) { get "/islands/show" }

    assert_instance_of Veneer::Unavailable, error.cause
  end

  def test_refuses_an_invalid_name_and_sends_no_request
    error = assert_raises(ActionView::Template::Error) { get "/islands/bad_name" }

    assert_instance_of ArgumentError, error.cause
    assert_includes error.cause.message, '"Post Card"'
    assert_empty @sidecar.requests
  end

  def test_refuses_props_that_are_not_a_hash_and_sends_no_request
    error = assert_raises(ActionView::Template::Error) { get "/islands/bad_props" }

    assert_instance_of ArgumentError, error.cause
    assert_equal "veneer_island: props must be a Hash", error.cause.message
    assert_empty @sidecar.requests
  end

  private

  def assert_fallback_warning
    assert_match(/veneer: the sidecar is not available .*The island PostCard renders in the browser only/,
                 VeneerTestApp::LOG.string)
  end
end

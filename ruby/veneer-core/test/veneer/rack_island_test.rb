# frozen_string_literal: true

require "test_helper"
require "erb"
require "rack"

# Veneer::Rack.island and the template helpers of Veneer::Rack::Helpers, with the fake sidecar.
class RackIslandTest < Minitest::Test
  include Veneer::ResetConfiguration

  PROPS = { "post" => { "title" => "From Rack", "tags" => %w[a b] } }.freeze

  PROPS_SCRIPT = '<script type="application/json" data-veneer-props>' \
                 '{"post":{"title":"From Rack","tags":["a","b"]}}</script>'

  # The markup that the sidecar sends.
  HTML = "<div data-veneer-island=\"PostCard\">#{PROPS_SCRIPT}" \
         "<div data-veneer-root><article><h1>From Rack</h1></article></div></div>".freeze

  # The markup of the fallback: the same props, and an empty body.
  FALLBACK = %(<div data-veneer-island="PostCard">#{PROPS_SCRIPT}<div data-veneer-root></div></div>).freeze

  # A view of a framework that gives the Rack env as #env, as Sinatra and Roda do.
  class EnvView
    include Veneer::Rack::Helpers

    attr_reader :env

    def initialize(env)
      @env = env
      @post = { post: { title: "From Rack", tags: %w[a b] } }
    end

    def render(template) = ERB.new(template).result(binding)
  end

  # A view of a framework that gives the request, as the view context of Hanami does.
  class RequestView
    include Veneer::Rack::Helpers

    attr_reader :request

    def initialize(env) = @request = Rack::Request.new(env)

    def render(template) = ERB.new(template).result(binding)
  end

  # A view with no env and no request.
  class BareView
    include Veneer::Rack::Helpers
  end

  def setup
    @sidecar = FakeSidecar.new
    Veneer.configure do |config|
      config.sidecar_url = @sidecar.url
      config.timeout = 0.5
    end
  end

  def teardown
    @sidecar.stop
    super
  end

  def test_island_gives_the_markup_of_the_sidecar
    @sidecar.answer_json(200, { "status" => 200, "html" => HTML })

    assert_equal HTML, Veneer::Rack.island(env, "PostCard", PROPS)
  end

  def test_island_sends_the_name_the_props_and_the_forwarded_headers
    @sidecar.answer_json(200, { "status" => 200, "html" => HTML })

    Veneer::Rack.island(env("HTTP_ACCEPT_LANGUAGE" => "fr-CA", "HTTP_COOKIE" => "session=secret"),
                        :PostCard, post: { title: "From Rack", tags: %w[a b] })

    assert_equal({ "name" => "PostCard", "props" => PROPS, "headers" => { "accept-language" => "fr-CA" } },
                 @sidecar.requests.last.json)
  end

  def test_island_props_are_empty_by_default
    @sidecar.answer_json(200, { "status" => 200, "html" => HTML })

    Veneer::Rack.island(env, "PostCard")

    assert_equal({}, @sidecar.requests.last.json["props"])
  end

  def test_island_gives_the_fallback_markup_when_the_sidecar_is_down
    @sidecar.stop
    rack_env = env

    assert_equal FALLBACK, Veneer::Rack.island(rack_env, "PostCard", PROPS)
    assert_match(/veneer: the sidecar is not available .*The island PostCard renders in the browser only/,
                 rack_env["rack.errors"].string)
  end

  def test_island_gives_the_fallback_markup_when_the_sidecar_answers_500
    @sidecar.answer_json(500, { "error" => "the render failed" })

    assert_equal FALLBACK, Veneer::Rack.island(env, "PostCard", PROPS)
  end

  def test_island_raises_unavailable_when_the_fallback_is_off
    @sidecar.stop
    Veneer.config.fallback = false

    assert_raises(Veneer::Unavailable) { Veneer::Rack.island(env, "PostCard", PROPS) }
  end

  def test_island_raises_a_render_error_for_an_unknown_island
    @sidecar.answer_json(404, { "error" => "no island Nope" })

    error = assert_raises(Veneer::RenderError) { Veneer::Rack.island(env, "Nope") }

    assert_equal "no island Nope", error.message
    assert_equal 404, error.status
  end

  def test_island_refuses_a_bad_name_or_props_and_sends_no_request
    error = assert_raises(ArgumentError) { Veneer::Rack.island(env, "Post Card") }
    assert_includes error.message, '"Post Card"'

    error = assert_raises(ArgumentError) { Veneer::Rack.island(env, "PostCard", [1, 2]) }
    assert_equal "the props of an island must be a Hash (a JSON object)", error.message

    assert_empty @sidecar.requests
  end

  def test_the_helper_writes_the_island_in_an_erb_template
    @sidecar.answer_json(200, { "status" => 200, "html" => HTML })

    html = EnvView.new(env).render('<main><%= veneer_island "PostCard", @post %></main>')

    assert_equal "<main>#{HTML}</main>", html
  end

  def test_the_helper_reads_the_env_of_the_request_of_the_view
    @sidecar.answer_json(200, { "status" => 200, "html" => HTML })

    html = RequestView.new(env("HTTP_ACCEPT_LANGUAGE" => "en")).render('<%= veneer_island "PostCard" %>')

    assert_equal HTML, html
    assert_equal({ "accept-language" => "en" }, @sidecar.requests.last.json["headers"])
  end

  def test_the_helper_writes_the_fallback_markup_in_a_template
    @sidecar.stop

    html = EnvView.new(env).render('<main><%= veneer_island "PostCard", @post %></main>')

    assert_equal "<main>#{FALLBACK}</main>", html
  end

  def test_render_veneer_gives_the_rack_response_of_the_page
    page = {
      "status" => 200, "head" => "<title>From Rack</title>", "body" => "<main></main>", "headers" => {},
      "state" => { "url" => "/posts/1", "props" => PROPS }
    }
    @sidecar.answer_json(200, page)
    app = Rack::Lint.new(->(rack_env) { EnvView.new(rack_env).render_veneer(props: PROPS, status: 201) })

    response = Rack::MockRequest.new(app).get("/posts/1")

    assert_equal 201, response.status
    assert_equal Veneer.page_html(Veneer::Result.from_json(page)), response.body
  end

  def test_a_view_needs_an_env_or_a_request
    error = assert_raises(NoMethodError) { BareView.new.veneer_island("PostCard") }

    assert_includes error.message, "Veneer::Rack::Helpers"
    assert_empty @sidecar.requests
  end

  private

  def env(headers = {})
    Rack::MockRequest.env_for("/posts/1", headers)
  end
end

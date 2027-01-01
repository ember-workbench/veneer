# frozen_string_literal: true

require "test_helper"
require "erb"
require "rack"
require_relative "../support/node_sidecar"

# The client and Veneer::Rack with the real render sidecar and a real Ember app in Node.
# Run: bundle exec rake e2e (Node 24 on the PATH, and the packages built).
class SidecarE2E < Minitest::Test
  include Veneer::ResetConfiguration

  BODY = '<main><article><h1>From Rack</h1><ul class="tags"><li>a</li><li>b</li></ul></article></main>'
  PROPS = { "post" => { "title" => "From Rack", "tags" => %w[a b] } }.freeze
  ASSETS = { scripts: ["/assets/app.js"] }.freeze

  # The markup of the PostCard island of the blog app for PROPS.
  ISLAND = '<div data-veneer-island="PostCard"><script type="application/json" data-veneer-props>' \
           '{"post":{"title":"From Rack","tags":["a","b"]}}</script><div data-veneer-root>' \
           '<article class="post-card"><h2>From Rack</h2><ul class="tags"><li>a</li><li>b</li></ul>' \
           "</article></div></div>"

  # A view of the Rack app: an ERB template with the helpers of Veneer::Rack.
  class View
    include Veneer::Rack::Helpers

    attr_reader :env

    def initialize(env) = @env = env

    def render(template) = ERB.new(template).result(binding)
  end

  # A plain Rack app: the Ember pages, and one page of the host with an island.
  APP = lambda do |env|
    case env["PATH_INFO"]
    when "/host/island"
      template = '<main><%= veneer_island "PostCard", post: { title: "From Rack", tags: ["a", "b"] } %></main>'
      html = View.new(env).render(template)
      [200, { "content-type" => "text/html; charset=utf-8" }, [html]]
    when "/host/unknown-island"
      [200, { "content-type" => "text/html; charset=utf-8" }, [View.new(env).render('<%= veneer_island "Nope" %>')]]
    when %r{\A/posts/}
      Veneer::Rack.page(env, props: { post: { title: "From Rack", tags: %w[a b] } })
    else
      Veneer::Rack.page(env)
    end
  end

  def setup
    @sidecar = NodeSidecar.instance
    @client = Veneer::Client.new(sidecar_url: @sidecar.url, timeout: 10)
    Veneer.configure do |config|
      config.sidecar_url = @sidecar.url
      config.timeout = 10
      config.assets = ASSETS
    end
  end

  def test_the_sidecar_is_healthy
    assert_predicate @client, :healthy?
  end

  def test_renders_a_post_with_the_props_of_the_host
    result = @client.render(url: "/posts/3", headers: {}, props: { post: { title: "From Rack", tags: %w[a b] } })

    assert_equal 200, result.status
    assert_equal BODY, result.body
    assert_equal({}, result.headers)
    assert_equal({ "url" => "/posts/3", "props" => PROPS }, result.state)
  end

  def test_a_url_of_a_different_host_is_a_render_error
    error = assert_raises(Veneer::RenderError) { @client.render(url: "//evil.example/posts/1") }

    assert_equal 400, error.status
    assert_equal 'url must be a path on this site, for example "/posts/1"', error.message
  end

  def test_a_rack_app_renders_the_ember_page
    response = get("/posts/3", { "HTTP_ACCEPT_LANGUAGE" => "en" })

    assert_equal 200, response.status
    assert_equal "text/html; charset=utf-8", response.headers["content-type"]
    page = Veneer::Result.new(status: 200, head: "", body: BODY, headers: {},
                              state: { "url" => "/posts/3", "props" => PROPS })
    assert_equal Veneer.page_html(page, assets: ASSETS), response.body
    assert_includes response.body, "<body>#{BODY}#{Veneer.state_tag({ "url" => "/posts/3", "props" => PROPS })}</body>"
  end

  # The real sidecar accepts the form state of the veneer-form cookie in the render request.
  def test_a_rack_app_with_the_cookie_of_a_form_post_that_failed
    form = { "name" => "create-comment", "error" => { "kind" => "invalid", "fields" => { "body" => ["is required"] } },
             "values" => { "body" => "" } }
    cookie = Veneer::Form.cookie(form, secure: false).split(";").first

    response = get("/posts/3", { "HTTP_COOKIE" => cookie })

    assert_equal 200, response.status
    assert_includes response.body,
                    "<body>#{BODY}#{Veneer.state_tag({ "url" => "/posts/3", "props" => PROPS, "form" => form })}</body>"
    assert_equal Veneer::Form::COOKIE_DELETE, response.headers["set-cookie"]
  end

  def test_a_rack_app_gives_404_for_a_url_that_no_route_has
    response = get("/nothing/here?a=1")

    assert_equal 404, response.status
    assert_includes response.body, "<body>#{Veneer.state_tag({ "url" => "/nothing/here?a=1", "props" => {} })}</body>"
  end

  def test_a_rack_app_renders_the_page_for_the_browser_when_the_render_fails
    response = get("/broken")

    assert_equal 200, response.status
    assert_includes response.body, "<body>#{Veneer.state_tag({ "url" => "/broken", "props" => {} })}</body>"
    assert_match(/veneer: the sidecar is not available \(the sidecar answered 500/, response.errors)
  end

  def test_renders_the_post_card_island
    html = @client.island(name: "PostCard", props: { post: { title: "From Rack", tags: %w[a b] } })

    assert_equal ISLAND, html
  end

  def test_the_island_has_the_bytes_of_island_markup
    body = '<article class="post-card"><h2>From Rack</h2><ul class="tags"><li>a</li><li>b</li></ul></article>'

    assert_equal Veneer.island_markup("PostCard", PROPS, body), Veneer::Rack.island(env_for("/"), "PostCard", PROPS)
  end

  def test_an_erb_template_of_the_rack_app_renders_the_island
    response = get("/host/island", { "HTTP_ACCEPT_LANGUAGE" => "en" })

    assert_equal 200, response.status
    assert_equal "<main>#{ISLAND}</main>", response.body
  end

  def test_an_unknown_island_is_a_render_error
    error = assert_raises(Veneer::RenderError) { get("/host/unknown-island") }

    assert_equal 404, error.status
    assert_equal "no island Nope", error.message
  end

  NO_TOKEN = "the sidecar answered 401: the client has no token. Give the client the token of the sidecar."
  BAD_TOKEN = "the sidecar answered 401: the token of the client is incorrect. " \
              "Give the client the token of the sidecar."

  def test_a_client_with_the_token_renders_with_a_sidecar_that_needs_it
    client = Veneer::Client.new(sidecar_url: NodeSidecar.with_token.url, timeout: 10, token: NodeSidecar::TOKEN)

    assert_equal BODY, client.render(url: "/posts/3", props: PROPS).body
    assert_equal ISLAND, client.island(name: "PostCard", props: PROPS)
  end

  def test_a_client_with_no_token_or_a_bad_token_gets_a_render_error_401
    [[nil, NO_TOKEN], ["a-wrong-rack-token-0123456789abcdef", BAD_TOKEN]].each do |token, message|
      client = Veneer::Client.new(sidecar_url: NodeSidecar.with_token.url, timeout: 10, token:)

      [-> { client.render(url: "/posts/3") }, -> { client.island(name: "PostCard", props: PROPS) }].each do |call|
        error = assert_raises(Veneer::RenderError, &call)

        assert_equal 401, error.status
        assert_equal message, error.message
      end
    end
  end

  def test_a_rack_app_with_the_token_of_the_configuration_renders_the_page_and_the_island
    Veneer.configure do |config|
      config.sidecar_url = NodeSidecar.with_token.url
      config.token = NodeSidecar::TOKEN
    end

    assert_includes get("/posts/3").body, "<body>#{BODY}"
    assert_equal "<main>#{ISLAND}</main>", get("/host/island").body
  end

  def test_a_rack_app_with_no_token_raises_the_render_error_and_does_not_fall_back
    Veneer.configure do |config|
      config.sidecar_url = NodeSidecar.with_token.url
      config.token = nil
    end

    error = assert_raises(Veneer::RenderError) { get("/posts/3") }

    assert_equal NO_TOKEN, error.message
  end

  private

  def get(path, env = {})
    Rack::MockRequest.new(Rack::Lint.new(APP)).get(path, env)
  end

  def env_for(path) = Rack::MockRequest.env_for(path)
end

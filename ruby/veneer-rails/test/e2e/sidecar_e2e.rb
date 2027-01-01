# frozen_string_literal: true

require "test_helper"
require_relative "../support/node_sidecar"
require_relative "../support/rails_app"

# The client and the Rails concern with the real render sidecar and a real Ember app in Node.
# Run: bundle exec rake e2e (Node 24 on the PATH, and the packages built).
class SidecarE2E < ActionDispatch::IntegrationTest
  include Veneer::ResetConfiguration

  BODY = '<main><article><h1>From Rails</h1><ul class="tags"><li>a</li><li>b</li></ul></article></main>'
  PROPS = { "post" => { "title" => "From Rails", "tags" => %w[a b] } }.freeze

  # The markup of the PostCard island of the blog app for PROPS.
  ISLAND = '<div data-veneer-island="PostCard"><script type="application/json" data-veneer-props>' \
           '{"post":{"title":"From Rails","tags":["a","b"]}}</script><div data-veneer-root>' \
           '<article class="post-card"><h2>From Rails</h2><ul class="tags"><li>a</li><li>b</li></ul>' \
           "</article></div></div>"

  def setup
    @sidecar = NodeSidecar.instance
    @client = Veneer::Client.new(sidecar_url: @sidecar.url, timeout: 10)
    Veneer.configure do |config|
      config.sidecar_url = @sidecar.url
      config.timeout = 10
    end
  end

  def test_the_sidecar_is_healthy
    assert_predicate @client, :healthy?
  end

  def test_renders_a_post_with_the_props_of_rails
    props = { post: { title: "From Rails", tags: %w[a b] } }
    result = @client.render(url: "/posts/3", headers: {}, props:)

    assert_equal 200, result.status
    assert_equal BODY, result.body
    assert_equal({}, result.headers)
    assert_equal({ "url" => "/posts/3", "props" => PROPS }, result.state)
  end

  def test_gives_404_for_a_url_that_no_route_has
    result = @client.render(url: "/nothing/here")

    assert_equal 404, result.status
    assert_equal "", result.body
  end

  def test_a_url_of_a_different_host_is_a_render_error
    error = assert_raises(Veneer::RenderError) { @client.render(url: "//evil.example/posts/1") }

    assert_equal 400, error.status
    assert_equal 'url must be a path on this site, for example "/posts/1"', error.message
  end

  def test_renders_the_post_card_island
    html = @client.island(name: "PostCard", props: { post: { title: "From Rails", tags: %w[a b] } })

    assert_equal ISLAND, html
  end

  def test_the_island_has_the_bytes_of_island_markup
    body = '<article class="post-card"><h2>From Rails</h2><ul class="tags"><li>a</li><li>b</li></ul></article>'

    assert_equal Veneer.island_markup("PostCard", PROPS, body), @client.island(name: "PostCard", props: PROPS)
  end

  def test_an_unknown_island_is_a_render_error
    error = assert_raises(Veneer::RenderError) { @client.island(name: "Nope") }

    assert_equal 404, error.status
    assert_equal "no island Nope", error.message
  end

  def test_a_rails_view_renders_the_island
    get "/islands/show", headers: { "Accept-Language" => "en" }

    assert_response 200
    assert_equal "<main>#{ISLAND}</main>\n", response.body
  end

  def test_a_rails_view_with_an_unknown_island_raises_a_render_error
    error = assert_raises(ActionView::Template::Error) { get "/islands/unknown" }

    assert_instance_of Veneer::RenderError, error.cause
    assert_equal "no island Nope", error.cause.message
  end

  def test_a_rails_action_renders_the_ember_page
    get "/posts/3", headers: { "Accept-Language" => "en" }

    assert_response 200
    state = Veneer.state_tag({ "url" => "/posts/3", "props" => PROPS })
    assert_includes response.body, "<body>#{BODY}#{state}</body>"
  end

  # With forgery protection, the real sidecar accepts the CSRF field and the form state in the
  # render request, and the state has csrf, csrfField and form after the props.
  def test_a_rails_action_with_forgery_protection_and_the_cookie_of_a_form_post_that_failed
    forgery = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
    form = { "name" => "create-comment", "error" => { "kind" => "failed" }, "values" => { "body" => "x" } }

    get "/posts/3", headers: { "Cookie" => Veneer::Form.cookie(form, secure: false).split(";").first }

    assert_response 200
    state = JSON.parse(response.body[%r{<script type="application/json" id="veneer-state">(.*?)</script>}, 1])
    assert_equal %w[url props csrf csrfField form], state.keys
    assert_equal ["authenticity_token", form], state.values_at("csrfField", "form")
    assert_includes response.body, "<body>#{BODY}"
  ensure
    ActionController::Base.allow_forgery_protection = forgery
  end

  def test_a_rails_action_and_view_with_the_token_of_the_configuration_render
    Veneer.configure do |config|
      config.sidecar_url = NodeSidecar.with_token.url
      config.token = NodeSidecar::TOKEN
    end

    get "/posts/3", headers: { "Accept-Language" => "en" }

    assert_response 200
    assert_includes response.body, "<body>#{BODY}#{Veneer.state_tag({ "url" => "/posts/3", "props" => PROPS })}</body>"
    get "/islands/show", headers: { "Accept-Language" => "en" }

    assert_equal "<main>#{ISLAND}</main>\n", response.body
  end

  def test_a_rails_action_with_no_token_or_a_bad_token_raises_a_render_error_401
    [
      [nil, "the client has no token"],
      ["a-wrong-rails-token-0123456789abcdef", "the token of the client is incorrect"]
    ].each do |token, cause|
      Veneer.configure do |config|
        config.sidecar_url = NodeSidecar.with_token.url
        config.token = token
      end

      error = assert_raises(Veneer::RenderError) { get "/posts/3" }

      assert_equal 401, error.status
      assert_equal "the sidecar answered 401: #{cause}. Give the client the token of the sidecar.", error.message
    end
  end
end

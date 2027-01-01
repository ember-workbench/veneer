# frozen_string_literal: true

require "test_helper"
require "rack"
require_relative "../support/rails_app"

# The props-only answer of render_veneer: each case of props-answers.json of @veneer-ts/ssr,
# through the full Rails app (Rack::MockRequest on Rails.application). PropsController in
# rails_app.rb gives the props, the status and the CSRF token of each "answers" case.
class PropsTest < Minitest::Test
  include Veneer::ResetConfiguration

  FIXTURE = FunctionFixtures.json("props-answers.json")

  PAGE = {
    "status" => 200, "head" => "", "body" => "<main></main>", "headers" => {},
    "state" => { "url" => "/posts/1", "props" => {} }
  }.freeze

  def setup
    @sidecar = FakeSidecar.new
    @sidecar.answer_json(200, PAGE)
    Veneer.configure do |config|
      config.sidecar_url = @sidecar.url
      config.timeout = 0.5
    end
  end

  def teardown
    @sidecar.stop
    super
  end

  # Rails adds the charset to the content type: "application/json; charset=utf-8". The
  # function answers of functions_test.rb have the same content type.
  def assert_props_headers(headers)
    assert_match %r{\Aapplication/json(;|\z)}, headers["content-type"]
    assert_equal "no-store", headers["cache-control"]
    assert_includes vary(headers), "Accept"
  end

  # The names of the Vary header. Rails adds "Accept, X-Requested-With" to each answer of an
  # action when the format comes from the Accept header (_set_vary_header in
  # actionpack-8.1.4.1/lib/action_controller/metal/rendering.rb), so the header is not only
  # "Accept".
  def vary(headers)
    headers["vary"].to_s.split(",").map(&:strip)
  end

  FIXTURE.fetch("accept").each_with_index do |entry, index|
    define_method("test_accept_case_#{index}_#{entry["accept"].inspect}") do
      env = entry.key?("accept") ? { "HTTP_ACCEPT" => entry.fetch("accept") } : {}
      response = Rack::MockRequest.new(Rails.application).get("http://app.test/posts/1", env)

      assert_equal 200, response.status
      if entry.fetch("props")
        assert_props_headers(response.headers)
        assert_equal '{"url":"/posts/1","props":{"post":{"title":"From Rails","tags":["a","b"]}}}', response.body
        assert_empty @sidecar.requests
      else
        assert_match %r{\Atext/html(;|\z)}, response.headers["content-type"]
        assert_includes vary(response.headers), "Accept"
        assert_equal 1, @sidecar.requests.size
      end
    end
  end

  # A case with a form state sends the veneer-form cookie of the form, and the answer deletes it.
  FIXTURE.fetch("answers").each_with_index do |entry, index|
    define_method("test_answer_#{entry.fetch("name")}") do
      form = entry.fetch("state")["form"]
      env = { "HTTP_ACCEPT" => FIXTURE.fetch("mediaType"), "HTTP_X_PROPS_CASE" => index.to_s }
      env["HTTP_COOKIE"] = "veneer-form=#{[JSON.generate(form)].pack("m0").tr("+/", "-_").delete("=")}" if form
      response = Rack::MockRequest.new(Rails.application).get("http://app.test#{entry.fetch("state").fetch("url")}", env)

      assert_equal entry.fetch("status"), response.status
      assert_equal entry.fetch("body").b, response.body.b
      assert_props_headers(response.headers)
      assert_empty @sidecar.requests
      cookies = Array(response.headers["set-cookie"]).flat_map { |value| value.split("\n") }
      assert_equal(form ? [FunctionFixtures.json("form-calls.json").fetch("deleteCookie")] : [], cookies.grep(/\Aveneer-form=/))
    end
  end

  def test_the_html_page_adds_accept_to_the_vary_header_of_the_sidecar
    @sidecar.answer_json(200, PAGE.merge("headers" => { "vary" => "Accept-Language" }))

    response = Rack::MockRequest.new(Rails.application).get("http://app.test/posts/1")

    assert_equal %w[Accept-Language Accept], vary(response.headers).first(2)
  end

  # Rails adds Accept to Vary only when the format comes from the Accept header
  # (_set_vary_header in actionpack-8.1.4.1/lib/action_controller/metal/rendering.rb): a URL with
  # a format (.html) has no format of the Accept header. The same URL with no Accept header that
  # asks for the props gives the HTML page, so the page must have Vary: Accept itself.
  def test_the_html_page_of_a_url_with_a_format_has_vary_accept
    @sidecar.answer_json(200, PAGE.merge("headers" => { "vary" => "Accept-Language" }))

    response = Rack::MockRequest.new(Rails.application).get("http://app.test/posts/1.html")

    assert_equal 200, response.status
    assert_equal %w[Accept-Language Accept], vary(response.headers)
  end

  # A path that starts with // or /\ is not a path on this site (Veneer.site_path?): 404, with no
  # props answer and no request to the sidecar, as Veneer::Rack.page does. The catch-all route of
  # the test app takes the path.
  ["//evil.example/posts/1", "/\\evil.example/posts/1"].each do |path|
    { "page" => {}, "props" => { "HTTP_ACCEPT" => FIXTURE.fetch("mediaType") } }.each do |kind, env|
      define_method("test_the_#{kind}_of_#{path.inspect}_is_not_found") do
        env = Rack::MockRequest.env_for("http://app.test/", env.merge("HTTP_X_CATCH_ALL" => "1"))
        env["PATH_INFO"] = path

        status, _headers, body = Rails.application.call(env)
        text = +""
        body.each { |part| text << part }

        assert_equal 404, status
        refute_includes text, "From Rails"
        assert_empty @sidecar.requests
      end
    end
  end
end

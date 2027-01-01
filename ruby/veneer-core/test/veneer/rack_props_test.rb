# frozen_string_literal: true

require "test_helper"
require "rack"
require_relative "../support/function_fixtures"

# The props-only answer of Veneer::Rack.page: each case of props-answers.json of @veneer-ts/ssr,
# through Rack::Lint and Rack::MockRequest. A Rack host has no CSRF token, so it runs the
# "answers" cases with no csrf.
class RackPropsTest < Minitest::Test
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

  FIXTURE.fetch("accept").each_with_index do |entry, index|
    define_method("test_accept_case_#{index}_#{entry["accept"].inspect}") do
      env = entry.key?("accept") ? { "HTTP_ACCEPT" => entry.fetch("accept") } : {}
      response = get("/posts/1", env, props: {})

      if entry.fetch("props")
        assert_equal FIXTURE.fetch("headers"), response.headers.to_h
        assert_equal '{"url":"/posts/1","props":{}}', response.body
        assert_empty @sidecar.requests
      else
        assert_equal "text/html; charset=utf-8", response.headers["content-type"]
        assert_equal "Accept", response.headers["vary"]
        assert_equal 1, @sidecar.requests.size
      end
    end
  end

  FIXTURE.fetch("answers").reject { |entry| entry.fetch("state").key?("csrf") }.each do |entry|
    define_method("test_answer_#{entry.fetch("name")}") do
      state = entry.fetch("state")
      status = entry.fetch("status") == 200 ? nil : entry.fetch("status")
      response = get(state.fetch("url"), { "HTTP_ACCEPT" => FIXTURE.fetch("mediaType") },
                     props: state.fetch("props"), status:)

      assert_equal entry.fetch("status"), response.status
      assert_equal entry.fetch("body").b, response.body.b
      assert_equal FIXTURE.fetch("headers"), response.headers.to_h
      assert_empty @sidecar.requests
    end
  end

  # The case with a form state: a Rack host has no CSRF token, so the state has no csrf and no
  # csrfField. The request has the veneer-form cookie of the form, and the answer deletes it.
  FIXTURE.fetch("answers").select { |entry| entry.fetch("state").key?("form") }.each do |entry|
    define_method("test_answer_with_the_cookie_#{entry.fetch("name")}") do
      state = entry.fetch("state")
      cookie = "veneer-form=#{[JSON.generate(state.fetch("form"))].pack("m0").tr("+/", "-_").delete("=")}"
      response = get(state.fetch("url"), { "HTTP_ACCEPT" => FIXTURE.fetch("mediaType"), "HTTP_COOKIE" => cookie },
                     props: state.fetch("props"))
      csrf = %(,"csrf":#{JSON.generate(state.fetch("csrf"))},"csrfField":#{JSON.generate(state.fetch("csrfField"))})

      assert_equal entry.fetch("status"), response.status
      assert_equal entry.fetch("body").sub(csrf, "").b, response.body.b
      assert_equal FIXTURE.fetch("headers").merge("set-cookie" => Veneer::Form::COOKIE_DELETE), response.headers.to_h
    end
  end

  PAGE_CASES = FunctionFixtures.json("page-html.json")

  # A page render with the cookie: the render request has the form, the document is the
  # page-html.json case with the form in the state, and the answer deletes the cookie.
  def test_a_page_with_the_cookie_of_a_form_post_that_failed
    entry = PAGE_CASES.find { |item| item.fetch("page").fetch("state").key?("form") }
    page = entry.fetch("page")
    form = page.fetch("state").fetch("form")
    @sidecar.answer_json(200, PAGE.merge("head" => page.fetch("head"), "body" => page.fetch("body")))
    cookie = "theme=dark; #{Veneer::Form.cookie(form, secure: false).split(";").first}"

    response = get("/posts/1", { "HTTP_COOKIE" => cookie }, props: {})

    assert_equal form, @sidecar.requests.last.json.fetch("form")
    refute @sidecar.requests.last.json.key?("csrf")
    assert_equal entry.fetch("html"), response.body
    assert_equal Veneer::Form::COOKIE_DELETE, response.headers["set-cookie"]
  end

  def test_a_bad_cookie_is_deleted_and_the_state_has_no_form
    response = get("/posts/1", { "HTTP_COOKIE" => "veneer-form=bad" }, props: {})

    refute @sidecar.requests.last.json.key?("form")
    refute_includes response.body, '"form"'
    assert_equal Veneer::Form::COOKIE_DELETE, response.headers["set-cookie"]
  end

  # On HTTPS the page reads only __Host-veneer-form, and deletes it with Secure.
  def test_a_page_on_https_reads_the_host_cookie
    form = PAGE_CASES.find { |item| item.fetch("page").fetch("state").key?("form") }.fetch("page").fetch("state").fetch("form")
    cookie = Veneer::Form.cookie(form, secure: true).split(";").first

    response = get("https://app.test/posts/1", { "HTTP_COOKIE" => cookie }, props: {})

    assert_equal form, @sidecar.requests.last.json.fetch("form")
    assert_equal Veneer::Form::SECURE_COOKIE_DELETE, response.headers["set-cookie"]
  end

  def test_a_page_on_https_ignores_a_plain_cookie
    form = PAGE_CASES.find { |item| item.fetch("page").fetch("state").key?("form") }.fetch("page").fetch("state").fetch("form")
    cookie = Veneer::Form.cookie(form, secure: false).split(";").first

    response = get("https://app.test/posts/1", { "HTTP_COOKIE" => cookie }, props: {})

    refute @sidecar.requests.last.json.key?("form")
    assert_nil response.headers["set-cookie"]
  end

  def test_a_page_on_http_ignores_the_host_cookie
    form = PAGE_CASES.find { |item| item.fetch("page").fetch("state").key?("form") }.fetch("page").fetch("state").fetch("form")
    cookie = Veneer::Form.cookie(form, secure: true).split(";").first

    response = get("/posts/1", { "HTTP_COOKIE" => cookie, "HTTP_ACCEPT" => FIXTURE.fetch("mediaType") }, props: {})

    refute_includes response.body, '"form"'
    assert_nil response.headers["set-cookie"]
  end

  def test_a_page_with_no_cookie_sends_no_form_and_sets_no_cookie
    response = get("/posts/1", {}, props: {})

    assert_equal %w[headers props url], @sidecar.requests.last.json.keys.sort
    assert_nil response.headers["set-cookie"]
  end

  def test_a_head_request_for_the_props_gets_no_body
    response = Rack::MockRequest.new(Rack::Lint.new(app(props: {}))).request(
      "HEAD", "/posts/1", { "HTTP_ACCEPT" => FIXTURE.fetch("mediaType") }
    )

    assert_equal 200, response.status
    assert_equal "", response.body
    assert_empty @sidecar.requests
  end

  def test_the_html_page_adds_accept_to_the_vary_header_of_the_sidecar
    @sidecar.answer_json(200, PAGE.merge("headers" => { "vary" => "Accept-Language" }))

    assert_equal "Accept-Language, Accept", get("/posts/1", {}, props: {}).headers["vary"]
  end

  private

  def app(**options)
    ->(env) { Veneer::Rack.page(env, **options) }
  end

  def get(path, env, **)
    Rack::MockRequest.new(Rack::Lint.new(app(**))).get(path, env)
  end
end

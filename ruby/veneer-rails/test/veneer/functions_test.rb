# frozen_string_literal: true

require "test_helper"
require "rack"
require "rake"
require "stringio"
require "tmpdir"
require_relative "../support/rails_app"
require_relative "../../../veneer-core/test/support/function_fixtures"

# veneer_functions in the routes, a csrf host: each case of function-calls.json for the hosts
# "all" and "csrf", through the full Rails app (Rack::MockRequest on Rails.application). The
# CSRF token comes from the state script of a page that render_veneer rendered in the same
# session. The status, the body bytes and the two headers must be the same as in the fixture.
class FunctionsTest < Minitest::Test
  include Veneer::ResetConfiguration

  PAGE = {
    "status" => 200, "head" => "", "body" => "<main></main>", "headers" => {},
    "state" => { "url" => "/posts/1", "props" => {} }
  }.freeze

  def setup
    @forgery = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
    @sidecar = FakeSidecar.new
    Veneer.configure { |config| config.sidecar_url = @sidecar.url }
  end

  def teardown
    @sidecar.stop
    ActionController::Base.allow_forgery_protection = @forgery
    VeneerTestApp::LOG.truncate(0)
    VeneerTestApp::LOG.rewind
    super
  end

  # The session cookie and the CSRF token of the state script of a page.
  def session_and_token
    @sidecar.answer_json(200, PAGE)
    response = Rack::MockRequest.new(Rails.application).get("http://app.test/posts/1")
    token = response.body[%r{,"csrf":"([^"]+)","csrfField":"authenticity_token"\}</script>}, 1]
    assert token, response.body
    [response.headers["set-cookie"].split(";").first, token]
  end

  def call(request, cookie:, token:, scheme: request["secure"] ? "https" : "http")
    env = Rack::MockRequest.env_for("#{scheme}://app.test#{request.fetch("path")}", method: request.fetch("method"),
                                                                                    input: FunctionFixtures.body(request))
    env["HTTP_COOKIE"] = cookie if cookie
    request.fetch("headers").each do |name, value|
      key = name == "content-type" ? "CONTENT_TYPE" : "HTTP_#{name.upcase.tr("-", "_")}"
      env[key] = value == "{csrf}" ? token : value
    end
    status, headers, body = Rails.application.call(env)
    text = +""
    body.each { |part| text << part }
    body.close if body.respond_to?(:close)
    [status, headers, text]
  end

  FunctionFixtures.cases("csrf").each do |entry|
    define_method("test_#{entry.fetch("name")}") do
      cookie, token = session_and_token
      status, headers, body = call(entry.fetch("request"), cookie:, token:)

      response = entry.fetch("response")
      assert_equal response.fetch("status"), status
      assert_equal response.fetch("body").b, body.b
      assert_match %r{\Aapplication/json(;|\z)}, headers["content-type"]
      assert_equal "no-store", headers["cache-control"]
    end
  end

  # With no forgery protection, the controller checks as an origin host: the Origin must be
  # there, and the header Veneer-Function: 1 too. The session has no CSRF token.
  FunctionFixtures.cases("origin").each do |entry|
    define_method("test_no_forgery_protection_#{entry.fetch("name")}") do
      ActionController::Base.allow_forgery_protection = false
      status, headers, body = call(entry.fetch("request"), cookie: nil, token: "no-token")

      response = entry.fetch("response")
      assert_equal response.fetch("status"), status
      assert_equal response.fetch("body").b, body.b
      assert_match %r{\Aapplication/json(;|\z)}, headers["content-type"]
      assert_equal "no-store", headers["cache-control"]
    end
  end

  def test_no_forgery_protection_allows_an_origin_of_the_configuration
    ActionController::Base.allow_forgery_protection = false
    Veneer.configure { |config| config.allowed_origins = ["https://blog.example"] }
    allowed = request("origin" => "https://blog.example", "veneer-function" => "1")

    assert_equal 200, call(allowed, cookie: nil, token: "no-token").first
    assert_equal 403, call(request("origin" => "https://evil.example", "veneer-function" => "1"),
                           cookie: nil, token: "no-token").first
  end

  # The controller calls valid_authenticity_token?(session, token), a private method of
  # ActionController::RequestForgeryProtection. This test fails when the installed actionpack
  # does not have it with these two parameters.
  def test_actionpack_has_valid_authenticity_token_with_two_parameters
    method = ActionController::RequestForgeryProtection.instance_method(:valid_authenticity_token?)

    assert_equal [%i[req session], %i[req encoded_masked_token]], method.parameters
  end

  def request(path: "/_veneer/fn/nothing", **headers)
    { "method" => "POST", "path" => path, "body" => '{"args":{}}',
      "headers" => { "host" => "app.test", "content-type" => "application/json", "x-csrf-token" => "{csrf}" }.merge(headers) }
  end

  def test_the_state_script_has_the_csrf_token_and_the_csrf_field_after_the_props
    _cookie, token = session_and_token
    response = Rack::MockRequest.new(Rails.application).get("http://app.test/posts/1")

    assert_includes response.body, %(<script type="application/json" id="veneer-state">{"url":"/posts/1","props":{},"csrf":")
    assert_includes response.body, %(,"csrfField":"authenticity_token"}</script>)
    refute_nil token
  end

  # The render request has the CSRF field and the token of the state, and the form state of the
  # veneer-form cookie. The state has csrf, csrfField and form after the props, and the answer
  # deletes the cookie.
  def test_a_page_with_the_cookie_of_a_form_post_that_failed
    entry = FormFixtures::FIXTURE.fetch("pageCookie").first
    @sidecar.answer_json(200, PAGE)

    response = Rack::MockRequest.new(Rails.application).get("http://app.test/posts/1", "HTTP_COOKIE" => entry.fetch("cookie"))

    request = @sidecar.requests.last.json
    state = JSON.parse(response.body[%r{<script type="application/json" id="veneer-state">(.*?)</script>}, 1])
    assert_equal %w[url props csrf csrfField form], state.keys
    assert_equal entry.fetch("form"), state.fetch("form")
    assert_equal entry.fetch("form"), request.fetch("form")
    assert_equal({ "field" => "authenticity_token", "token" => state.fetch("csrf") }, request.fetch("csrf"))
    assert_includes cookies_of(response.headers), FormFixtures::FIXTURE.fetch("deleteCookie")
  end

  # On HTTPS the page reads only __Host-veneer-form, and deletes it with Secure.
  def test_a_page_on_https_reads_the_host_cookie
    form = FormFixtures::FIXTURE.fetch("pageCookie").first.fetch("form")
    @sidecar.answer_json(200, PAGE)
    cookie = Veneer::Form.cookie(form, secure: true).split(";").first

    response = Rack::MockRequest.new(Rails.application).get("https://app.test/posts/1", "HTTP_COOKIE" => cookie)

    assert_equal form, @sidecar.requests.last.json.fetch("form")
    assert_includes cookies_of(response.headers), Veneer::Form::SECURE_COOKIE_DELETE
    assert_empty cookies_of(response.headers).grep(/\Aveneer-form=/)
  end

  def test_a_page_on_https_ignores_a_plain_cookie
    @sidecar.answer_json(200, PAGE)
    cookie = FormFixtures::FIXTURE.fetch("pageCookie").first.fetch("cookie")

    response = Rack::MockRequest.new(Rails.application).get("https://app.test/posts/1", "HTTP_COOKIE" => cookie)

    refute @sidecar.requests.last.json.key?("form")
    assert_empty cookies_of(response.headers).grep(/veneer-form=/)
  end

  def test_a_page_on_http_ignores_the_host_cookie
    form = FormFixtures::FIXTURE.fetch("pageCookie").first.fetch("form")
    @sidecar.answer_json(200, PAGE)
    cookie = Veneer::Form.cookie(form, secure: true).split(";").first

    response = Rack::MockRequest.new(Rails.application).get("http://app.test/posts/1", "HTTP_COOKIE" => cookie)

    refute @sidecar.requests.last.json.key?("form")
    assert_empty cookies_of(response.headers).grep(/veneer-form=/)
  end

  def test_a_page_with_no_cookie_sets_no_form_cookie
    @sidecar.answer_json(200, PAGE)

    response = Rack::MockRequest.new(Rails.application).get("http://app.test/posts/1")

    refute @sidecar.requests.last.json.key?("form")
    assert_empty cookies_of(response.headers).grep(/\Aveneer-form=/)
  end

  # Each Set-Cookie value: Rack 3 gives an Array or a String with a newline between the values.
  def cookies_of(headers)
    Array(headers["set-cookie"]).flat_map { |value| value.split("\n") }
  end

  # The form posts of form-calls.json. The fixture field authenticity_token is the default
  # request_forgery_protection_token of Rails, so the test needs no map of the field.
  def assert_form_answer(response, status, headers, body)
    assert_equal response.fetch("status"), status
    assert_equal response.fetch("body").b, body.b
    expected = response.fetch("headers")
    if expected.key?("content-type")
      assert_match %r{\Aapplication/json(;|\z)}, headers["content-type"]
    else
      assert_equal expected.fetch("location"), headers["location"]
    end
    assert_equal "no-store", headers["cache-control"]
    assert_equal [expected["set-cookie"]].compact, cookies_of(headers).grep(/\A(__Host-)?veneer-form=/)
  end

  FormFixtures.cases("csrf").each do |entry|
    define_method("test_form_#{entry.fetch("name")}") do
      cookie, token = session_and_token
      request = FormFixtures.request(entry.fetch("request"), token:, field: "authenticity_token")

      assert_form_answer(entry.fetch("response"), *call(request, cookie:, token:))
    end
  end

  # With no forgery protection, a form post needs the Origin, and not Veneer-Function.
  FormFixtures.cases("origin").each do |entry|
    define_method("test_form_no_forgery_protection_#{entry.fetch("name")}") do
      ActionController::Base.allow_forgery_protection = false
      request = FormFixtures.request(entry.fetch("request"), token: "no-token")

      assert_form_answer(entry.fetch("response"), *call(request, cookie: nil, token: "no-token"))
    end
  end

  def test_the_form_cookie_is_secure_on_https
    ActionController::Base.allow_forgery_protection = false
    request = { "method" => "POST", "path" => "/_veneer/fn/fail", "body" => "_veneer_return=%2Fposts",
                "headers" => { "origin" => "https://app.test", "content-type" => "application/x-www-form-urlencoded" } }

    status, headers, = call(request, cookie: nil, token: "no-token", scheme: "https")

    assert_equal 303, status
    assert_equal "/posts", headers["location"]
    assert_empty cookies_of(headers).grep(/\Aveneer-form=/)
    assert cookies_of(headers).grep(/\A__Host-veneer-form=/).first.end_with?("; HttpOnly; Secure")
  end

  def test_the_state_script_has_no_csrf_token_when_the_app_has_no_forgery_protection
    ActionController::Base.allow_forgery_protection = false
    @sidecar.answer_json(200, PAGE)

    body = Rack::MockRequest.new(Rails.application).get("http://app.test/posts/1").body

    assert_includes body, %({"url":"/posts/1","props":{}}</script>)
  end

  def test_the_log_has_the_exception_and_the_answer_does_not
    cookie, token = session_and_token
    status, _headers, body = call(request(path: "/_veneer/fn/fail"), cookie:, token:)

    assert_equal 500, status
    refute_includes body, "hunter2"
    assert_includes VeneerTestApp::LOG.string,
                    "veneer: the server function fail failed: RuntimeError: secret: the password is hunter2"
  end

  def test_an_origin_of_the_configuration_is_allowed
    Veneer.configure { |config| config.allowed_origins = ["https://blog.example"] }
    cookie, token = session_and_token

    assert_equal 200, call(request("origin" => "https://blog.example"), cookie:, token:).first
  end

  def test_a_bad_json_body_does_not_reach_the_parameter_parser_of_rails
    cookie, token = session_and_token
    bad = request.merge("body" => '{"args":')

    assert_equal [400, '{"ok":false,"error":{"kind":"invalid"}}'], call(bad, cookie:, token:).values_at(0, 2)
  end

  def test_a_name_with_a_format_is_not_a_declared_name
    cookie, token = session_and_token

    assert_equal 404, call(request(path: "/_veneer/fn/nothing.json"), cookie:, token:).first
  end

  def test_the_rake_task_writes_the_manifest_of_the_functions_of_the_routes
    Rake.application = Rake::Application.new
    Rails.application.load_tasks
    Dir.mktmpdir do |dir|
      out = File.join(dir, "app/frontend/server-functions.json")
      ENV["OUT"] = out
      Rake::Task["veneer:functions"].invoke

      assert_equal FunctionFixtures::MANIFEST, File.read(out)
    ensure
      ENV.delete("OUT")
    end
  end

  # In production, Zeitwerk loads the controller of the engine at boot.
  def test_the_controller_loads_with_eager_load
    Rails.application.eager_load!

    assert_equal ApplicationController, Veneer::FunctionsController.superclass
  end
end

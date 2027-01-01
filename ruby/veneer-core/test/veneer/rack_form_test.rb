# frozen_string_literal: true

require "test_helper"
require "rack"
require "stringio"
require_relative "../support/function_fixtures"
require_relative "../support/fixture_functions"

# The form post of Veneer::Rack::Functions, an origin host: each case of form-calls.json for the
# hosts "all" and "origin", through Rack::Lint and Rack::MockRequest. The status, the body bytes
# and the headers must be the same as in the fixture.
class RackFormTest < Minitest::Test
  include Veneer::ResetConfiguration

  NEXT_APP = ->(_env) { [200, { "content-type" => "text/plain" }, ["the app"]] }

  # A Rack env for a request, as RackFunctionsTest.env makes it.
  def rack_env(request)
    scheme = request["secure"] ? "https" : "http"
    env = Rack::MockRequest.env_for("#{scheme}://app.test#{request.fetch("path")}", method: request.fetch("method"),
                                                                                    input: FunctionFixtures.body(request))
    request.fetch("headers").each do |name, value|
      env[name == "content-type" ? "CONTENT_TYPE" : "HTTP_#{name.upcase.tr("-", "_")}"] = value
    end
    env
  end

  def call(env)
    app = Veneer::Rack::Functions.new(NEXT_APP, FixtureFunctions)
    status, headers, body = Rack::Lint.new(app).call(env)
    text = +""
    body.each { |part| text << part }
    body.close if body.respond_to?(:close)
    [status, headers.to_h, text]
  end

  FormFixtures.cases("origin").each do |entry|
    define_method("test_#{entry.fetch("name")}") do
      request = FormFixtures.request(entry.fetch("request"), token: "no-token")
      status, headers, body = call(rack_env(request))

      response = entry.fetch("response")
      assert_equal response.fetch("status"), status
      assert_equal response.fetch("body").b, body.b
      assert_equal response.fetch("headers"), headers
    end
  end

  def form_request(path: "/_veneer/fn/fail")
    { "method" => "POST", "path" => path, "body" => "_veneer_return=%2Fposts",
      "headers" => { "host" => "app.test", "origin" => "https://app.test",
                     "content-type" => "application/x-www-form-urlencoded" } }
  end

  def test_the_cookie_is_secure_on_https
    env = rack_env(form_request)
    env["rack.url_scheme"] = "https"

    status, headers, = call(env)

    assert_equal 303, status
    assert_equal "/posts", headers["location"]
    assert headers["set-cookie"].start_with?("__Host-veneer-form="), headers["set-cookie"]
    assert headers["set-cookie"].end_with?("; HttpOnly; Secure"), headers["set-cookie"]
  end

  def test_a_json_call_still_needs_veneer_function
    request = form_request(path: "/_veneer/fn/nothing")
    request["headers"]["content-type"] = "application/json"
    request["body"] = '{"args":{}}'
    env = rack_env(request)
    env["rack.url_scheme"] = "https"

    assert_equal 403, call(env).first
  end
end

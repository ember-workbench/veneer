# frozen_string_literal: true

require "test_helper"
require "rack"
require "socket"
require "stringio"
require "tmpdir"
require_relative "../support/function_fixtures"
require_relative "../support/fixture_functions"

# Veneer::Rack::Functions with a JS manifest, an origin host: each host case of
# function-forward.json through Rack::Lint, with a fake sidecar on a real port. The status, the
# body bytes, the two headers and the request that the sidecar got must be the same as in the
# fixture. No log line has the token.
class RackForwardTest < Minitest::Test
  include Veneer::ResetConfiguration

  HOST = FunctionFixtures::FORWARD.fetch("host")

  NEXT_APP = ->(_env) { [200, { "content-type" => "text/plain" }, ["the app"]] }

  # A Rack env for a request of the fixture, as RackFunctionsTest.env makes it.
  def env(request, errors: StringIO.new)
    env = Rack::MockRequest.env_for("http://app.test#{request.fetch("path")}", method: request.fetch("method"),
                                                                               input: request.fetch("body"),
                                                                               "rack.errors" => errors)
    request.fetch("headers").each do |name, value|
      env[name == "content-type" ? "CONTENT_TYPE" : "HTTP_#{name.upcase.tr("-", "_")}"] = value
    end
    env
  end

  def setup
    @dir = Dir.mktmpdir
    @sidecar = FakeSidecar.new
    Veneer.configure do |config|
      config.js_functions_manifest = FunctionFixtures.js_manifest_file(@dir)
      config.sidecar_url = @sidecar.url
      config.token = HOST.fetch("token")
      config.function_timeout = HOST.fetch("hostTimeoutMs") / 1000.0
    end
  end

  def teardown
    @sidecar.stop
    FileUtils.remove_entry(@dir)
    super
  end

  # The URL of a port that refuses each connection.
  def closed_url
    server = TCPServer.new("127.0.0.1", 0)
    port = server.addr[1]
    server.close
    "http://127.0.0.1:#{port}"
  end

  def give(answer)
    case answer
    when "refused" then Veneer.config.sidecar_url = closed_url
    when "timeout"
      @sidecar.answer do
        sleep 1
        [200, {}, "{}"]
      end
    when Hash then @sidecar.answer { [answer.fetch("status"), {}, answer.fetch("body")] }
    end
  end

  def call(env, context)
    app = Veneer::Rack::Functions.new(NEXT_APP, FixtureFunctions, context: ->(_env) { context })
    status, headers, body = Rack::Lint.new(app).call(env)
    text = +""
    body.each { |part| text << part }
    body.close if body.respond_to?(:close)
    [status, headers, text]
  end

  HOST.fetch("cases").each do |entry|
    define_method("test_#{entry.fetch("name")}") do
      give(entry["sidecarAnswer"])
      errors = StringIO.new
      status, headers, body = call(env(entry.fetch("request"), errors:), entry.fetch("context"))

      response = entry.fetch("response")
      assert_equal response.fetch("status"), status
      assert_equal response.fetch("body").b, body.b
      assert_equal "application/json", headers["content-type"]
      assert_equal "no-store", headers["cache-control"]

      expected = entry.fetch("sidecarRequest")
      sent = @sidecar.requests
      if expected.nil? || entry["sidecarAnswer"] == "refused"
        assert_empty sent
      else
        assert_equal 1, sent.size
        assert_equal "/function", sent.first.path
        assert_equal expected, sent.first.json
        assert_equal "Bearer #{HOST.fetch("token")}", sent.first.headers["authorization"]
        assert_equal "application/json", sent.first.headers["content-type"]
      end

      passed = entry["sidecarAnswer"].is_a?(Hash) && entry["sidecarAnswer"].values_at("status", "body") == [status, body]
      lines = errors.string.lines.grep(/\Aveneer:/)
      assert_equal(expected.nil? || passed ? 0 : 1, lines.size, errors.string)
      refute_includes errors.string, HOST.fetch("token")
    end
  end

  def request(path: "/_veneer/fn/refresh-js")
    { "method" => "POST", "path" => path, "body" => '{"args":{}}',
      "headers" => { "host" => "app.test", "origin" => "http://app.test",
                     "content-type" => "application/json", "veneer-function" => "1" } }
  end

  def test_the_context_gets_the_rack_env
    @sidecar.answer { [200, {}, '{"ok":true,"value":null,"refresh":true}'] }
    app = Veneer::Rack::Functions.new(NEXT_APP, context: ->(env) { { "path" => env["PATH_INFO"] } })

    Rack::Lint.new(app).call(env(request))

    assert_equal({ "path" => "/_veneer/fn/refresh-js" }, @sidecar.requests.first.json.fetch("context"))
  end

  def test_the_default_context_is_an_empty_object
    @sidecar.answer { [200, {}, '{"ok":true,"value":null,"refresh":true}'] }
    app = Veneer::Rack::Functions.new(NEXT_APP)

    Rack::Lint.new(app).call(env(request))

    assert_equal({}, @sidecar.requests.first.json.fetch("context"))
  end

  def test_a_context_that_is_not_an_object_gives_500_and_sends_no_request
    errors = StringIO.new
    status, _headers, body = call(env(request, errors:), %w[not an object])

    assert_equal [500, '{"ok":false,"error":{"kind":"failed"}}'], [status, body]
    assert_empty @sidecar.requests
    assert_equal ["veneer: the context of the server function refresh-js is not a JSON object (Array)\n"],
                 errors.string.lines
  end

  def test_a_context_callback_that_raises_gives_500_and_one_log_line
    errors = StringIO.new
    app = Veneer::Rack::Functions.new(NEXT_APP, context: ->(_env) { raise "no session" })

    status, = Rack::Lint.new(app).call(env(request, errors:))

    assert_equal 500, status
    assert_equal ["veneer: the server function refresh-js failed: RuntimeError: no session\n"], errors.string.lines
  end

  def test_the_time_limit_is_function_timeout_not_the_render_timeout
    Veneer.config.timeout = 0.05
    Veneer.config.function_timeout = 1
    @sidecar.answer do
      sleep 0.2
      [200, {}, '{"ok":true,"value":null,"refresh":true}']
    end

    status, = call(env(request), {})

    assert_equal 200, status
  end

  # A form post to a JS function: the args come from the form fields, and the answer is a 303.
  def test_a_form_post_to_a_js_function
    @sidecar.answer { [200, {}, '{"ok":true,"value":{"post-id":7,"text":"hi","user":null},"refresh":false}'] }
    form = { "method" => "POST", "path" => "/_veneer/fn/echo-js", "body" => "_veneer_return=%2Fposts&post-id=7&text=hi",
             "headers" => { "host" => "app.test", "origin" => "http://app.test",
                            "content-type" => "application/x-www-form-urlencoded" } }

    status, headers, = call(env(form), {})

    assert_equal [303, "/posts"], [status, headers["location"]]
    assert_equal({ "post-id" => 7, "text" => "hi" }, @sidecar.requests.first.json.fetch("args"))
  end
end

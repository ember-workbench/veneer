# frozen_string_literal: true

require "test_helper"
require "rack"
require "rake"
require "socket"
require "tmpdir"
require_relative "../support/rails_app"
require_relative "../../../veneer-core/test/support/function_fixtures"

# veneer_functions with a JS manifest: each host case of function-forward.json through the full
# Rails app, with a fake sidecar on a real port, as a csrf host (forgery protection) and as an
# origin host (no forgery protection). The status, the body bytes, the two headers and the
# request that the sidecar got must be the same as in the fixture. No log line has the token.
class ForwardTest < Minitest::Test
  include Veneer::ResetConfiguration

  HOST = FunctionFixtures::FORWARD.fetch("host")
  PAGE = {
    "status" => 200, "head" => "", "body" => "<main></main>", "headers" => {},
    "state" => { "url" => "/posts/1", "props" => {} }
  }.freeze

  def setup
    clear_log # a test of a different file can leave lines in it
    @forgery = ActionController::Base.allow_forgery_protection
    @dir = Dir.mktmpdir
    @sidecar = FakeSidecar.new
    @sidecar.answer_json(200, PAGE)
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
    ActionController::Base.allow_forgery_protection = @forgery
    clear_log
    super
  end

  def clear_log
    VeneerTestApp::LOG.truncate(0)
    VeneerTestApp::LOG.rewind
  end

  # The session cookie and the CSRF token of the state script of a page.
  def session_and_token
    response = Rack::MockRequest.new(Rails.application).get("http://app.test/posts/1")
    token = response.body[%r{,"csrf":"([^"]+)","csrfField":"authenticity_token"\}</script>}, 1]
    assert token, response.body
    [response.headers["set-cookie"].split(";").first, token]
  end

  def call(request, cookie: nil, token: nil)
    env = Rack::MockRequest.env_for("http://app.test#{request.fetch("path")}", method: request.fetch("method"),
                                                                               input: request.fetch("body"))
    env["HTTP_COOKIE"] = cookie if cookie
    request.fetch("headers").each do |name, value|
      key = name == "content-type" ? "CONTENT_TYPE" : "HTTP_#{name.upcase.tr("-", "_")}"
      env[key] = value == "{csrf}" ? token.to_s : value
    end
    status, headers, body = Rails.application.call(env)
    text = +""
    body.each { |part| text << part }
    body.close if body.respond_to?(:close)
    [status, headers, text]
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

  def check(entry, status, headers, body)
    response = entry.fetch("response")
    assert_equal response.fetch("status"), status
    assert_equal response.fetch("body").b, body.b
    assert_match %r{\Aapplication/json(;|\z)}, headers["content-type"]
    assert_equal "no-store", headers["cache-control"]

    expected = entry.fetch("sidecarRequest")
    sent = @sidecar.requests.select { |request| request.path == "/function" }
    if expected.nil? || entry["sidecarAnswer"] == "refused"
      assert_empty sent
    else
      assert_equal 1, sent.size
      assert_equal expected, sent.first.json
      assert_equal "Bearer #{HOST.fetch("token")}", sent.first.headers["authorization"]
      assert_equal "application/json", sent.first.headers["content-type"]
    end

    log = VeneerTestApp::LOG.string
    passed = entry["sidecarAnswer"].is_a?(Hash) && entry["sidecarAnswer"].values_at("status", "body") == [status, body]
    assert_equal(expected.nil? || passed ? 0 : 1, log.lines.grep(/veneer: the /).size, log)
    refute_includes log, HOST.fetch("token")
  end

  HOST.fetch("cases").each do |entry|
    define_method("test_csrf_#{entry.fetch("name")}") do
      ActionController::Base.allow_forgery_protection = true
      cookie, token = session_and_token
      Veneer.config.function_context = ->(_controller) { entry.fetch("context") }
      give(entry["sidecarAnswer"])

      check(entry, *call(entry.fetch("request"), cookie:, token:))
    end

    define_method("test_origin_#{entry.fetch("name")}") do
      ActionController::Base.allow_forgery_protection = false
      Veneer.config.function_context = ->(_controller) { entry.fetch("context") }
      give(entry["sidecarAnswer"])

      check(entry, *call(entry.fetch("request")))
    end
  end

  def request(path: "/_veneer/fn/refresh-js")
    { "method" => "POST", "path" => path, "body" => '{"args":{}}',
      "headers" => { "host" => "app.test", "origin" => "http://app.test",
                     "content-type" => "application/json", "veneer-function" => "1" } }
  end

  def test_the_context_gets_the_controller
    @sidecar.answer { [200, {}, '{"ok":true,"value":null,"refresh":true}'] }
    Veneer.config.function_context = ->(controller) { { user: controller.send(:current_user) } }

    assert_equal 200, call(request).first
    assert_equal({ "user" => "ann" }, @sidecar.requests.last.json.fetch("context"))
  end

  def test_the_default_context_is_an_empty_object
    @sidecar.answer { [200, {}, '{"ok":true,"value":null,"refresh":true}'] }

    assert_equal 200, call(request).first
    assert_equal({}, @sidecar.requests.last.json.fetch("context"))
  end

  def test_a_context_that_is_not_an_object_gives_500_and_sends_no_request
    Veneer.config.function_context = ->(_controller) { "ann" }

    status, _headers, body = call(request)

    assert_equal [500, '{"ok":false,"error":{"kind":"failed"}}'], [status, body]
    assert_empty @sidecar.requests
    assert_includes VeneerTestApp::LOG.string,
                    "veneer: the context of the server function refresh-js is not a JSON object (String)"
  end

  def test_the_rake_task_merges_the_js_manifest
    Rake.application = Rake::Application.new
    Rails.application.load_tasks
    Dir.mktmpdir do |dir|
      out = File.join(dir, "server-functions.json")
      ENV["OUT"] = out
      Rake::Task["veneer:functions"].invoke

      assert_equal Veneer::Functions.manifest_json([RailsFixtureFunctions]), File.read(out)
      assert_includes File.read(out), %("name": "echo-js")
      assert_includes File.read(out), %("runtime": "js")
    ensure
      ENV.delete("OUT")
    end
  end
end

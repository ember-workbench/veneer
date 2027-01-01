# frozen_string_literal: true

require "test_helper"

# Veneer.forwarded_headers: the allow-list of the request headers that go to the sidecar. The
# Rack adapter gives it the Rack env. The Rails adapter gives it the request of the controller.
class ForwardedHeadersTest < Minitest::Test
  include Veneer::ResetConfiguration

  # A request object of a framework: Rack::Request, ActionDispatch::Request and Sinatra::Request
  # each have #env.
  Request = Struct.new(:env)

  ENV_WITH_HEADERS = {
    "REQUEST_METHOD" => "GET",
    "PATH_INFO" => "/posts/1",
    "HTTP_ACCEPT_LANGUAGE" => "fr-CA",
    "HTTP_COOKIE" => "session=secret",
    "HTTP_AUTHORIZATION" => "Bearer x",
    "HTTP_X_REQUEST_ID" => "abc",
    "CONTENT_TYPE" => "text/plain",
    "REMOTE_ADDR" => "10.0.0.9"
  }.freeze

  def test_sends_only_the_headers_of_the_configuration
    assert_equal({ "accept-language" => "fr-CA" }, Veneer.forwarded_headers(ENV_WITH_HEADERS))
  end

  def test_does_not_send_a_header_that_the_request_does_not_have
    assert_equal({}, Veneer.forwarded_headers({ "REQUEST_METHOD" => "GET" }))
  end

  def test_a_name_of_the_configuration_gives_the_http_key_of_the_rack_env
    Veneer.config.forward_headers = %w[X-Request-Id accept-language]

    assert_equal({ "x-request-id" => "abc", "accept-language" => "fr-CA" },
                 Veneer.forwarded_headers(ENV_WITH_HEADERS))
  end

  def test_content_type_and_content_length_have_no_http_prefix
    Veneer.config.forward_headers = %w[content-type content-length]

    headers = Veneer.forwarded_headers({ "CONTENT_TYPE" => "text/plain", "CONTENT_LENGTH" => "4",
                                         "HTTP_CONTENT_TYPE" => "text/html" })

    assert_equal({ "content-type" => "text/plain", "content-length" => "4" }, headers)
  end

  def test_a_name_is_a_header_and_not_a_cgi_variable
    Veneer.config.forward_headers = ["remote-addr"]

    assert_equal({}, Veneer.forwarded_headers(ENV_WITH_HEADERS))
    assert_equal({ "remote-addr" => "1.2.3.4" },
                 Veneer.forwarded_headers({ "REMOTE_ADDR" => "10.0.0.9", "HTTP_REMOTE_ADDR" => "1.2.3.4" }))
  end

  def test_a_name_that_is_not_a_header_name_gives_no_header
    Veneer.config.forward_headers = ["x_request_id", "x request id", ""]

    assert_equal({}, Veneer.forwarded_headers(ENV_WITH_HEADERS.merge("x_request_id" => "abc")))
  end

  def test_a_request_object_with_an_env
    assert_equal({ "accept-language" => "fr-CA" }, Veneer.forwarded_headers(Request.new(ENV_WITH_HEADERS)))
  end

  def test_no_request_gives_no_headers
    assert_equal({}, Veneer.forwarded_headers(nil))
  end

  def test_refuses_a_value_that_is_not_a_rack_env_or_a_request
    error = assert_raises(ArgumentError) { Veneer.forwarded_headers("accept-language: fr") }

    assert_includes error.message, "a Rack env"
  end
end

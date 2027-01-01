# frozen_string_literal: true

require "test_helper"

class ConfigurationTest < Minitest::Test
  include Veneer::ResetConfiguration

  def test_the_defaults
    config = with_env("VENEER_URL" => nil, "VENEER_TOKEN" => nil) { Veneer::Configuration.new }

    assert_equal "http://127.0.0.1:4300", config.sidecar_url
    assert_nil config.token
    assert_equal 2, config.timeout
    assert_equal ["accept-language"], config.forward_headers
    assert config.fallback
    assert_equal "veneer", config.layout
    assert_nil config.function_context
  end

  def test_the_sidecar_url_comes_from_veneer_url
    config = with_env("VENEER_URL" => "http://10.0.0.5:4300") { Veneer::Configuration.new }

    assert_equal "http://10.0.0.5:4300", config.sidecar_url
  end

  def test_an_empty_veneer_url_gives_the_default
    config = with_env("VENEER_URL" => "") { Veneer::Configuration.new }

    assert_equal "http://127.0.0.1:4300", config.sidecar_url
  end

  def test_the_token_comes_from_veneer_token
    config = with_env("VENEER_TOKEN" => "env-token-0123456789abcdef0123456789") { Veneer::Configuration.new }

    assert_equal "env-token-0123456789abcdef0123456789", config.token
    refute_includes config.inspect, "env-token-0123456789abcdef0123456789"
  end

  def test_configure_changes_the_global_configuration
    Veneer.configure do |config|
      config.sidecar_url = "http://10.0.0.6:4300"
      config.timeout = 0.5
      config.fallback = false
      config.layout = "application"
    end

    assert_equal "http://10.0.0.6:4300", Veneer.config.sidecar_url
    assert_in_delta 0.5, Veneer.config.timeout
    refute Veneer.config.fallback
    assert_equal "application", Veneer.config.layout
  end

  def test_forward_headers_are_in_lower_case
    Veneer.configure { |config| config.forward_headers = ["Accept-Language", :"X-Request-Id"] }

    assert_equal %w[accept-language x-request-id], Veneer.config.forward_headers
  end

  def test_reset_configuration_gives_the_defaults_again
    Veneer.configure { |config| config.timeout = 9 }
    Veneer.reset_configuration!

    assert_equal 2, Veneer.config.timeout
  end

  private

  def with_env(values)
    saved = values.keys.to_h { |name| [name, ENV.fetch(name, nil)] }
    values.each { |name, value| ENV[name] = value }
    yield
  ensure
    saved.each { |name, value| ENV[name] = value }
  end
end

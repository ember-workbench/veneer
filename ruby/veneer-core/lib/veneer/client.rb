# frozen_string_literal: true

require "json"
require "net/http"
require "uri"

module Veneer
  # Sends render requests to the render sidecar (packages/ssr/src/sidecar.ts) over HTTP. The
  # client uses the Ruby standard library only, so a host with no Rails can use it too.
  #
  #   client = Veneer::Client.new(sidecar_url: "http://127.0.0.1:4300", timeout: 2)
  #   result = client.render(url: "/posts/1", headers: { "accept-language" => "en" },
  #                          props: { post: { title: "Hello" } })
  #   result.body # => "<main>...</main>"
  #
  # Each call opens a new connection. The client does not use an HTTP proxy, also when the
  # environment sets http_proxy: the sidecar is on a private address.
  #
  # With a token, each request has the header "Authorization: Bearer TOKEN". No error message
  # and no log line has the token, and #inspect does not show it.
  class Client
    # The errors of a connection. Each one makes the sidecar unavailable.
    # Net::OpenTimeout, Net::ReadTimeout and Net::WriteTimeout are kinds of Timeout::Error.
    CONNECTION_ERRORS = [
      SystemCallError, SocketError, IOError, Timeout::Error,
      Net::HTTPBadResponse, Net::HTTPHeaderSyntaxError, OpenSSL::SSL::SSLError
    ].freeze

    # The URL of the sidecar, with no "/" at the end.
    attr_reader :sidecar_url

    # The time limit in seconds for each step of a request: to connect, to send and to read.
    attr_reader :timeout

    # The message of a 401 of the sidecar when the client has no token.
    NO_TOKEN = "the sidecar answered 401: the client has no token. Give the client the token of the sidecar."

    # The message of a 401 of the sidecar when the client has a token.
    BAD_TOKEN = "the sidecar answered 401: the token of the client is incorrect. " \
                "Give the client the token of the sidecar."

    # token is the token of the sidecar. nil or "" gives no token. Raises ArgumentError for a
    # token that is not a String of visible ASCII characters. The message does not show it.
    def initialize(sidecar_url: Veneer.config.sidecar_url, timeout: Veneer.config.timeout,
                   token: Veneer.config.token)
      @sidecar_url = sidecar_url.to_s.chomp("/")
      @base = URI(@sidecar_url)
      unless @base.is_a?(URI::HTTP) && @base.host
        raise ArgumentError, "sidecar_url must be an http or https URL, for example http://127.0.0.1:4300"
      end

      @timeout = timeout
      @token = check_token(token)
    end

    # The client, with "[FILTERED]" in place of the token.
    def inspect
      Veneer.inspect_without_token(self)
    end

    # Renders one page. url is the path and the query of the page, for example
    # "/posts/1?tab=comments". headers are the request headers for the app, with names in lower
    # case. props are the data of the page: values that JSON can hold. csrf is the CSRF field of
    # the host, { field:, token: }, and form is the form state of the veneer-form cookie
    # (Veneer::Form.read_cookie). The request leaves out each one that is nil.
    #
    # Returns a Veneer::Result. Raises Veneer::RenderError when the sidecar refuses the request
    # (4xx), and Veneer::Unavailable when the sidecar cannot render it.
    def render(url:, headers: {}, props: {}, csrf: nil, form: nil)
      Result.from_json(post_json("/render", { url:, headers:, props:, csrf:, form: }.compact))
    end

    # Renders one island: one Ember component of the islands of the sidecar module
    # (renderIsland). name is the name of the island, for example "PostCard". props is a Hash of
    # JSON values: the args of the component. headers are the request headers for the app, with
    # names in lower case.
    #
    # Returns the markup of the island (Veneer.island_markup with the HTML of the component) as
    # a String. Raises ArgumentError for a bad name or props that are not a Hash, before it
    # sends a request. Raises Veneer::RenderError when the sidecar refuses the request (4xx), for
    # example 404 for an unknown island, and Veneer::Unavailable when the sidecar cannot render it.
    def island(name:, props: {}, headers: {})
      name = Veneer.island_name(name)
      props = Veneer.island_props(props)
      value = post_json("/island", { name:, props:, headers: })
      invalid = lambda do |field|
        raise Unavailable, "the sidecar sent an island that does not keep the contract: #{field}"
      end
      invalid.call("result") unless value.is_a?(Hash)
      invalid.call("status") unless value["status"].is_a?(Integer) && value["status"] == 200
      invalid.call("html") unless value["html"].is_a?(String)

      value["html"]
    end

    # Sends the call of a JS function to POST /function of the sidecar. body is the JSON text of
    # {"name", "args", "context"}. Returns [status, body] as the sidecar sent them, for each
    # status. Raises Veneer::Unavailable when the connection fails or the time limit goes by.
    def function(body)
      response = send_request(Net::HTTP::Post, "/function", body)
      [response.code.to_i, String.new(response.body.to_s, encoding: Encoding::UTF_8)]
    end

    # True when GET /health of the sidecar answers 200.
    def healthy?
      send_request(Net::HTTP::Get, "/health").code == "200"
    rescue Unavailable
      false
    end

    private

    # Posts the payload as JSON. Returns the parsed JSON of a 200 answer. Raises RenderError for
    # a 4xx status and Unavailable for each other status.
    def post_json(path, payload)
      response = send_request(Net::HTTP::Post, path, JSON.generate(payload))
      status = response.code.to_i
      case status
      when 200 then parse(response.body)
      # The answer of the sidecar to a missing or bad token has no detail: the client knows if
      # it sent a token.
      when 401 then raise RenderError.new(@token ? BAD_TOKEN : NO_TOKEN, status:)
      when 400..499
        raise RenderError.new(error_message(response) || "the sidecar answered #{status}", status:)
      else
        message = error_message(response)
        raise Unavailable, ["the sidecar answered #{status}", message].compact.join(": ")
      end
    end

    def send_request(type, path, body = nil)
      uri = URI("#{@sidecar_url}#{path}")
      request = type.new(uri)
      request["accept"] = "application/json"
      request["authorization"] = "Bearer #{@token}" if @token
      if body
        request["content-type"] = "application/json"
        request.body = body
      end
      connection(uri).start { |http| http.request(request) }
    rescue Timeout::Error => e
      raise Unavailable, "#{unavailable} timeout after #{@timeout} seconds (#{e.class})"
    rescue *CONNECTION_ERRORS => e
      raise Unavailable, "#{unavailable} #{e.message} (#{e.class})"
    end

    def unavailable = "the sidecar at #{@sidecar_url} is not available:"

    # A token with a character that is not visible ASCII cannot go in a header as it is, and the
    # error of Net::HTTP for such a header can show it.
    def check_token(token)
      return nil if token.nil? || token == ""
      return token if token.is_a?(String) && token.match?(/\A[\x21-\x7e]+\z/)

      raise ArgumentError, "the token must be a string of visible ASCII characters, with no space"
    end

    def connection(uri)
      # The third argument (nil) turns off the proxy of the environment.
      http = Net::HTTP.new(uri.host, uri.port, nil)
      http.use_ssl = uri.scheme == "https"
      http.open_timeout = @timeout
      http.read_timeout = @timeout
      http.write_timeout = @timeout
      http
    end

    def parse(body)
      JSON.parse(String.new(body.to_s, encoding: Encoding::UTF_8))
    rescue JSON::ParserError
      raise Unavailable, "the sidecar sent a body that is not JSON"
    end

    def error_message(response)
      value = JSON.parse(String.new(response.body.to_s, encoding: Encoding::UTF_8))
      value["error"] if value.is_a?(Hash) && value["error"].is_a?(String)
    rescue JSON::ParserError
      nil
    end
  end
end

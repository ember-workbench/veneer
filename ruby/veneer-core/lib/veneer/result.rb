# frozen_string_literal: true

module Veneer
  # The rendered page: the RenderResult of the render contract (packages/ssr/src/contract.ts).
  #
  # - status: the HTTP status of the page, for example 404 when no route of the app matches.
  # - head: the HTML for the <head>: the title and the meta tags.
  # - body: the HTML of the app, for the <body>.
  # - headers: the headers to add to the response. Each name is in lower case.
  # - state: the state for the browser, { "url" => ..., "props" => ... }. Veneer.state_tag
  #   writes it into the page.
  Result = Data.define(:status, :head, :body, :headers, :state) do
    # Makes a Result from the parsed JSON of the sidecar. Raises Veneer::Unavailable with the
    # name of the first field that does not keep the contract.
    def self.from_json(value)
      invalid = value.is_a?(Hash) ? invalid_field(value) : "result"
      raise Unavailable, "the sidecar sent a result that does not keep the contract: #{invalid}" if invalid

      status, head, body, headers, state = value.values_at("status", "head", "body", "headers", "state")
      new(status:, head:, body:, headers: headers.transform_keys(&:downcase), state:)
    end

    # The name of the first field that does not keep the contract, or nil.
    def self.invalid_field(value)
      return "status" unless value["status"].is_a?(Integer)

      text = %w[head body].find { |field| !value[field].is_a?(String) }
      return text if text
      return "headers" unless value["headers"].is_a?(Hash) && value["headers"].values.all?(String)

      "state" unless state?(value["state"])
    end
    private_class_method :invalid_field

    def self.state?(state)
      state.is_a?(Hash) && state["url"].is_a?(String) && state["props"].is_a?(Hash)
    end
    private_class_method :state?

    # The result of the fallback: the page for the browser when the sidecar is not available.
    # Status 200, no head HTML, no body HTML and no headers. The state has the URL and the
    # props, so the Ember app renders the page in the browser from the props.
    def self.fallback(url:, props:)
      new(status: 200, head: "", body: "", headers: {}, state: { "url" => url, "props" => props })
    end

    # True when the app redirected: a 3xx status with a location header. The renderer sends 302.
    def redirect?
      (300..399).cover?(status) && !location.nil?
    end

    # The location of a redirect: a path on the site, for example "/posts/2".
    def location
      headers["location"]
    end
  end
end

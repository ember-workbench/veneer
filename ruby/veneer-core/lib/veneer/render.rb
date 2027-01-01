# frozen_string_literal: true

require_relative "configuration"
require_relative "errors"
require_relative "result"
require_relative "client"
require_relative "island"

module Veneer
  # Renders one page with the sidecar, with the fallback of the configuration. Each adapter uses
  # it (Veneer::Rack.page, render_veneer of veneer-rails).
  #
  # - url: the path and the query of the page, for example "/posts/1?tab=comments".
  # - headers: the request headers for the app (see Veneer.forwarded_headers).
  # - props: the data of the page: a Hash of JSON values.
  # - csrf, form: the CSRF field of the host ({ field:, token: }) and the form state of the
  #   veneer-form cookie, or nil (see Veneer::Client#render).
  # - client: the client of the sidecar. The default is a client with the configuration.
  #
  # Returns the Veneer::Result of the sidecar. When the sidecar is not available and
  # Veneer.config.fallback is true, it yields the Veneer::Unavailable error (to write a warning)
  # and returns Veneer::Result.fallback: the page for the browser. When the fallback is false, it
  # raises Veneer::Unavailable. When the sidecar refuses the request (4xx), it raises
  # Veneer::RenderError: a fallback does not help.
  def self.render_page(url:, headers: {}, props: {}, csrf: nil, form: nil, client: Client.new)
    client.render(url:, headers:, props:, csrf:, form:)
  rescue Unavailable => e
    raise unless config.fallback

    yield e if block_given?
    Result.fallback(url:, props:)
  end

  # Renders one island with the sidecar, with the fallback of the configuration. Each adapter
  # uses it (Veneer::Rack.island, veneer_island of veneer-rails).
  #
  # - name: the name of the island, for example "PostCard". It must match ISLAND_NAME.
  # - props: the args of the component: a Hash of JSON values.
  # - headers: the request headers for the app (see Veneer.forwarded_headers).
  # - client: the client of the sidecar. The default is a client with the configuration.
  #
  # Returns the markup of the island (Veneer.island_markup with the HTML of the component). When
  # the sidecar is not available and Veneer.config.fallback is true, it yields the
  # Veneer::Unavailable error and returns the markup with an empty body: the island then renders
  # in the browser only. When the fallback is false, it raises Veneer::Unavailable. When the
  # sidecar refuses the request (4xx), for example for an unknown island, it raises
  # Veneer::RenderError. Raises ArgumentError for a bad name or props that are not a Hash, before
  # it sends a request. With Active Support, the markup is html_safe.
  def self.render_island(name:, props: {}, headers: {}, client: Client.new)
    name = island_name(name)
    props = island_props(props)
    begin
      html_safe(client.island(name:, props:, headers:))
    rescue Unavailable => e
      raise unless config.fallback

      yield e if block_given?
      island_markup(name, props, "")
    end
  end
end

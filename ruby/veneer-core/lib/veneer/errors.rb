# frozen_string_literal: true

module Veneer
  # The base class of the errors of Veneer.
  class Error < StandardError; end

  # The sidecar did not render the page. The cause is one of these:
  #
  # - The connection failed, for example the sidecar does not run.
  # - The time limit of the configuration (timeout) went by.
  # - The sidecar answered with a 5xx status.
  # - The answer does not keep the render contract.
  #
  # When the fallback of the configuration is on, render_veneer renders the page for the browser.
  class Unavailable < Error; end

  # The sidecar refused the render request with a 4xx status, for example 400 when the request
  # does not keep the contract. The message is the message of the sidecar. Fix the code of the
  # host: a fallback does not help.
  class RenderError < Error
    # The HTTP status of the answer of the sidecar, for example 400.
    attr_reader :status

    def initialize(message, status:)
      super(message)
      @status = status
    end
  end

  # The sidecar sent a redirect to a location that is not a path on this site (see
  # Veneer.site_path?), for example "https://evil.example/" or "//evil.example/". Veneer::Rack
  # raises it and does not send the redirect. (veneer-rails uses the check of Rails:
  # ActionController::Redirecting::UnsafeRedirectError.)
  class UnsafeRedirectError < Error; end

  # The value of a server function does not match its result schema. The caller answers 500
  # and logs the message: it names the bad fields, not their values.
  class FunctionResultError < Error; end

  # The JS manifest of the configuration (js_functions_manifest) cannot be read, is not JSON, or
  # is not a manifest of JS functions. The message names the file and the bad field.
  class ManifestError < Error; end
end

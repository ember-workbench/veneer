# frozen_string_literal: true

module Veneer
  # The controller of the route of veneer_functions: POST /_veneer/fn/:name. It inherits from the
  # ApplicationController of the app, so its filters and methods (for example current_user) apply
  # to each call. A function calls a method of the controller as a method of its own.
  #
  # The checks, before the filters of the app. With forgery protection (a csrf host): the Origin
  # header, when present, must be the site (request.base_url) or an origin of
  # Veneer.config.allowed_origins, and the CSRF token of the session must be in the X-CSRF-Token
  # header (403). With no forgery protection (an origin host, also an ActionController::API app):
  # the Origin header must be present and allowed, and the header Veneer-Function: 1 must be
  # present (403). Then the checks of Veneer::Functions.answer.
  #
  # A form post (Content-Type application/x-www-form-urlencoded) does not need Veneer-Function:
  # 1, and a csrf host checks its token in the action (after the filters of the app), after the
  # parse of the body, in the header or in the
  # field request_forgery_protection_token. Then the checks of Veneer::Functions.form_answer:
  # with Veneer-Function: 1 the answer is JSON, else a 303 to the return path (the veneer-form
  # cookie on a 422 or a 500: __Host-veneer-form with Secure on HTTPS).
  #
  # A function of Veneer.config.js_functions_manifest goes to the sidecar after the same checks,
  # with the context of Veneer.config.function_context (see Veneer::JsFunctions.forward).
  #
  # The controller checks the token itself, from the header only: the check of Rails reads the
  # params, and the params would read the body before the size check. (A filter of the app that
  # reads params gets an empty Hash.)
  class FunctionsController < ::ApplicationController
    # An ActionController::API app has no forgery protection: it gets the checks of an origin host.
    skip_forgery_protection if respond_to?(:skip_forgery_protection)
    wrap_parameters false if respond_to?(:wrap_parameters)
    prepend_before_action :veneer_check_request

    def answer
      return veneer_form_answer if veneer_form?

      status, json = Veneer::Functions.answer(
        veneer_table, name: request.path_parameters[:name],
                      content_type: request.get_header("CONTENT_TYPE"), input: request.body,
                      log: ->(text) { logger&.error(text) }, context: -> { veneer_context }
      ) { |klass| klass.new(env: request.env, controller: self) }
      veneer_json(status, json)
    end

    private

    def veneer_table
      Veneer::Functions.table(request.path_parameters.fetch(:veneer_functions).split(",").map(&:constantize))
    end

    def veneer_context
      Veneer.config.function_context ? Veneer.config.function_context.call(self) : {}
    end

    # A form post: Content-Type application/x-www-form-urlencoded.
    def veneer_form?
      Veneer::Form.content_type?(request.get_header("CONTENT_TYPE"))
    end

    # The answer to a form post (Veneer::Functions.form_answer).
    def veneer_form_answer
      field = self.class.request_forgery_protection_token.to_s if veneer_csrf?
      csrf_ok = ->(fields) { field.nil? || veneer_form_token_ok?(fields, field) }
      status, headers, body = Veneer::Functions.form_answer(
        veneer_table, name: request.path_parameters[:name], input: veneer_form_body,
                      js: request.get_header("HTTP_VENEER_FUNCTION") == "1", secure: request.ssl?,
                      log: ->(text) { logger&.error(text) }, csrf_field: field, csrf_ok:, context: -> { veneer_context }
      ) { |klass| klass.new(env: request.env, controller: self) }
      status == 303 ? veneer_form_redirect(headers) : veneer_json(status, body)
    end

    # A csrf host checks the token of a form post after the parse of the body: the X-CSRF-Token
    # header, or the last value of the field request_forgery_protection_token (normally
    # authenticity_token).
    def veneer_form_token_ok?(fields, field)
      valid_authenticity_token?(session, request.x_csrf_token) ||
        valid_authenticity_token?(session, fields.reverse.find { |name, _| name == field }&.last)
    end

    # Rack::MethodOverride of the middleware of Rails reads a form body for _method and does not
    # rewind it (method_override_param and Request#form_pairs in
    # rack-3.2.9/lib/rack/method_override.rb and lib/rack/request.rb).
    def veneer_form_body
      request.body.tap { |input| input.rewind if input.respond_to?(:rewind) }
    end

    # The 303 of a form post. It sets the Location header as it is (redirect_to makes it a full URL)
    # and adds the veneer-form cookie with its own bytes (the cookie jar writes other attributes).
    def veneer_form_redirect(headers)
      response.cache_control.replace(no_store: true)
      response.set_header("location", headers.fetch("location"))
      # shortcut: add_header appends a list on Rack 3; Rack 2 joins with a comma. Change it if a
      # Rails app on Rack 2 must set the cookie.
      response.add_header("set-cookie", headers["set-cookie"]) if headers.key?("set-cookie")
      head :see_other
    end

    # The checks before the filters of the app. A form post checks the token of a csrf host
    # later, in veneer_form_answer: the token can be in the body.
    def veneer_check_request
      allowed = veneer_csrf? ? veneer_token_ok? : veneer_origin_ok?
      veneer_json(*Veneer::Functions.refusal(403, "forbidden")) unless allowed
    end

    def veneer_csrf?
      respond_to?(:protect_against_forgery?, true) && protect_against_forgery?
    end

    # A csrf host: the Origin, when present, and the CSRF token of the session.
    # valid_authenticity_token?(session, encoded_masked_token) is a private method of
    # ActionController::RequestForgeryProtection, read in
    # actionpack-8.1.4.1/lib/action_controller/metal/request_forgery_protection.rb (the installed
    # version; the gemspec permits actionpack >= 7.1). functions_test.rb fails when its
    # parameters change.
    def veneer_token_ok?
      origin = request.origin
      return false unless origin.nil? || veneer_allowed_origin?(origin)

      veneer_form? || valid_authenticity_token?(session, request.x_csrf_token)
    end

    # An origin host (no forgery protection): the Origin must be present, and Veneer-Function: 1
    # for a call that is not a form post (a plain HTML form cannot send the header).
    def veneer_origin_ok?
      veneer_allowed_origin?(request.origin) && (veneer_form? || request.get_header("HTTP_VENEER_FUNCTION") == "1")
    end

    def veneer_allowed_origin?(origin)
      !origin.nil? && (origin == request.base_url || Veneer.config.allowed_origins.include?(origin))
    end

    def veneer_json(status, json)
      response.cache_control.replace(no_store: true)
      render body: json, status:, content_type: "application/json"
    end
  end
end

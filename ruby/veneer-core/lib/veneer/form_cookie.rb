# frozen_string_literal: true

require "json"
require_relative "names"

module Veneer
  # The veneer-form cookie: the state of a failed form post for the next render. The fields and the
  # args of a form post are in form.rb.
  module Form
    # The name of the cookie of a failed form post, on HTTP.
    COOKIE = "veneer-form"
    # The name of the cookie on HTTPS: a __Host- cookie is Secure, has Path=/ and no Domain, so a
    # subdomain cannot set it.
    SECURE_COOKIE = "__Host-#{COOKIE}".freeze
    # The Set-Cookie value that deletes the cookie, on HTTP.
    COOKIE_DELETE = "#{COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly".freeze
    # The Set-Cookie value that deletes the cookie, on HTTPS.
    SECURE_COOKIE_DELETE = "#{SECURE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly; Secure".freeze
    # The most bytes of the JSON of the cookie with the values. Above it, the values are left out.
    MAX_COOKIE_JSON_BYTES = 3000

    KINDS = %w[invalid forbidden not-found failed].freeze

    module_function

    # The Set-Cookie value of a failed form post: the compact JSON of the state (keys in the
    # order name, error, values; no \u escapes, no escape of "/") in base64url with no padding,
    # "; Path=/; Max-Age=60; SameSite=Lax; HttpOnly", and "; Secure" on HTTPS, where the name is
    # SECURE_COOKIE. When the JSON has more than MAX_COOKIE_JSON_BYTES bytes, it leaves out values.
    def cookie(state, secure:)
      error = state.fetch("error").slice("kind", "fields")
      json = JSON.generate({ "name" => state.fetch("name"), "error" => error, "values" => state["values"] })
      json = JSON.generate({ "name" => state.fetch("name"), "error" => error }) if json.bytesize > MAX_COOKIE_JSON_BYTES
      value = [json].pack("m0").tr("+/", "-_").delete("=")
      "#{cookie_name(secure)}=#{value}; Path=/; Max-Age=60; SameSite=Lax; HttpOnly#{"; Secure" if secure}"
    end

    # The name of the cookie of the scheme: SECURE_COOKIE on HTTPS, else COOKIE.
    def cookie_name(secure)
      secure ? SECURE_COOKIE : COOKIE
    end

    # The Set-Cookie value that deletes the cookie of the scheme.
    def delete_cookie(secure:)
      secure ? SECURE_COOKIE_DELETE : COOKIE_DELETE
    end

    # The first part of a Cookie header with the cookie of the scheme, or nil.
    def cookie_part(header, secure)
      name = cookie_name(secure)
      header.to_s.split(";").find { |item| item.include?("=") && item.split("=", 2).first.strip == name }
    end
    private_class_method :cookie_part

    # True when a Cookie header has the cookie of the scheme, with any value.
    def cookie?(header, secure:)
      !cookie_part(header, secure).nil?
    end

    # The form state of the first cookie of the scheme (SECURE_COOKIE on HTTPS, else COOKIE) of a
    # Cookie header, or nil when there is none or its value is bad: base64url with no padding,
    # UTF-8, JSON, then Form.parse_state. The cookie of the other scheme does not count.
    def read_cookie(header, secure:)
      part = cookie_part(header, secure)
      return nil unless part

      value = part.split("=", 2).last.strip
      return nil unless value.match?(/\A[A-Za-z0-9_-]+\z/) && value.length % 4 != 1

      text = value.tr("-_", "+/").unpack1("m").force_encoding(Encoding::UTF_8)
      return nil unless text.valid_encoding?

      parse_state(JSON.parse(text, allow_duplicate_key: true))
    rescue JSON::ParserError, ArgumentError
      nil
    end

    # The form state of a value (parseFormState of @veneer-ts/ssr): a Hash with only "name" (kebab
    # case), "error" ("kind" of the contract, and "fields" for "invalid" only: lists of texts) and
    # the optional "values" (texts, or lists of texts). Raises ArgumentError otherwise.
    def parse_state(value)
      raise ArgumentError, "a form state must be an object" unless value.is_a?(Hash)
      raise ArgumentError, "a form state has only name, error and values" unless (value.keys - %w[name error values]).empty?
      raise ArgumentError, "name must be in kebab case" unless Veneer.function_name?(value["name"])

      error = value["error"]
      check_state_error(error)
      check_state_values(value["values"]) if value.key?("values")

      state = { "name" => value["name"], "error" => error.slice("kind", "fields") }
      value.key?("values") ? state.merge("values" => value["values"]) : state
    end

    def check_state_error(error)
      unless error.is_a?(Hash) && KINDS.include?(error["kind"]) && (error.keys - %w[kind fields]).empty?
        raise ArgumentError, "error must have a kind: #{KINDS.join(", ")}"
      end
      return unless error.key?("fields") && !invalid_fields?(error)

      raise ArgumentError, "error.fields must be lists of texts, for the kind invalid only"
    end
    private_class_method :check_state_error

    def invalid_fields?(error)
      error["kind"] == "invalid" && error["fields"].is_a?(Hash) && error["fields"].values.all? { |item| texts?(item) }
    end
    private_class_method :invalid_fields?

    def check_state_values(values)
      return if values.is_a?(Hash) && values.values.all? { |item| item.is_a?(String) || texts?(item) }

      raise ArgumentError, "values must be texts or lists of texts"
    end
    private_class_method :check_state_values

    def texts?(value)
      value.is_a?(Array) && value.all?(String)
    end
    private_class_method :texts?
  end
end

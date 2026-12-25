# frozen_string_literal: true

require "json"
require "uri"
require_relative "names"
require_relative "schema"

module Veneer
  # The form post of the server functions: a port of the form part of
  # packages/ssr/src/functions.ts (parseFormBody, formArgs, formValues, returnPath, formCookie,
  # readFormCookie, parseFormState), with the same bytes. A server form posts
  # application/x-www-form-urlencoded to the endpoint of a function. The host makes the args from
  # the fields (Form.args), and on a 422 or a 500 with no Veneer-Function: 1 it answers 303 to
  # Form.return_path with the veneer-form cookie (Form.cookie). The next render reads the cookie
  # (Form.read_cookie). The fixture form-calls.json of @veneer-ts/ssr is the reference.
  module Form
    # The content type of a form post. A parameter, such as charset=UTF-8, is permitted.
    CONTENT_TYPE = "application/x-www-form-urlencoded"
    # The name of the cookie of a failed form post, on HTTP.
    COOKIE = "veneer-form"
    # The name of the cookie on HTTPS: a __Host- cookie is Secure, has Path=/ and no Domain, so a
    # subdomain cannot set it.
    SECURE_COOKIE = "__Host-#{COOKIE}".freeze
    # The Set-Cookie value that deletes the cookie, on HTTP.
    COOKIE_DELETE = "#{COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly".freeze
    # The Set-Cookie value that deletes the cookie, on HTTPS.
    SECURE_COOKIE_DELETE = "#{SECURE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly; Secure".freeze
    # A field that the values of the cookie leave out: its last dot-separated part is a password.
    PASSWORD = /(?:\A|-)password(?:-|\z)/
    # The most characters of an integer text that converts. A longer text stays text, as in JS.
    MAX_INTEGER_TEXT = 17
    # The most bytes of the JSON of the cookie with the values. Above it, the values are left out.
    MAX_COOKIE_JSON_BYTES = 3000

    INTEGER = /\A-?(0|[1-9][0-9]*)\z/
    NUMBER = /\A-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?\z/
    # A path on this site in printable ASCII: one "/", not "//" or "/\".
    RETURN_PATH = %r{\A/(?![/\\])[\x21-\x7e]*\z}
    KINDS = %w[invalid forbidden not-found failed].freeze

    module_function

    # True when the media type of a Content-Type header is CONTENT_TYPE, in any case.
    def content_type?(header)
      header.to_s.split(";").first.to_s.strip.casecmp?(CONTENT_TYPE)
    end

    # The fields of a form body, in their order: [[name, text], …]. The steps of
    # https://url.spec.whatwg.org/#urlencoded-parsing: split at "&", skip an empty part, split at
    # the first "=", "+" is a space, then the percent escapes. nil (400) for bad UTF-8, also after
    # the escapes, and for a "%" that is not an escape (decodeURIComponent of JS refuses it).
    def parse_body(bytes)
      text = bytes.dup.force_encoding(Encoding::UTF_8)
      return nil unless text.valid_encoding?

      fields = text.split("&").reject(&:empty?).map do |part|
        name, value = part.split("=", 2)
        [decode(name), decode(value.to_s)]
      end
      fields.flatten.all? ? fields : nil
    end

    # The text of one part, or nil.
    def decode(raw)
      return nil if raw.match?(/%(?![0-9A-Fa-f]{2})/)

      text = URI.decode_www_form_component(raw).force_encoding(Encoding::UTF_8)
      text.valid_encoding? ? text : nil
    end
    private_class_method :decode

    # True for a field that the host drops: a _veneer_ field or the CSRF field of the host.
    def dropped?(name, csrf_field)
      name.start_with?("_veneer_") || name == csrf_field
    end
    private_class_method :dropped?

    # [keys, leaf schema, optional] of a field name: a kebab key path with a dot for each nested
    # object. Each part must be a declared property of an object. nil for an unknown name.
    def field_schema(schema, name)
      keys = name.split(".", -1)
      keys = [""] if keys.empty? # JS: "".split(".") is [""]
      parent = keys[0...-1].reduce(schema) { |node, key| property(node, key) }
      leaf = property(parent, keys.last)
      leaf && [keys, leaf, !parent["required"].include?(keys.last)]
    end
    private_class_method :field_schema

    # The schema of a declared key of an object schema, or nil.
    def property(node, key)
      node["properties"][key] if node && node["properties"].is_a?(Hash)
    end
    private_class_method :property

    # The value of the text of one field for its schema. A text that does not convert stays text.
    def from_text(schema, text)
      return enum_text(schema["enum"], text) if schema.key?("enum")

      name, nullable = Veneer::Schema.type_of(schema)
      empty = text == "" && (nullable || name == "null")
      empty ? nil : typed_text(name, text)
    end
    private_class_method :from_text

    def enum_text(items, text)
      items.find { |item| item.is_a?(Integer) && item.to_s == text } || text
    end
    private_class_method :enum_text

    def typed_text(name, text)
      case name
      when "integer" then integer_text(text)
      when "number" then number_text(text)
      when "boolean" then { "true" => true, "on" => true, "false" => false }.fetch(text, text)
      else text
      end
    end
    private_class_method :typed_text

    def integer_text(text)
      text.length <= MAX_INTEGER_TEXT && text.match?(INTEGER) ? JSON.parse(text) : text
    end
    private_class_method :integer_text

    # A Float, as Number() of JS gives: a text past the range of a double is not finite, and
    # keeps its text, so the check says "must be a number" as on the other hosts.
    def number_text(text)
      text.match?(NUMBER) && Float(text).finite? ? Float(text) : text
    end
    private_class_method :number_text

    # Gives false to each boolean key that is not there, in each object of the form.
    def unchecked_boxes(schema, value)
      return unless schema["properties"].is_a?(Hash) && value.is_a?(Hash)

      present, missing = schema["properties"].partition { |key, _child| value.key?(key) }
      missing.each { |key, child| value[key] = false if boolean?(child) }
      present.each { |key, child| unchecked_boxes(child, value[key]) }
    end
    private_class_method :unchecked_boxes

    def boolean?(schema)
      !schema.key?("enum") && Veneer::Schema.type_of(schema).first == "boolean"
    end
    private_class_method :boolean?

    # The object of the last key of a declared path, made when it is not there. nil when a key
    # of the path holds a value that is not an object.
    def parent_of(args, keys)
      keys[0...-1].reduce(args) do |object, key|
        object[key] = {} if object[key].nil?
        object[key].is_a?(Hash) ? object[key] : (break nil)
      end
    end
    private_class_method :parent_of

    # The args of a form post, for Veneer::Schema.check_args (formArgs of @veneer-ts/ssr). It drops
    # the _veneer_ fields and the CSRF field (csrf_field). An unknown name is a key of the args
    # with its full name and its last text. A list gets each text of its repeated fields; each
    # other key gets the last text. See the "about" of form-calls.json for the conversions.
    def args(schema, fields, csrf_field = nil)
      texts = {}
      fields.each { |name, text| (texts[name] ||= []) << text unless dropped?(name, csrf_field) }
      args = {}
      texts.each { |name, all| put_field(args, name, all, field_schema(schema, name)) }
      unchecked_boxes(schema, args)
      args
    end

    # Puts the value of one field into args. all has the texts of the field, and field is the
    # result of field_schema for its name.
    def put_field(args, name, all, field)
      keys, leaf, optional = field
      object = keys && parent_of(args, keys)
      # A path through a text (author=x&author.name=y), or a key that an earlier field set.
      return args[name] = all.last if object.nil? || object.key?(keys.last)
      return object[keys.last] = all.map { |text| from_text(leaf["items"], text) } if leaf.key?("items")

      value = from_text(leaf, all.last)
      object[keys.last] = value unless all.last == "" && !value.nil? && optional
    end
    private_class_method :put_field

    # The texts of a form post for the values of the cookie, by field name: a list of texts for
    # a list of the schema, else the last text. It drops the _veneer_ fields, the CSRF field and
    # each password field (PASSWORD).
    def values(schema, fields, csrf_field = nil)
      kept = fields.reject { |name, _text| dropped?(name, csrf_field) || password?(name) }
      kept.each_with_object({}) do |(name, text), values|
        list?(schema, name) ? (values[name] ||= []) << text : values[name] = text
      end
    end

    def password?(name)
      name.split(".", -1).last.to_s.match?(PASSWORD)
    end
    private_class_method :password?

    # True for the name of a field with a list schema.
    def list?(schema, name)
      _keys, leaf, _optional = field_schema(schema, name)
      !leaf.nil? && leaf.key?("items")
    end
    private_class_method :list?

    # The URL of the 303 of a form post, from the _veneer_return field: a path on this site in
    # printable ASCII, else "/".
    def return_path(text)
      text.is_a?(String) && text.match?(RETURN_PATH) ? text : "/"
    end

    # The Set-Cookie value of a failed form post: the compact JSON of the state (keys in the
    # order name, error, values; no \u escapes, no escape of "/") in base64url with no padding,
    # "; Path=/; Max-Age=60; SameSite=Lax; HttpOnly", and "; Secure" on HTTPS, where the name is
    # SECURE_COOKIE. When the JSON has
    # more than MAX_COOKIE_JSON_BYTES bytes, it leaves out values.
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

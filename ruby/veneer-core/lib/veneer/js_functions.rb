# frozen_string_literal: true

require "json"
require_relative "client"
require_relative "errors"
require_relative "names"
require_relative "schema"

module Veneer
  # The JS functions of the sidecar (veneer-sidecar --functions): the reader of the JS manifest
  # (config.js_functions_manifest) and the forward of a call to POST /function of the sidecar.
  # packages/ssr/tests/fixtures/function-forward.json is the reference.
  module JsFunctions
    TYPES = %w[string integer number boolean null array object].freeze
    # The keys of a schema of each type, other than "type" (KEYS of packages/ssr/src/functions.ts).
    KEYS = {
      "string" => %w[minLength maxLength], "integer" => %w[minimum maximum], "number" => %w[minimum maximum],
      "boolean" => [], "null" => [], "array" => %w[items minItems maxItems],
      "object" => %w[properties required additionalProperties]
    }.freeze
    COUNTS = %w[minLength maxLength minItems maxItems].freeze
    PAIRS = [%w[minLength maxLength], %w[minimum maximum], %w[minItems maxItems]].freeze
    FAILED = [500, '{"ok":false,"error":{"kind":"failed"}}'].freeze

    # The functions of the JS manifest at path: a Hash of the kebab name to a
    # Veneer::Functions::Definition with no run block. {} for no path. The reader keeps the last
    # file in memory, until its path or its modification time changes. Raises Veneer::ManifestError
    # when the file cannot be read, is not JSON or is not a JS manifest.
    def self.table(path)
      return {} if path.nil?

      key = [path, File.mtime(path)]
      @cache = [key, read(path)] unless @cache&.first == key
      @cache.last
    rescue SystemCallError => e
      raise ManifestError, "the JS manifest #{path} cannot be read: #{e.message}"
    end

    # The answer to a call of a JS function after each check of the host: [status, JSON].
    # context gives the context of the app (a Hash). The sidecar gets
    # {"name", "args" (the checked args, in kebab case), "context"} with the token. Its answer goes
    # to the client when it is the contract (contract_answer?). Each other answer, a failure of
    # the connection, a time limit (config.function_timeout) or a context that is not a Hash gives
    # 500 failed and one line to log, with no token.
    def self.forward(definition, args, context, log)
      name = definition.name
      value = context.call
      unless value.is_a?(Hash)
        log.call("veneer: the context of the server function #{name} is not a JSON object (#{value.class})")
        return FAILED
      end

      send_call({ "name" => name, "args" => args, "context" => value }, log)
    rescue Unavailable => e
      log.call("veneer: the sidecar call of the server function #{name} failed: #{e.message}")
      FAILED
    rescue StandardError => e
      log.call("veneer: the server function #{name} failed: #{e.class}: #{e.message}")
      FAILED
    end

    # Sends the call to the sidecar. The answer goes to the client when it is the contract.
    def self.send_call(call, log)
      body = Schema.json(call)
      status, text = Client.new(timeout: Veneer.config.function_timeout).function(body)
      return [status, text] if contract_answer?(status, text)

      log.call("veneer: the sidecar answered #{status} for the server function #{call["name"]}")
      FAILED
    end
    private_class_method :send_call

    # True when text is the body of the contract for status: 200 {"ok": true, "value", "refresh"},
    # 404 not-found, 422 invalid with the fields, 500 failed (isContractAnswer of the fixture).
    def self.contract_answer?(status, text)
      body = parse(text)
      return false unless body.is_a?(Hash)

      keys = body.keys.sort
      return ok_answer?(keys, body) if status == 200

      error = body["error"]
      return false unless keys == %w[error ok] && body["ok"] == false && error.is_a?(Hash)

      error_answer?(status, error)
    end

    def self.ok_answer?(keys, body)
      keys == %w[ok refresh value] && body["ok"] == true && [true, false].include?(body["refresh"])
    end

    def self.error_answer?(status, error)
      kinds = { 404 => "not-found", 500 => "failed" }
      return error.keys == ["kind"] && error["kind"] == kinds[status] if kinds.key?(status)

      status == 422 && error.keys.sort == %w[fields kind] && error["kind"] == "invalid" && messages?(error["fields"])
    end

    def self.messages?(fields)
      fields.is_a?(Hash) && fields.values.all? { |list| list.is_a?(Array) && list.all?(String) }
    end

    def self.parse(text)
      text.valid_encoding? ? JSON.parse(text) : nil
    rescue JSON::ParserError
      nil
    end

    def self.read(path)
      text = File.read(path, encoding: Encoding::UTF_8)
      begin
        value = JSON.parse(text)
      rescue JSON::ParserError => e
        raise ManifestError, "the JS manifest #{path} is not JSON: #{e.message}"
      end
      manifest(value)
    rescue ArgumentError => e
      raise ManifestError, "the JS manifest #{path} is not valid: #{e.message}"
    end

    # The checks of parseManifest of packages/ssr/src/functions.ts, and "runtime": "js".
    def self.manifest(value)
      raise ArgumentError, "a manifest must be an object" unless value.is_a?(Hash)

      value.each_key { |key| raise ArgumentError, "a manifest has no key \"#{key}\"" unless %w[version functions].include?(key) }
      raise ArgumentError, "version must be 1" unless value["version"] == 1
      raise ArgumentError, "functions must be a list" unless value["functions"].is_a?(Array)

      value["functions"].each_with_index.with_object({}) do |(entry, index), out|
        name, definition = function(entry, index)
        raise ArgumentError, "two functions have the name #{name}" if out.key?(name)

        out[name] = definition
      end
    end

    def self.function(entry, index)
      raise ArgumentError, "functions.#{index} must be an object" unless entry.is_a?(Hash)

      name = entry["name"]
      raise ArgumentError, "functions.#{index}: name must be in kebab case" unless Veneer.function_name?(name)

      entry.each_key do |key|
        raise ArgumentError, "#{name}: a function has no key \"#{key}\"" unless %w[name runtime args result].include?(key)
      end
      raise ArgumentError, "#{name}: runtime must be \"js\" in a JS manifest" unless entry["runtime"] == "js"

      args = schema(entry["args"], "#{name}.args")
      raise ArgumentError, "#{name}.args: args must be an object schema that cannot be null" unless args["type"] == "object"

      # js_numbers: JS reads 1.0 as 1, so a count of 1.0 must give the messages of a count of 1.
      result = schema(entry["result"], "#{name}.result")
      [name, Functions::Definition.new(name:, args: Schema.js_numbers(args), result: Schema.js_numbers(result), run: nil)]
    end

    # Checks that value is a schema of the subset (readSchema of packages/ssr/src/functions.ts).
    def self.schema(value, path)
      refuse = ->(message) { raise ArgumentError, "#{path}: #{message}" }
      refuse.call("a schema must be an object") unless value.is_a?(Hash)
      return enum(value, refuse) if value.key?("enum")

      name = type_name(value, refuse)
      bounds(value, refuse)
      case name
      when "array"
        refuse.call("an array schema must have items") unless value.key?("items")
        value.merge("items" => schema(value["items"], "#{path}.items"))
      when "object" then object(value, path, refuse)
      else value
      end
    end

    # The type of a schema with no enum, with the check of its keys.
    def self.type_name(value, refuse)
      refuse.call(value.empty? ? "a schema must have a type or an enum" : "a schema has no key \"#{value.keys.first}\"") unless value.key?("type")
      type = value["type"]
      name = nullable?(type) ? type[0] : type
      refuse.call("type must be one of #{TYPES.join(", ")}, or [<type>, \"null\"]") unless TYPES.include?(name)
      unknown = value.keys.find { |key| key != "type" && !KEYS[name].include?(key) }
      refuse.call("a schema of type #{name} has no key \"#{unknown}\"") if unknown
      name
    end

    # True for [<type>, "null"].
    def self.nullable?(type)
      type.is_a?(Array) && type.size == 2 && type[1] == "null" && type[0] != "null"
    end

    def self.enum(value, refuse)
      value.each_key { |key| refuse.call("an enum has no key \"#{key}\"") unless key == "enum" }
      values = value["enum"]
      refuse.call("enum must be a list of values") unless values.is_a?(Array) && !values.empty?
      values.each { |item| refuse.call("each enum value must be a string or an integer") unless item.is_a?(String) || safe_integer?(item) }
      refuse.call("enum has a value two times") unless values.uniq.size == values.size
      value
    end

    def self.bounds(value, refuse)
      value.slice(*COUNTS).each_pair { |key, count| refuse.call("#{key} must be an integer of 0 or more") unless count?(count) }
      value.slice("minimum", "maximum").each_pair { |key, bound| refuse.call("#{key} must be a number") unless number?(bound) }
      PAIRS.each do |low, high|
        refuse.call("#{low} must not be more than #{high}") if value.key?(low) && value.key?(high) && value[low] > value[high]
      end
    end

    def self.count?(value)
      safe_integer?(value) && value >= 0
    end

    def self.number?(value)
      value.is_a?(Numeric) && value.finite?
    end

    def self.object(value, path, refuse)
      refuse.call("additionalProperties must be false") unless value["additionalProperties"] == false
      properties = value["properties"]
      refuse.call("properties must be an object") unless properties.is_a?(Hash)
      refuse.call("required must be a list") unless value["required"].is_a?(Array)
      read = properties.to_h do |key, child|
        refuse.call("property \"#{key}\" must be in kebab case") unless Veneer.function_name?(key)
        [key, schema(child, "#{path}.properties.#{key}")]
      end
      check_required(value["required"], read, refuse)
      value.merge("properties" => read)
    end

    def self.check_required(required, properties, refuse)
      required.each { |key| refuse.call("required has \"#{key}\", not a property") unless key.is_a?(String) && properties.key?(key) }
      refuse.call("required has a key two times") unless required.uniq.size == required.size
    end

    # Number.isSafeInteger: an Integer, or a Float with no fraction, of 2**53 - 1 or less.
    def self.safe_integer?(value)
      (value.is_a?(Integer) || (value.is_a?(Float) && value.finite? && value == value.floor)) &&
        value.abs <= Schema::MAX_SAFE_INTEGER
    end

    private_class_method :parse, :read, :manifest, :function, :schema, :type_name, :nullable?, :enum, :bounds,
                         :count?, :number?, :object, :check_required, :messages?, :safe_integer?
  end

  # The functions of config.js_functions_manifest (see Veneer::JsFunctions.table).
  def self.js_functions
    JsFunctions.table(config.js_functions_manifest)
  end
end

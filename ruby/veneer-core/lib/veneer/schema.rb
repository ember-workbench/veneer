# frozen_string_literal: true

require "json"
require_relative "errors"
require_relative "names"

module Veneer
  # The schema check of the server functions: a port of checkFunctionArgs, renameKeys and
  # shapeResult of packages/ssr/src/functions.ts, with the same messages and the same order of
  # the fields. A schema is a Hash of the JSON Schema subset of the manifest, with String keys.
  module Schema
    # The largest integer that JS reads with no loss: Number.MAX_SAFE_INTEGER.
    MAX_SAFE_INTEGER = (2**53) - 1

    NOUNS = {
      "string" => "a string", "integer" => "an integer", "number" => "a number",
      "boolean" => "true or false", "null" => "null", "array" => "a list", "object" => "an object"
    }.freeze

    # Checks the args of a call against the args schema of a function. Returns [true, value],
    # with only the declared keys, or [false, fields]: a Hash of the path of each bad field to
    # its messages (the host answers 422).
    def self.check_args(schema, args)
      fields = {}
      value = check(schema, args, "", fields)
      fields.empty? ? [true, value] : [false, fields]
    end

    # The checked args with the keys in snake case, as Symbols: the keywords of the run block.
    def self.host_args(schema, value)
      walk(schema, value, ->(key) { key }, ->(key) { Veneer.kebab_to_snake(key).to_sym })
    end

    # The value of a function as the wire sends it: the keys in kebab case, and only the keys
    # that the result schema declares. A Hash of the value can have Symbol or String keys in
    # snake case. Raises Veneer::FunctionResultError when the value does not match the schema.
    def self.shape_result(schema, value)
      fields = {}
      walked = walk(schema, value, ->(key) { Veneer.kebab_to_snake(key) }, ->(key) { key })
      shaped = check(schema, walked, "", fields)
      return shaped if fields.empty?

      raise FunctionResultError, "the value does not match the result schema: #{fields.keys.join(", ")}"
    end

    # The JSON of a value, with each number as JSON.stringify writes it for the cases that the
    # Ruby JSON gem writes in a different form: a Float with no fraction (2.0 is 2).
    def self.json(value)
      JSON.generate(js_numbers(value))
    end

    # A copy of a value with each Float that has no fraction as an Integer. shortcut: a Float
    # with an exponent (1e-7, 1e21) keeps the Ruby form, which JS writes in a different form;
    # convert it too if a host must send such numbers.
    def self.js_numbers(value)
      case value
      when Hash then value.transform_values { |item| js_numbers(item) }
      when Array then value.map { |item| js_numbers(item) }
      when Float then value.finite? && value == value.floor && value.abs < 1e21 ? value.to_i : value
      else value
      end
    end

    # [the type name, nullable] of a schema that is not an enum. Veneer::Form uses it too.
    def self.type_of(schema)
      type = schema["type"]
      type.is_a?(Array) ? [type.first, true] : [type, false]
    end

    def self.safe_integer?(value)
      number = value.is_a?(Float) && value.finite? && value == value.floor ? value.to_i : value
      number.is_a?(Integer) && number.abs <= MAX_SAFE_INTEGER
    end

    # The check of a value for each type name.
    TYPE_CHECKS = {
      "string" => ->(value) { value.is_a?(String) },
      "integer" => ->(value) { safe_integer?(value) },
      "number" => ->(value) { value.is_a?(Integer) || (value.is_a?(Float) && value.finite?) },
      "boolean" => ->(value) { [true, false].include?(value) },
      "null" => ->(value) { value.nil? },
      "array" => ->(value) { value.is_a?(Array) },
      "object" => ->(value) { value.is_a?(Hash) }
    }.freeze
    private_constant :TYPE_CHECKS

    def self.type?(name, value)
      TYPE_CHECKS[name]&.call(value)
    end

    def self.count(number, noun)
      "#{number} #{noun}#{"s" unless number == 1}"
    end

    # The first message for a value, or nil. It does not look into the children.
    def self.own_error(schema, value)
      return enum_error(schema["enum"], value) if schema.key?("enum")

      name, nullable = type_of(schema)
      return nil if nullable && value.nil?
      return "must be #{NOUNS[name]}#{" or null" if nullable}" unless type?(name, value)

      size_error(schema, name, value) || bound_error(schema, name, value)
    end

    def self.enum_error(values, value)
      "must be one of #{values.map { |item| json(item) }.join(", ")}" unless values.include?(value)
    end

    def self.size_error(schema, name, value)
      low, high, noun = { "string" => %w[minLength maxLength character],
                          "array" => %w[minItems maxItems item] }[name]
      return nil unless noun

      size = value.length
      return "must have #{count(schema[low], noun)} or more" if schema.key?(low) && size < schema[low]

      "must have #{count(schema[high], noun)} or fewer" if schema.key?(high) && size > schema[high]
    end

    def self.bound_error(schema, name, value)
      return nil unless %w[integer number].include?(name)
      return "must be #{json(schema["minimum"])} or more" if schema.key?("minimum") && value < schema["minimum"]

      "must be #{json(schema["maximum"])} or less" if schema.key?("maximum") && value > schema["maximum"]
    end

    def self.join(path, key)
      path.empty? ? key.to_s : "#{path}.#{key}"
    end

    # Checks value against schema, adds a message for each bad field to fields, and returns a
    # new value. The order of the fields: the properties of an object in sorted order (depth
    # first), then the keys that the schema does not declare, in the order of the value. A value
    # that fails its own check gets one message, and its children are not checked.
    def self.check(schema, value, path, fields)
      message = own_error(schema, value)
      if message
        fields[path] = [message]
        return nil
      end
      return value unless schema.key?("type")

      case value
      when Array then value.each_with_index.map { |item, index| check(schema["items"], item, join(path, index), fields) }
      when Hash then check_object(schema, value, path, fields)
      when Float then type_of(schema).first == "integer" ? value.to_i : value
      else value
      end
    end

    def self.check_object(schema, value, path, fields)
      properties = schema["properties"]
      out = {}
      properties.keys.sort.each do |key|
        if value.key?(key)
          out[key] = check(properties[key], value[key], join(path, key), fields)
        elsif schema["required"].include?(key)
          fields[join(path, key)] = ["is required"]
        end
      end
      value.each_key { |key| fields[join(path, key)] = ["is not allowed"] unless properties.key?(key) }
      out
    end

    # Copies a value and gives each declared key of each Hash a new name. read gives the name of
    # a key in value, and write the name in the copy. A key that the schema does not declare is
    # not copied. A value that does not have the form of the schema is copied as it is.
    def self.walk(schema, value, read, write)
      if value.is_a?(Array)
        return schema.key?("items") ? value.map { |item| walk(schema["items"], item, read, write) } : value
      end
      return value unless value.is_a?(Hash) && schema.key?("properties")

      schema["properties"].each_with_object({}) do |(key, child), out|
        from = read.call(key)
        found = [from.to_sym, from.to_s].find { |name| value.key?(name) }
        out[write.call(key)] = walk(child, value[found], read, write) unless found.nil?
      end
    end

    private_class_method :safe_integer?, :type?, :count, :own_error, :enum_error, :size_error, :bound_error,
                         :join, :check, :check_object, :walk
  end
end

# frozen_string_literal: true

require "json"
require_relative "names"
require_relative "schema"
require_relative "js_functions"

module Veneer
  # The base class of the server functions of a Ruby host. A subclass declares each function,
  # the schema of its args and of its result, and its run block:
  #
  #   class CommentFunctions < Veneer::Functions
  #     function :create_comment do
  #       params do
  #         integer :post_id, min: 1
  #         string :body, min: 1, max: 2000
  #       end
  #       returns { integer :id; string :body }
  #       run do |post_id:, body:|
  #         refresh!                 # the client gets the props again
  #         { id: 31, body: }
  #       end
  #     end
  #   end
  #
  # The names are in snake case in Ruby, and in kebab case on the wire ("create-comment",
  # "post-id"). The schema DSL is Veneer::Functions::SchemaBuilder. Without params, the function has
  # no args. Without returns, the result is null.
  #
  # For each call, the host makes a new instance of the class and runs the block in it, with
  # the checked args as keywords (nested Hashes have Symbol keys too). In the block, env is the
  # Rack env, refresh! asks the client to get the props of the page again, and a method of the
  # class is available. In veneer-rails, each method of the controller is available too, for
  # example current_user. The block returns a Hash (Symbol or String keys) or a value of the
  # result schema. Only the keys of the result schema go to the client.
  class Functions
    # One function: the name in kebab case, the args schema, the result schema and the block.
    Definition = Data.define(:name, :args, :result, :run)

    # The largest body of a call, in bytes (MAX_FUNCTION_BODY_BYTES of @veneer-ts/ssr).
    MAX_BODY_BYTES = 65_536
    # The most levels of nesting in the body of a call (MAX_FUNCTION_DEPTH of @veneer-ts/ssr).
    MAX_DEPTH = 32
    # The headers of each answer.
    HEADERS = { "content-type" => "application/json", "cache-control" => "no-store" }.freeze

    class << self
      # Declares a function. See the class comment.
      def function(name, &block)
        definition = DefinitionBuilder.new(Veneer.snake_to_kebab(name)).build(&block)
        own_functions[definition.name] = definition
      end

      # Each subclass of Veneer::Functions that Ruby loaded, in the order of the load.
      def descendants
        Functions.loaded.dup
      end

      def inherited(subclass)
        super
        Functions.loaded << subclass
      end

      # The functions of the class and of its parents: a Hash of the kebab name to the
      # Definition.
      def functions
        inherited = superclass.respond_to?(:functions) ? superclass.functions : {}
        inherited.merge(own_functions)
      end

      # A Hash of each kebab name to [class, Definition] for classes, and to [:js, Definition] for
      # each function of the JS manifest (Veneer.js_functions). Raises ArgumentError when two
      # functions have the same name, and Veneer::ManifestError for a bad JS manifest.
      def table(classes)
        host = classes.each_with_object({}) do |klass, table|
          klass.functions.each do |name, definition|
            # A subclass has the same Definition as its parent: that is not a second function.
            if table.key?(name) && !table[name][1].equal?(definition)
              raise ArgumentError, "two server functions have the name #{name}"
            end

            table[name] = [klass, definition]
          end
        end
        Veneer.js_functions.each_with_object(host) do |(name, definition), table|
          raise ArgumentError, "two server functions have the name #{name}" if table.key?(name)

          table[name] = [:js, definition]
        end
      end

      # The manifest of the functions of classes and of the JS manifest: the bytes of manifestJson()
      # of @veneer-ts/ssr.
      # The keys of each object are in sorted order, required is sorted, the functions are in
      # the order of their names, two spaces for each level and a newline at the end.
      def manifest_json(classes)
        functions = table(classes).sort.map do |name, (klass, definition)|
          { "name" => name, "runtime" => klass == :js ? "js" : "host", "args" => definition.args, "result" => definition.result }
        end
        "#{pretty(canonical({ "version" => 1, "functions" => functions }))}\n"
      end

      # Writes the manifest of classes to the file path, and makes its folder.
      def write_manifest(path, classes)
        require "fileutils"
        FileUtils.mkdir_p(File.dirname(path))
        File.write(path, manifest_json(classes))
      end

      # The answer to a call after the checks of the host (the Origin, and the CSRF token or
      # Veneer-Function: 1): [status, JSON]. The checks, in order: a declared name (404), the
      # content type (415), the size (413), the body (400), the schema (422), then the run (500
      # when it raises or when its value does not match the result schema, and log calls with
      # the message). The block gets the class and returns the instance for the run. A function of
      # the JS manifest goes to the sidecar after the schema check (Veneer::JsFunctions.forward),
      # with the Hash that context (a callable) gives.
      #
      # - table: the Hash of Veneer::Functions.table.
      # - name: the name of the path. content_type: the Content-Type header, or nil.
      # - input: the body (an IO such as rack.input), or nil. Only MAX_BODY_BYTES + 1 bytes are
      #   read.
      def answer(table, name:, content_type:, input:, log:, context: -> { {} })
        klass, definition = entry(table, name)
        return refusal(404, "not-found") unless definition
        return refusal(415, "invalid") unless json?(content_type)

        bytes = read_limited(input)
        return refusal(413, "invalid") unless bytes

        args = parse_body(bytes)
        return refusal(400, "invalid") unless args

        ok, value = Veneer::Schema.check_args(definition.args, args)
        return invalid(value) unless ok
        return Veneer::JsFunctions.forward(definition, value, context, log) if klass == :js

        run(definition, yield(klass), value, log)
      end

      # The answer to a form post (Content-Type application/x-www-form-urlencoded) after the
      # Origin check of the host: [status, headers, body]. The checks, in the order of the "about"
      # of form-calls.json: the size (413), the form body (400), the CSRF token (403: csrf_ok gets
      # the fields), the name (404), the args (422), then the run (500). With js (the header
      # Veneer-Function: 1), the answer is the JSON of #answer. Else it is a 303 to the return
      # path, with the veneer-form cookie on a 422 or a 500 (Secure when secure). 400, 403, 404
      # and 413 are always JSON. csrf_field is the CSRF field that the args leave out.
      def form_answer(table, name:, input:, js:, secure:, log:, csrf_field: nil, csrf_ok: ->(_fields) { true },
                      context: -> { {} }, &instance)
        fields, refused = form_fields(input, csrf_ok)
        return json_answer(*refused) if refused

        klass, definition = entry(table, name)
        return json_answer(*refusal(404, "not-found")) unless definition

        ok, value = Veneer::Schema.check_args(definition.args, Veneer::Form.args(definition.args, fields, csrf_field))
        status, json = if !ok then invalid(value)
                       elsif klass == :js then Veneer::JsFunctions.forward(definition, value, context, log)
                       else run(definition, instance.call(klass), value, log)
                       end
        return json_answer(status, json) if js

        error = ok ? { "kind" => "failed" } : { "kind" => "invalid", "fields" => value }
        cookie = form_cookie(definition, error, fields, csrf_field, secure) unless status == 200
        form_redirect(fields, cookie)
      end

      def refusal(status, kind)
        [status, JSON.generate({ "ok" => false, "error" => { "kind" => kind } })]
      end

      protected

      def loaded
        @loaded ||= []
      end

      private

      # [class, Definition] of a function of the table, or nil.
      def entry(table, name)
        table[name] if Veneer.function_name?(name)
      end

      def json?(content_type)
        content_type.to_s.split(";").first.to_s.strip.casecmp?("application/json")
      end

      # The bytes of the body, or nil when it has more than MAX_BODY_BYTES bytes.
      def read_limited(input)
        bytes = input&.read(MAX_BODY_BYTES + 1) || +""
        bytes unless bytes.bytesize > MAX_BODY_BYTES
      end

      # The answer to args that the schema refuses: 422 with the messages of each bad field.
      def invalid(fields)
        [422, JSON.generate({ "ok" => false, "error" => { "kind" => "invalid", "fields" => fields } })]
      end

      def json_answer(status, json)
        [status, HEADERS.dup, json]
      end

      # [fields, nil] of a form post, or [nil, refusal]: the size, the form body, the CSRF token.
      def form_fields(input, csrf_ok)
        bytes = read_limited(input)
        return [nil, refusal(413, "invalid")] unless bytes

        fields = Veneer::Form.parse_body(bytes)
        return [nil, refusal(400, "invalid")] unless fields

        csrf_ok.call(fields) ? [fields, nil] : [nil, refusal(403, "forbidden")]
      end

      # The veneer-form cookie of a form post that failed.
      def form_cookie(definition, error, fields, csrf_field, secure)
        values = Veneer::Form.values(definition.args, fields, csrf_field)
        Veneer::Form.cookie({ "name" => definition.name, "error" => error, "values" => values }, secure:)
      end

      # The 303 of a form post to the return path, with the veneer-form cookie when error is set.
      def form_redirect(fields, cookie)
        path = Veneer::Form.return_path(fields.reverse.find { |field, _| field == "_veneer_return" }&.last)
        headers = { "location" => path, "cache-control" => "no-store" }
        headers["set-cookie"] = cookie if cookie
        [303, headers, ""]
      end

      def own_functions
        @own_functions ||= {}
      end

      # The args of a body, or nil when the body is not UTF-8, not JSON, has more than MAX_DEPTH
      # levels, or does not have the shape {"args": {…}}. A key that is two times in an object
      # has its last value, as in JS.
      def parse_body(bytes)
        text = bytes.dup.force_encoding(Encoding::UTF_8)
        return nil unless text.valid_encoding?

        # The json gem counts max_nesting in a different way in 2.x and 3.x, so the default limit
        # (100) only stops a very deep body, and depth_over? counts the levels as JS does.
        body = JSON.parse(text, allow_duplicate_key: true)
        args_of(body) unless depth_over?(body)
      rescue JSON::ParserError
        nil
      end

      def args_of(body)
        body["args"] if body.is_a?(Hash) && body.keys == ["args"] && body["args"].is_a?(Hash)
      end

      # True when value has more than MAX_DEPTH levels. The body object is level 1. It uses a
      # stack, not recursion (depthOver of @veneer-ts/ssr).
      def depth_over?(value)
        stack = [[value, 1]]
        until stack.empty?
          item, level = stack.pop
          children = item.is_a?(Hash) ? item.values : item
          next unless children.is_a?(Array)
          return true if level > MAX_DEPTH

          children.each { |child| stack.push([child, level + 1]) }
        end
        false
      end

      def run(definition, instance, value, log)
        result = instance.instance_exec(**Veneer::Schema.host_args(definition.args, value), &definition.run)
        shaped = Veneer::Schema.shape_result(definition.result, result)
        [200, Veneer::Schema.json({ "ok" => true, "value" => shaped, "refresh" => instance.refresh? })]
      rescue StandardError => e
        log.call("veneer: the server function #{definition.name} failed: #{e.class}: #{e.message}\n" \
                 "#{Array(e.backtrace).first(20).join("\n")}")
        refusal(500, "failed")
      end

      def canonical(value, key = nil)
        case value
        when Hash then value.keys.sort.to_h { |name| [name, canonical(value[name], name)] }
        when Array then key == "required" ? value.sort : value.map { |item| canonical(item) }
        else value
        end
      end

      # The text of JSON.stringify(value, null, 2). (JSON.pretty_generate of the json gem 2.7
      # writes an empty object on two lines.)
      def pretty(value, indent = "")
        inner = "#{indent}  "
        case value
        when Hash
          return "{}" if value.empty?

          "{\n#{value.map { |key, item| "#{inner}#{JSON.generate(key)}: #{pretty(item, inner)}" }.join(",\n")}\n#{indent}}"
        when Array
          return "[]" if value.empty?

          "[\n#{value.map { |item| "#{inner}#{pretty(item, inner)}" }.join(",\n")}\n#{indent}]"
        else Veneer::Schema.json(value)
        end
      end
    end

    # The Rack env of the call. nil when the host gives none.
    attr_reader :env

    # The controller of the call in veneer-rails. nil in Veneer::Rack.
    attr_reader :controller

    def initialize(env: nil, controller: nil)
      @env = env
      @controller = controller
      @refresh = false
    end

    # Asks the client to get the props of the page again after the call.
    def refresh!
      @refresh = true
    end

    # True after refresh!.
    def refresh?
      @refresh
    end

    private

    # A method that the class does not have goes to the controller, private methods too (for
    # example current_user).
    def method_missing(name, ...)
      return super unless controller&.respond_to?(name, true)

      controller.send(name, ...)
    end

    def respond_to_missing?(name, include_private = false)
      controller&.respond_to?(name, true) || super
    end

    # Reads the block of Veneer::Functions.function.
    class DefinitionBuilder
      def initialize(name)
        @name = name
        @args = SchemaBuilder.object_of {}
        @result = { "type" => "null" }
      end

      def build(&block)
        instance_eval(&block)
        raise ArgumentError, "the server function #{@name} has no run block" unless @run

        Definition.new(name: @name, args: @args, result: @result, run: @run)
      end

      # The keys of the args, in the DSL of Veneer::Functions::SchemaBuilder.
      def params(&block)
        @args = SchemaBuilder.object_of(&block)
      end

      # The result: a type and its options (returns :integer, returns(:array, max: 3) { string }),
      # or a block with the keys of an object (returns { integer :id }).
      def returns(type = nil, **options, &block)
        @result = type ? SchemaBuilder.one { public_send(type, **options, &block) } : SchemaBuilder.object_of(&block)
      end

      # The block that runs for each call.
      def run(&block)
        @run = block
      end
    end

    # The schema DSL. Each method declares a key (with a name) of an object, or the one type
    # (with no name) of the items of an array or of the result:
    #
    #   string  :name, min: 1, max: 20     # minLength, maxLength (in characters)
    #   integer :count, min: 0, max: 10    # minimum, maximum
    #   number  :ratio, min: 0.5
    #   boolean :flag
    #   null    :nothing
    #   enum    :color, %w[red green blue] # strings and integers
    #   array   :tags, max: 3 do string min: 1 end   # minItems, maxItems; the block has the item type
    #   object  :author do string :name end          # the block has the keys
    #
    # null: true accepts null too (type [<type>, "null"]); not on an enum. optional: true makes
    # a key optional; each key is required by default.
    class SchemaBuilder
      # The object schema of the keys of the block.
      def self.object_of(&block)
        builder = new
        builder.instance_eval(&block) if block
        builder.object_schema
      end

      # The schema of the one type with no name of the block.
      def self.one(&block)
        builder = new
        builder.instance_eval(&block)
        builder.bare or raise ArgumentError, "the block must declare a type"
      end

      attr_reader :bare

      def initialize
        @properties = {}
        @required = []
        @bare = nil
      end

      def object_schema
        raise ArgumentError, "a schema of keys needs a name for each key" if @bare

        { "type" => "object", "properties" => @properties, "required" => @required, "additionalProperties" => false }
      end

      def string(name = nil, min: nil, max: nil, null: false, optional: false)
        add(name, optional) { |label| typed("string", null).merge(counts(label, "minLength", min, "maxLength", max)) }
      end

      def integer(name = nil, min: nil, max: nil, null: false, optional: false)
        add(name, optional) { |label| typed("integer", null).merge(bounds(label, min, max)) }
      end

      def number(name = nil, min: nil, max: nil, null: false, optional: false)
        add(name, optional) { |label| typed("number", null).merge(bounds(label, min, max)) }
      end

      def boolean(name = nil, null: false, optional: false)
        add(name, optional) { typed("boolean", null) }
      end

      def null(name = nil, optional: false)
        add(name, optional) { { "type" => "null" } }
      end

      # enum :color, %w[red green blue], or enum %w[red green blue] with no name.
      def enum(*name_and_values, optional: false)
        values = name_and_values.pop
        add(name_and_values.first, optional) do |label|
          unless values.is_a?(Array) && !values.empty? && values.all? { |item| item.is_a?(String) || item.is_a?(Integer) }
            raise ArgumentError, "#{label}enum must be a list of strings and integers"
          end
          raise ArgumentError, "#{label}enum has a value two times" unless values.uniq.size == values.size

          { "enum" => values }
        end
      end

      # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
      def array(name = nil, min: nil, max: nil, null: false, optional: false, &items)
        add(name, optional) do |label|
          raise ArgumentError, "#{label}an array needs a block with the type of its items" unless items

          typed("array", null).merge(counts(label, "minItems", min, "maxItems", max), "items" => SchemaBuilder.one(&items))
        end
      end

      def object(name = nil, null: false, optional: false, &keys)
        add(name, optional) { typed("object", null).merge(SchemaBuilder.object_of(&keys).except("type")) }
      end

      private

      # Adds the schema of the block as the key name, or as the bare type when name is nil.
      def add(name, optional)
        key = name.nil? ? nil : Veneer.snake_to_kebab(name)
        label = key ? "#{name}: " : ""
        check_key(key, label, optional)

        schema = yield(label)
        return @bare = schema if key.nil?

        @properties[key] = schema
        @required << key unless optional
      end

      def check_key(key, label, optional)
        raise ArgumentError, "#{label}the key is declared two times" if key && @properties.key?(key)
        raise ArgumentError, "a schema of keys needs a name for each key" if @bare || (key.nil? && !@properties.empty?)
        raise ArgumentError, "optional: applies only to a key with a name" if optional && key.nil?
      end

      def typed(type, null)
        { "type" => null ? [type, "null"] : type }
      end

      # minLength and maxLength, or minItems and maxItems.
      def counts(label, low_key, min, high_key, max)
        { "min" => min, "max" => max }.each do |word, value|
          next if value.nil? || (value.is_a?(Integer) && value >= 0)

          raise ArgumentError, "#{label}#{word} must be an integer of 0 or more"
        end
        raise ArgumentError, "#{label}min must not be more than max" if min && max && min > max

        { low_key => min, high_key => max }.compact
      end

      def bounds(label, min, max)
        [min, max].compact.each do |value|
          next if value.is_a?(Numeric) && value.finite?

          raise ArgumentError, "#{label}#{value.equal?(min) ? "min" : "max"} must be a number"
        end
        raise ArgumentError, "#{label}min must not be more than max" if min && max && min > max

        Veneer::Schema.js_numbers({ "minimum" => min, "maximum" => max }.compact)
      end
    end
  end
end

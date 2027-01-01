# frozen_string_literal: true

require "json"
require_relative "../schema"

module Veneer
  # The manifest of the server functions. The declaration of a function is in functions.rb.
  class Functions
    class << self
      # The manifest of the functions of classes and of the JS manifest: the bytes of manifestJson()
      # of @veneer-ts/ssr. The keys of each object are in sorted order, required is sorted, the
      # functions are in the order of their names, two spaces for each level and a newline at the end.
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

      private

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
  end
end

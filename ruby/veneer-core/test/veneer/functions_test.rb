# frozen_string_literal: true

require "test_helper"
require "open3"
require "tmpdir"
require_relative "../support/function_fixtures"
require_relative "../support/fixture_functions"

# Veneer::Functions: the DSL, the manifest and the rake task veneer:functions.
class FunctionsTest < Minitest::Test
  def test_the_manifest_of_the_fixture_functions_is_the_shared_manifest
    assert_equal FunctionFixtures::MANIFEST, Veneer::Functions.manifest_json([FixtureFunctions])
  end

  def schema_of(&block)
    Class.new(Veneer::Functions) do
      function(:probe) do
        params(&block)
        run { nil }
      end
    end.functions.fetch("probe").args
  end

  def test_each_type_of_the_dsl
    args = schema_of do
      string :a, min: 1, max: 2
      integer :b, min: -1, max: 1.0
      number :c, min: 0.5
      boolean :d, optional: true
      enum :e, ["x", 2]
      array(:f, min: 1, max: 2, null: true) { object { string :g } }
      object(:h, null: true) { null :i }
      array(:j) { enum %w[k] }
    end

    assert_equal({ "type" => "string", "minLength" => 1, "maxLength" => 2 }, args["properties"]["a"])
    assert_equal({ "type" => "integer", "minimum" => -1, "maximum" => 1 }, args["properties"]["b"])
    assert_equal({ "type" => "number", "minimum" => 0.5 }, args["properties"]["c"])
    assert_equal({ "type" => "boolean" }, args["properties"]["d"])
    assert_equal({ "enum" => ["x", 2] }, args["properties"]["e"])
    assert_equal({ "type" => %w[array null], "minItems" => 1, "maxItems" => 2,
                   "items" => { "type" => "object", "properties" => { "g" => { "type" => "string" } },
                                "required" => ["g"], "additionalProperties" => false } },
                 args["properties"]["f"])
    assert_equal({ "type" => %w[object null], "properties" => { "i" => { "type" => "null" } },
                   "required" => ["i"], "additionalProperties" => false }, args["properties"]["h"])
    assert_equal({ "type" => "array", "items" => { "enum" => ["k"] } }, args["properties"]["j"])
    assert_equal %w[a b c e f h j], args["required"]
  end

  def test_a_function_with_no_params_and_no_returns
    definition = Class.new(Veneer::Functions) { function(:ping) { run { nil } } }.functions.fetch("ping")

    assert_equal({ "type" => "object", "properties" => {}, "required" => [], "additionalProperties" => false },
                 definition.args)
    assert_equal({ "type" => "null" }, definition.result)
  end

  def test_returns_takes_a_type_with_options
    definition = Class.new(Veneer::Functions) do
      function(:tags) do
        returns(:array, max: 2) { string }
        run { [] }
      end
    end.functions.fetch("tags")

    assert_equal({ "type" => "array", "maxItems" => 2, "items" => { "type" => "string" } }, definition.result)
  end

  def test_the_dsl_refuses_a_bad_declaration
    {
      proc { string :a, min: 2, max: 1 } => "a: min must not be more than max",
      proc { string :a, min: -1 } => "a: min must be an integer of 0 or more",
      proc { integer :a, min: "1" } => "a: min must be a number",
      proc { enum :a, [] } => "a: enum must be a list of strings and integers",
      proc { enum :a, %w[x x] } => "a: enum has a value two times",
      proc { array :a } => "a: an array needs a block with the type of its items",
      proc { string :postId } => "\"postId\" is not a name in snake case",
      proc {
        string :a
        string :a
      } => "a: the key is declared two times",
      proc { string } => "a schema of keys needs a name for each key"
    }.each do |block, message|
      error = assert_raises(ArgumentError) { schema_of(&block) }
      assert_equal message, error.message
    end
  end

  def test_a_function_needs_a_run_block
    error = assert_raises(ArgumentError) { Class.new(Veneer::Functions) { function(:x) { returns :null } } }

    assert_equal "the server function x has no run block", error.message
  end

  def test_a_subclass_has_the_functions_of_its_parent
    parent = Class.new(Veneer::Functions) { function(:a) { run { nil } } }
    child = Class.new(parent) { function(:b) { run { nil } } }

    assert_equal %w[a b], child.functions.keys
    assert_equal %w[a], parent.functions.keys
  end

  # The task of lib/veneer/tasks.rb, in a new Ruby process, as `bundle exec rake veneer:functions`
  # runs it: the Rakefile requires the tasks and the file of the functions.
  def test_the_rake_task_writes_the_manifest
    Dir.mktmpdir do |dir|
      rakefile = File.join(dir, "Rakefile")
      File.write(rakefile, <<~RUBY)
        require "veneer/tasks"
        require #{File.expand_path("../support/fixture_functions", __dir__).inspect}
      RUBY
      out = File.join(dir, "out/server-functions.json")
      lib = File.expand_path("../../lib", __dir__)

      output, status = Open3.capture2e(RbConfig.ruby, "-I", lib, "-S", "rake", "-f", rakefile,
                                       "veneer:functions", "OUT=#{out}")

      assert status.success?, output
      assert_equal FunctionFixtures::MANIFEST, File.read(out)
    end
  end

  def test_the_rake_task_needs_out
    Dir.mktmpdir do |dir|
      rakefile = File.join(dir, "Rakefile")
      File.write(rakefile, %(require "veneer/tasks"\n))
      lib = File.expand_path("../../lib", __dir__)

      output, status = Open3.capture2e(RbConfig.ruby, "-I", lib, "-S", "rake", "-f", rakefile, "veneer:functions")

      refute status.success?
      assert_includes output, "Set OUT to the path of the manifest"
    end
  end
end

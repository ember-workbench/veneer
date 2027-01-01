# frozen_string_literal: true

require "test_helper"
require "open3"
require "tmpdir"
require_relative "../support/function_fixtures"
require_relative "../support/fixture_functions"

# The JS manifest (config.js_functions_manifest): the reader, the merge into the manifest of the
# host functions, and the rake task.
class JsFunctionsTest < Minitest::Test
  include Veneer::ResetConfiguration

  JS = FunctionFixtures::FORWARD.fetch("manifest")

  def with_manifest(manifest = JS)
    Dir.mktmpdir do |dir|
      path = FunctionFixtures.js_manifest_file(dir, manifest)
      Veneer.configure { |config| config.js_functions_manifest = path }
      yield path
    end
  end

  def test_the_table_has_the_js_functions
    with_manifest do
      table = Veneer::Functions.table([FixtureFunctions])

      assert_equal %w[echo-js fail-js refresh-js slow-js], table.keys.grep(/-js\z/).sort
      assert_equal :js, table.fetch("echo-js").first
      assert_equal JS.fetch("functions").first.fetch("args"), table.fetch("echo-js").last.args
    end
  end

  def test_the_manifest_has_the_host_and_the_js_functions_in_the_order_of_the_names
    with_manifest do
      written = JSON.parse(Veneer::Functions.manifest_json([FixtureFunctions]))
      expected = JSON.parse(FunctionFixtures::MANIFEST).fetch("functions") + JS.fetch("functions")

      assert_equal 1, written.fetch("version")
      assert_equal expected.sort_by { |entry| entry.fetch("name") }, written.fetch("functions")
    end
  end

  # JSON.parse keeps the order of the keys of the text, so this walk checks the bytes.
  def assert_canonical(value, key = nil)
    case value
    when Hash
      assert_equal value.keys.sort, value.keys
      value.each { |name, item| assert_canonical(item, name) }
    when Array
      assert_equal value.sort, value if key == "required"
      value.each { |item| assert_canonical(item) }
    end
  end

  def test_the_merged_manifest_has_the_canonical_bytes
    two = entry(name: "two-keys", args: entry.fetch("args").merge("required" => %w[text post-id]))
    with_manifest(JS.merge("functions" => JS.fetch("functions") + [two])) do
      text = Veneer::Functions.manifest_json([FixtureFunctions])
      written = JSON.parse(text)

      assert text.end_with?("}\n")
      assert_canonical(written)
      assert_equal %w[post-id text], written.fetch("functions").find { |item| item["name"] == "two-keys" }["args"]["required"]
    end
  end

  def test_a_name_in_both_manifests_is_an_error
    nothing = JS.merge("functions" => [JS.fetch("functions").first.merge("name" => "nothing")])
    with_manifest(nothing) do
      error = assert_raises(ArgumentError) { Veneer::Functions.table([FixtureFunctions]) }

      assert_equal "two server functions have the name nothing", error.message
    end
  end

  def test_with_no_js_manifest_the_table_has_only_the_host_functions
    assert_equal FixtureFunctions.functions.keys.sort, Veneer::Functions.table([FixtureFunctions]).keys.sort
  end

  def entry(**changes)
    JS.fetch("functions").first.merge(changes.transform_keys(&:to_s))
  end

  def schema(**properties)
    { "type" => "object", "properties" => properties.transform_keys(&:to_s), "required" => [],
      "additionalProperties" => false }
  end

  def test_the_reader_refuses_a_bad_manifest
    {
      [] => "a manifest must be an object",
      JS.merge("version" => 2) => "version must be 1",
      JS.merge("extra" => 1) => "a manifest has no key \"extra\"",
      { "version" => 1, "functions" => [entry(name: "echoJs")] } => "functions.0: name must be in kebab case",
      { "version" => 1, "functions" => [entry, entry] } => "two functions have the name echo-js",
      { "version" => 1, "functions" => [entry(runtime: "host")] } => "echo-js: runtime must be \"js\" in a JS manifest",
      { "version" => 1, "functions" => [entry(args: { "type" => "string" })] } =>
        "echo-js.args: args must be an object schema that cannot be null",
      { "version" => 1, "functions" => [entry(args: schema(postId: { "type" => "string" }))] } =>
        "echo-js.args: property \"postId\" must be in kebab case",
      { "version" => 1, "functions" => [entry(args: schema(at: { "type" => "date" }))] } =>
        "echo-js.args.properties.at: type must be one of string, integer, number, boolean, null, array, object, " \
        "or [<type>, \"null\"]",
      { "version" => 1, "functions" => [entry(result: { "type" => "string", "format" => "date" })] } =>
        "echo-js.result: a schema of type string has no key \"format\"",
      { "version" => 1, "functions" => [entry(result: { "type" => "string", "minLength" => 2, "maxLength" => 1 })] } =>
        "echo-js.result: minLength must not be more than maxLength",
      { "version" => 1, "functions" => [entry(result: { "type" => "array" })] } =>
        "echo-js.result: an array schema must have items",
      { "version" => 1, "functions" => [entry(result: { "enum" => [] })] } =>
        "echo-js.result: enum must be a list of values",
      { "version" => 1, "functions" => [entry(result: schema.merge("additionalProperties" => true))] } =>
        "echo-js.result: additionalProperties must be false",
      { "version" => 1, "functions" => [entry(result: schema.merge("required" => ["x"]))] } =>
        "echo-js.result: required has \"x\", not a property"
    }.each do |manifest, message|
      with_manifest(manifest) do |path|
        error = assert_raises(Veneer::ManifestError) { Veneer::Functions.table([]) }

        assert_equal "the JS manifest #{path} is not valid: #{message}", error.message
      end
    end
  end

  # JSON.parse of JS reads 1.0 as 1: a count of 1.0 is a count of 1.
  def test_the_reader_reads_a_number_with_a_fraction_of_zero_as_an_integer
    with_manifest({ "version" => 1, "functions" => [entry(result: { "type" => "string", "minLength" => 1.0 })] }) do
      assert_equal({ "type" => "string", "minLength" => 1 }, Veneer::Functions.table([]).fetch("echo-js").last.result)
    end
  end

  def test_a_file_that_is_not_there_or_not_json_is_an_error
    Dir.mktmpdir do |dir|
      missing = File.join(dir, "missing.json")
      Veneer.configure { |config| config.js_functions_manifest = missing }
      error = assert_raises(Veneer::ManifestError) { Veneer::Functions.table([]) }
      assert_match(/\Athe JS manifest #{Regexp.escape(missing)} cannot be read: /, error.message)

      bad = File.join(dir, "bad.json")
      File.write(bad, "{")
      Veneer.configure { |config| config.js_functions_manifest = bad }
      error = assert_raises(Veneer::ManifestError) { Veneer::Functions.table([]) }
      assert_match(/\Athe JS manifest #{Regexp.escape(bad)} is not JSON: /, error.message)
    end
  end

  def test_the_rake_task_merges_the_js_manifest
    Dir.mktmpdir do |dir|
      path = FunctionFixtures.js_manifest_file(dir)
      rakefile = File.join(dir, "Rakefile")
      File.write(rakefile, <<~RUBY)
        require "veneer/tasks"
        require #{File.expand_path("../support/fixture_functions", __dir__).inspect}
        Veneer.configure { |config| config.js_functions_manifest = #{path.inspect} }
      RUBY
      out = File.join(dir, "server-functions.json")
      lib = File.expand_path("../../lib", __dir__)

      output, status = Open3.capture2e(RbConfig.ruby, "-I", lib, "-S", "rake", "-f", rakefile,
                                       "veneer:functions", "OUT=#{out}")

      assert status.success?, output
      Veneer.configure { |config| config.js_functions_manifest = path }
      assert_equal Veneer::Functions.manifest_json([FixtureFunctions]), File.read(out)
      assert_includes File.read(out), %("runtime": "js")
    end
  end
end

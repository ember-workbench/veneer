# frozen_string_literal: true

require "test_helper"

# The schema check of Veneer::Schema: the parts that the shared call cases do not show.
class FunctionSchemaTest < Minitest::Test
  OBJECT = { "type" => "object", "additionalProperties" => false, "required" => ["n"],
             "properties" => { "n" => { "type" => "integer" }, "r" => { "type" => "number" } } }.freeze

  def test_an_integer_with_a_fraction_of_zero_is_an_integer
    assert_equal [true, { "n" => 2 }], Veneer::Schema.check_args(OBJECT, { "n" => 2.0 })
    assert_instance_of Integer, Veneer::Schema.check_args(OBJECT, { "n" => 2.0 }).last["n"]
  end

  def test_a_bound_of_a_message_is_a_js_number
    schema = { "type" => "number", "minimum" => 1.0 }

    assert_equal [false, { "" => ["must be 1 or more"] }], Veneer::Schema.check_args(schema, 0.5)
  end

  def test_the_result_keys_are_read_as_symbols_or_strings
    value = Veneer::Schema.shape_result(OBJECT, { n: 1, "r" => 0.5, "extra" => 1 })

    assert_equal({ "n" => 1, "r" => 0.5 }, value)
  end

  def test_an_absent_key_and_a_nil_key_of_a_result
    schema = { "type" => "object", "additionalProperties" => false, "required" => [],
               "properties" => { "a" => { "type" => %w[string null] }, "b" => { "type" => "string" } } }

    assert_equal({ "a" => nil }, Veneer::Schema.shape_result(schema, { a: nil }))
  end

  def test_a_result_that_does_not_match_raises
    error = assert_raises(Veneer::FunctionResultError) { Veneer::Schema.shape_result(OBJECT, { r: "x" }) }

    assert_equal "the value does not match the result schema: n, r", error.message
  end

  def test_json_writes_numbers_as_js_does
    assert_equal "[2,0.25,100000000000000000000,-1]", Veneer::Schema.json([2.0, 0.25, 1e20, -1.0])
  end
end

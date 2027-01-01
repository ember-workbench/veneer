# frozen_string_literal: true

require "test_helper"
require_relative "../support/island_markup_cases"

# Veneer.island_markup must give the same bytes as islandMarkup() of @veneer-ts/ssr. The expected
# markup is in test/support/island_markup_cases.rb. That file tells how to make it again with Node.
class IslandMarkupTest < Minitest::Test
  IslandMarkupCases::ALL.each do |name, entry|
    define_method("test_#{name.tr(" ,", "__")}") do
      markup = Veneer.island_markup(entry.fetch(:name), entry.fetch(:props), entry.fetch(:body))

      assert_equal entry.fetch(:markup), markup.to_str
    end
  end

  # The fixture of the tests of islandMarkup() in @veneer-ts/ssr. Node, Ruby and Python must give
  # the same bytes for each case. VENEER_ROOT sets the root of the monorepo.
  SHARED_FIXTURE = File.join(ENV.fetch("VENEER_ROOT") { File.expand_path("../../../..", __dir__) },
                             "packages/ssr/tests/fixtures/island-markup.json")

  def test_the_cases_of_the_shared_fixture_of_veneer_ts_ssr
    cases = JSON.parse(File.read(SHARED_FIXTURE, encoding: Encoding::UTF_8))

    refute_empty cases
    cases.each do |entry|
      markup = Veneer.island_markup(entry.fetch("name"), entry.fetch("props"), entry.fetch("body"))

      assert_equal entry.fetch("markup"), markup, entry.fetch("name")
    end
  end

  def test_the_props_have_the_escapes_of_the_state_tag
    props = { a: "</script>&    " }
    state = Veneer.state_tag({ props: }).to_str
    markup = Veneer.island_markup("Card", props, "").to_str

    assert_equal state.partition('{"props":').last.rpartition("}<").first,
                 markup.partition("data-veneer-props>").last.rpartition("</script>").first
  end

  def test_the_markup_is_utf_8
    markup = Veneer.island_markup("Card", { name: "café" }, "<p>café</p>")

    assert_equal Encoding::UTF_8, markup.encoding
    assert_predicate markup, :valid_encoding?
  end

  def test_a_symbol_is_a_name
    assert_equal Veneer.island_markup("PostCard", {}, ""), Veneer.island_markup(:PostCard, {}, "")
  end

  def test_string_keys_give_the_same_markup_as_symbol_keys
    assert_equal Veneer.island_markup("Card", { post: { title: "A" } }, ""),
                 Veneer.island_markup("Card", { "post" => { "title" => "A" } }, "")
  end

  INVALID_NAMES = [
    "", "1Card", "-Card", ".Card", "_Card", "Post Card", "Post\"Card", "Post'Card", "<script>",
    "Post/Card", "Post>Card", "PöstCard", "PostCard\n", "\nPostCard", "Post\nCard", "Post\u0000"
  ].freeze

  INVALID_NAMES.each_with_index do |name, index|
    define_method("test_refuses_the_invalid_name_#{index}") do
      error = assert_raises(ArgumentError) { Veneer.island_markup(name, {}, "") }

      assert_includes error.message, name.inspect
      assert_includes error.message, "[A-Za-z][A-Za-z0-9_.-]*"
    end
  end

  def test_refuses_a_name_that_is_not_a_string
    [nil, 42, ["PostCard"]].each do |name|
      assert_raises(ArgumentError) { Veneer.island_markup(name, {}, "") }
    end
  end

  def test_refuses_props_that_are_not_a_hash
    [[1, 2], "props", 1, nil, true].each do |props|
      error = assert_raises(ArgumentError) { Veneer.island_markup("Card", props, "") }

      assert_equal "the props of an island must be a Hash (a JSON object)", error.message
    end
  end

  def test_refuses_a_body_that_is_not_a_string
    error = assert_raises(ArgumentError) { Veneer.island_markup("Card", {}, nil) }

    assert_equal "the body of an island must be a String", error.message
  end

  def test_valid_names
    ["A", "z", "PostCard", "post-card", "post_card", "blog.PostCard", "A1", "a.b-c_d9"].each do |name|
      assert_equal name, Veneer.island_name(name)
    end
  end
end

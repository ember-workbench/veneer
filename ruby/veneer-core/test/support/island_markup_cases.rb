# frozen_string_literal: true

# The cases of test/veneer/island_markup_test.rb. Each case is a name, props and a body, and the
# markup that islandMarkup() of @veneer-ts/ssr makes for the same input. Veneer.island_markup
# must give the same bytes.
#
# The props hold strings, integers, booleans, nil, arrays and hashes only. Ruby writes a float in
# a different form (1.0 in Ruby, 1 in JS), and JS puts integer keys ("2") first in an object.
#
# To make the markup again, build the packages (pnpm build in the root of the monorepo), put
# Node 24 on the PATH, and run `bundle exec rake island_markup_fixtures`. The task sends each case
# to islandMarkup() in Node and prints the markup as a Ruby string. Copy it into this file.
module IslandMarkupCases
  ALL = {
    "a post card" => {
      name: "PostCard",
      props: { post: { title: "Hello", tags: %w[a b] } },
      body: "<article><h1>Hello</h1></article>",
      markup:
        "<div data-veneer-island=\"PostCard\"><script type=\"application/json\" data-veneer-props>{\"post\":{\"title\":\"Hello\",\"tags\":[\"a\",\"b\"]}}</script><div data-veneer-root><article><h1>Hello</h1></article></div></div>"
    },
    "an empty body and no props" => {
      name: "PostCard",
      props: {},
      body: "",
      markup:
        "<div data-veneer-island=\"PostCard\"><script type=\"application/json\" data-veneer-props>{}</script><div data-veneer-root></div></div>"
    },
    "props that try to close the script tag" => {
      name: "Comment",
      props: { html: "</script><!-- <b>&amp;</b> -->", lines: "a\u2028b\u2029c" },
      body: "",
      markup:
        "<div data-veneer-island=\"Comment\"><script type=\"application/json\" data-veneer-props>{\"html\":\"\\u003c/script\\u003e\\u003c!-- \\u003cb\\u003e\\u0026amp;\\u003c/b\\u003e --\\u003e\",\"lines\":\"a\\u2028b\\u2029c\"}</script><div data-veneer-root></div></div>"
    },
    "escapes and Unicode" => {
      name: "Card",
      props: {
        quote: "\"q\"",
        backslash: "a\\b",
        slash: "a/b",
        controls: "\u0000\u0001\b\t\n\v\f\r\u001f",
        delete: "\u007f",
        accents: "caf\u00e9",
        cjk: "\u65e5\u672c\u8a9e",
        emoji: "\u{1f600}"
      },
      body: "<p>caf\u00e9 \u65e5\u672c\u8a9e \u{1f600}</p>",
      markup:
        "<div data-veneer-island=\"Card\"><script type=\"application/json\" data-veneer-props>{\"quote\":\"\\\"q\\\"\",\"backslash\":\"a\\\\b\",\"slash\":\"a/b\",\"controls\":\"\\u0000\\u0001\\b\\t\\n\\u000b\\f\\r\\u001f\",\"delete\":\"\u007F\",\"accents\":\"caf\u00E9\",\"cjk\":\"\u65E5\u672C\u8A9E\",\"emoji\":\"\u{1F600}\"}</script><div data-veneer-root><p>caf\u00E9 \u65E5\u672C\u8A9E \u{1F600}</p></div></div>"
    },
    "nested props and each JSON type" => {
      name: "Table",
      props: {
        string: "text",
        zero: 0,
        negative: -42,
        large: 9_007_199_254_740_991,
        yes: true,
        no: false,
        none: nil,
        list: [1, "two", [3], { four: 4 }],
        empty_list: [],
        empty_object: {},
        nested: { a: { b: { c: "d" } } }
      },
      body: "<table></table>",
      markup:
        "<div data-veneer-island=\"Table\"><script type=\"application/json\" data-veneer-props>{\"string\":\"text\",\"zero\":0,\"negative\":-42,\"large\":9007199254740991,\"yes\":true,\"no\":false,\"none\":null,\"list\":[1,\"two\",[3],{\"four\":4}],\"empty_list\":[],\"empty_object\":{},\"nested\":{\"a\":{\"b\":{\"c\":\"d\"}}}}</script><div data-veneer-root><table></table></div></div>"
    },
    "a name with each kind of character" => {
      name: "x9.Y_z-w",
      props: { n: 1 },
      body: "<span>1</span>",
      markup:
        "<div data-veneer-island=\"x9.Y_z-w\"><script type=\"application/json\" data-veneer-props>{\"n\":1}</script><div data-veneer-root><span>1</span></div></div>"
    },
    "the body is HTML, as it is" => {
      name: "Note",
      props: { text: "a & b" },
      body: "<p class=\"note\">a &amp; b</p><!-- end -->",
      markup:
        "<div data-veneer-island=\"Note\"><script type=\"application/json\" data-veneer-props>{\"text\":\"a \\u0026 b\"}</script><div data-veneer-root><p class=\"note\">a &amp; b</p><!-- end --></div></div>"
    }
  }.freeze
end

# frozen_string_literal: true

# The cases of test/veneer/page_html_test.rb. Each case is a page (the head HTML, the body HTML
# and the state), the options of the document (assets, lang, root_id), and the document that
# pageHtml() of @veneer-ts/ssr makes for the same input. Veneer.page_html must give the same
# bytes. The test also reads the shared cases of @veneer-ts/ssr
# (packages/ssr/tests/fixtures/page-html.json).
#
# The props hold strings, integers, booleans, nil, arrays and hashes only. Ruby writes a float in
# a different form (1.0 in Ruby, 1 in JS), and JS puts integer keys ("2") first in an object.
#
# To make the documents again, build the packages (pnpm build in the root of the monorepo), put
# Node 24 on the PATH, and run `bundle exec rake page_html_fixtures`. The task sends each case to
# pageHtml() in Node and prints the document as a Ruby string. Copy it into this file.
module PageHtmlCases
  ALL = {
    "a page of the sidecar with a module script" => {
      page: {
        head: "<title>Hello</title>",
        body: "<main><h1>Hello</h1></main>",
        state: { "url" => "/posts/1", "props" => { "post" => { "title" => "Hello" } } }
      },
      options: { assets: { scripts: ["/assets/app.js"] } },
      html:
        "<!DOCTYPE html>\n<html>\n  <head>\n    <meta charset=\"utf-8\">\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n    <title>Hello</title>\n    <script type=\"module\" src=\"/assets/app.js\"></script>\n  </head>\n  <body><main><h1>Hello</h1></main><script type=\"application/json\" id=\"veneer-state\">{\"url\":\"/posts/1\",\"props\":{\"post\":{\"title\":\"Hello\"}}}</script></body>\n</html>\n"
    },
    "the fallback with no options" => {
      page: {
        head: "",
        body: "",
        state: { "url" => "/posts/1?tab=comments", "props" => { "post" => { "title" => "Hello", "tags" => %w[a b] } } }
      },
      options: {},
      html:
        "<!DOCTYPE html>\n<html>\n  <head>\n    <meta charset=\"utf-8\">\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  </head>\n  <body><script type=\"application/json\" id=\"veneer-state\">{\"url\":\"/posts/1?tab=comments\",\"props\":{\"post\":{\"title\":\"Hello\",\"tags\":[\"a\",\"b\"]}}}</script></body>\n</html>\n"
    },
    "props that try to close the script tag" => {
      page: { head: "", body: "", state: { url: "/", props: { a: "</script>&    " } } },
      options: {},
      html:
        "<!DOCTYPE html>\n<html>\n  <head>\n    <meta charset=\"utf-8\">\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  </head>\n  <body><script type=\"application/json\" id=\"veneer-state\">{\"url\":\"/\",\"props\":{\"a\":\"\\u003c/script\\u003e\\u0026 \\u2028 \\u2029\"}}</script></body>\n</html>\n"
    },
    "Unicode, two style sheets, HTML for the head and the body, lang and root_id" => {
      page: {
        head: "<title>Café</title><meta name=\"description\" content=\"日本語\">",
        body: "<main><p>café \u{1f600}</p></main>",
        state: { "url" => "/caf%C3%A9", "props" => { "name" => "café", "emoji" => "\u{1f600}" } }
      },
      options: {
        assets: {
          styles: ["/assets/app.css", "/assets/café.css"],
          scripts: ["/assets/app.js", "/assets/vendor.js?v=1&x=2"],
          head: "<link rel=\"icon\" href=\"/favicon.ico\">",
          body: "<script src=\"/legacy.js\"></script>"
        },
        lang: "fr",
        root_id: "app"
      },
      html:
        "<!DOCTYPE html>\n<html lang=\"fr\">\n  <head>\n    <meta charset=\"utf-8\">\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n    <title>Caf\u00E9</title><meta name=\"description\" content=\"\u65E5\u672C\u8A9E\">\n    <link rel=\"stylesheet\" href=\"/assets/app.css\">\n    <link rel=\"stylesheet\" href=\"/assets/caf\u00E9.css\">\n    <script type=\"module\" src=\"/assets/app.js\"></script>\n    <script type=\"module\" src=\"/assets/vendor.js?v=1&amp;x=2\"></script>\n    <link rel=\"icon\" href=\"/favicon.ico\">\n  </head>\n  <body><div id=\"app\"><main><p>caf\u00E9 \u{1F600}</p></main></div><script type=\"application/json\" id=\"veneer-state\">{\"url\":\"/caf%C3%A9\",\"props\":{\"name\":\"caf\u00E9\",\"emoji\":\"\u{1F600}\"}}</script><script src=\"/legacy.js\"></script></body>\n</html>\n"
    },
    "an empty lang and an empty root_id" => {
      page: { head: "", body: "<p>x</p>", state: { url: "/", props: {} } },
      options: { lang: "", root_id: "" },
      html:
        "<!DOCTYPE html>\n<html lang=\"\">\n  <head>\n    <meta charset=\"utf-8\">\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  </head>\n  <body><div id=\"\"><p>x</p></div><script type=\"application/json\" id=\"veneer-state\">{\"url\":\"/\",\"props\":{}}</script></body>\n</html>\n"
    }
  }.freeze
end

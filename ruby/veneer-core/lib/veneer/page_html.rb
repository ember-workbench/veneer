# frozen_string_literal: true

require_relative "configuration"
require_relative "result"
require_relative "state"

module Veneer
  # The keys of the assets of Veneer.page_html, as in PageAssets of @veneer-ts/ssr.
  ASSET_KEYS = %i[styles scripts head body].freeze
  private_constant :ASSET_KEYS

  # The escapes of a value in a double-quoted attribute.
  ATTRIBUTE_ESCAPES = { "&" => "&amp;", '"' => "&quot;", "<" => "&lt;", ">" => "&gt;" }.freeze
  private_constant :ATTRIBUTE_ESCAPES

  # The full HTML document of a page, for an adapter with no template engine (Veneer::Rack). It
  # has the same bytes as pageHtml() of @veneer-ts/ssr (packages/ssr/src/page.ts) for the same
  # input, and the shape of the layout "veneer" of veneer-rails:
  #
  #   <!DOCTYPE html>
  #   <html lang="LANG">
  #     <head>
  #       <meta charset="utf-8">
  #       <meta name="viewport" content="width=device-width, initial-scale=1">
  #       HEAD
  #       <link rel="stylesheet" href="STYLE">
  #       <script type="module" src="SCRIPT"></script>
  #       ASSETS HEAD
  #     </head>
  #     <body><div id="ROOT_ID">BODY</div>STATE TAG ASSETS BODY</body>
  #   </html>
  #
  # - page: an object with head, body and state, for example a Veneer::Result. HEAD and BODY are
  #   the HTML of the sidecar, as it is. The state tag is Veneer.state_tag(page.state).
  # - assets: the tags of the app (see Veneer::Configuration#assets). The default is
  #   Veneer.config.assets.
  # - lang: the lang attribute of <html>. Without it (nil), <html> has no lang.
  # - root_id: the id of a <div> around BODY. Without it (nil), BODY goes directly in <body>: the
  #   root element of the app is then <body>, as in the layout of veneer-rails.
  #
  # An empty part has no line. The body is on one line. The attributes escape &, ", < and >. The
  # document ends with a newline. Raises ArgumentError when a part does not have the right type.
  def self.page_html(page, assets: config.assets, lang: config.lang, root_id: config.root_id)
    assets = page_assets(assets)
    head = page_head(page, assets)
    body = page_body(page, root_id)
    html = lang.nil? ? "<html>" : %(<html lang="#{attribute(page_string(lang, "lang"))}">)

    [
      "<!DOCTYPE html>",
      html,
      "  <head>",
      '    <meta charset="utf-8">',
      '    <meta name="viewport" content="width=device-width, initial-scale=1">',
      *head.map { |part| "    #{part}" },
      "  </head>",
      "  <body>#{body}#{state_tag(page.state)}#{assets[:body]}</body>",
      "</html>",
      ""
    ].join("\n")
  end

  # The parts of <head> after the two meta lines, with no empty part.
  def self.page_head(page, assets)
    [
      page_string(page.head, "the head of the page"),
      *assets[:styles].map { |url| %(<link rel="stylesheet" href="#{attribute(url)}">) },
      *assets[:scripts].map { |url| %(<script type="module" src="#{attribute(url)}"></script>) },
      assets[:head]
    ].reject(&:empty?)
  end
  private_class_method :page_head

  def self.page_body(page, root_id)
    body = page_string(page.body, "the body of the page")
    root_id.nil? ? body : %(<div id="#{attribute(page_string(root_id, "root_id"))}">#{body}</div>)
  end
  private_class_method :page_body

  # The page for the browser only: the document of Veneer.page_html with no head HTML, an empty
  # body and the state tag with the props. It has the same bytes as fallbackPageHtml() of
  # @veneer-ts/ssr. state is { "url" => ..., "props" => ... }. The options are the options of
  # Veneer.page_html.
  def self.fallback_page_html(state, **options)
    page_html(Result.new(status: 200, head: "", body: "", headers: {}, state:), **options)
  end

  # True when url is a path on this site: it starts with one "/", and it has no backslash, no
  # space and no control character. A browser reads "//host/x" and "/\host/x" as a URL of a
  # different host. It is the rule of the sidecar (isPath in packages/ssr/src/parse.ts) and of
  # veneer-django, with the backslash of veneer-django.
  def self.site_path?(url)
    url.is_a?(String) && url.valid_encoding? && url.start_with?("/") && !url.start_with?("//") &&
      !url.include?("\\") && !url.match?(/[[:space:]]|[\x00-\x1f\x7f]/)
  end

  # The assets as a Hash with each key of ASSET_KEYS. Raises ArgumentError for an unknown key or
  # a value of the wrong type.
  def self.page_assets(assets)
    raise ArgumentError, 'assets must be a Hash, for example { scripts: ["/assets/app.js"] }' unless assets.is_a?(Hash)

    assets = assets.transform_keys(&:to_sym)
    unknown = assets.keys - ASSET_KEYS
    unless unknown.empty?
      raise ArgumentError, "assets has no key #{unknown.join(", ")}. The keys are #{ASSET_KEYS.join(", ")}."
    end

    %i[styles scripts].each { |key| check_urls(assets.fetch(key, []), key) }
    %i[head body].each { |key| page_string(assets.fetch(key, ""), "assets[:#{key}]") }
    { styles: [], scripts: [], head: "", body: "" }.merge(assets)
  end
  private_class_method :page_assets

  def self.check_urls(value, key)
    return if value.is_a?(Array) && value.all?(String)

    raise ArgumentError, "assets[:#{key}] must be an Array of Strings"
  end
  private_class_method :check_urls

  def self.page_string(value, what)
    raise ArgumentError, "#{what} must be a String" unless value.is_a?(String)

    value
  end
  private_class_method :page_string

  def self.attribute(value)
    value.gsub(/[&"<>]/, ATTRIBUTE_ESCAPES)
  end
  private_class_method :attribute
end

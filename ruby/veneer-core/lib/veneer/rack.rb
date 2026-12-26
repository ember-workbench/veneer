# frozen_string_literal: true

require_relative "configuration"
require_relative "errors"
require_relative "headers"
require_relative "render"
require_relative "page_html"

module Veneer
  # The adapter for each Rack framework: a plain Rack app, Sinatra, Roda, Hanami. It reads the
  # Rack env (a Hash) and gives a Rack response, [status, headers, body], as the Rack SPEC tells
  # (https://github.com/rack/rack/blob/main/SPEC.rdoc). It does not load the rack gem, and it
  # works with Rack 2.2 and Rack 3.
  #
  #   # config.ru
  #   require "veneer"
  #
  #   Veneer.configure { |config| config.assets = { scripts: ["/assets/app.js"] } }
  #   run ->(env) { Veneer::Rack.page(env, props: { post: { title: "Hello" } }) }
  #
  # In this module, ::Rack is the rack gem and Rack is Veneer::Rack.
  module Rack
    # The content type of a page.
    HTML = "text/html; charset=utf-8"

    # The headers of a result that the adapter writes itself: they describe the body or the
    # redirect. The adapter does not copy them.
    OWN_HEADERS = %w[location content-length content-type].freeze
    private_constant :OWN_HEADERS

    # Renders the page of the Ember app for the request of env. Returns a Rack response.
    #
    # - env: the Rack env of the request.
    # - props: the data of the page: a Hash of JSON values. The props are in the page source:
    #   send only data that the user may see.
    # - status: the HTTP status of the response. Without it, the status of the sidecar applies,
    #   for example 404 when no route of the app matches.
    # - assets, lang, root_id: the options of the document (see Veneer.page_html). The defaults
    #   come from the configuration.
    #
    # The sidecar gets the path and the query of the request (SCRIPT_NAME, PATH_INFO and
    # QUERY_STRING), the request headers of Veneer.config.forward_headers, and the props. The
    # response has the headers of the result and the document of Veneer.page_html, as
    # text/html. When the Ember app redirects, the response is the redirect (status 302 and the
    # location). The location must be a path on this site, else the method raises
    # Veneer::UnsafeRedirectError.
    #
    # When the sidecar is not available and Veneer.config.fallback is true, the response is the
    # document for the browser: an empty body and the state tag with the props. Its status is
    # 200, or the status argument. A warning goes to env["rack.logger"], or else to
    # env["rack.errors"]. When the fallback is false, the method raises Veneer::Unavailable.
    # When the sidecar refuses the request (4xx), the method raises Veneer::RenderError.
    #
    # When the Accept header asks for the props-only answer (Veneer.wants_props?), no request goes
    # to the sidecar: the response is Veneer.props_answer with the state of the page (the URL and
    # the props) and the status argument, or 200. The HTML page has the header Vary: Accept.
    #
    # When the request has the veneer-form cookie of a form post that failed, the sidecar gets
    # its form state as form (Veneer::Form.read_cookie), the state gets it after the props, and
    # the response deletes the cookie (Veneer::Form.delete_cookie), also when its value is bad.
    # On HTTPS (rack.url_scheme), the cookie is __Host-veneer-form, and a plain veneer-form does
    # not count; on HTTP, only veneer-form counts.
    #
    # When the URL of the request is not a path on this site (for example "//host/x"), the
    # response is 404 and no request goes to the sidecar. The response to a HEAD request has no
    # body.
    def self.page(env, props: {}, status: nil, assets: Veneer.config.assets, lang: Veneer.config.lang,
                  root_id: Veneer.config.root_id)
      raise ArgumentError, "Veneer::Rack.page: props must be a Hash" unless props.is_a?(Hash)

      url = fullpath(env)
      return not_found(env) unless Veneer.site_path?(url)

      form = Veneer::Form.read_cookie(env["HTTP_COOKIE"], secure: secure?(env))
      state = { "url" => url, "props" => props, "form" => form }.compact
      return props_only(env, state, status || 200) if Veneer.wants_props?(env["HTTP_ACCEPT"])

      result = render(env, url:, props:, form:)
      headers = delete_form_cookie(env, result.headers.except(*OWN_HEADERS))
      return redirect(result, headers) if result.redirect?

      # The same URL gives the props-only answer for another Accept header.
      headers = headers.merge("content-type" => HTML, "vary" => vary_accept(headers["vary"].to_s))
      result = result.with(state: result.state.merge("form" => form)) if form
      [status || result.status, headers, body(env) { Veneer.page_html(result, assets:, lang:, root_id:) }]
    end

    # The props-only answer, with no request to the sidecar.
    def self.props_only(env, state, status)
      status, headers, json = Veneer.props_answer(state, status)
      [status, delete_form_cookie(env, headers), body(env) { json }]
    end
    private_class_method :props_only

    # The result of the sidecar, or the result of the fallback with a warning in the log.
    def self.render(env, **request)
      Veneer.render_page(headers: Veneer.forwarded_headers(env), **request) do |error|
        warn_log(env, "veneer: the sidecar is not available (#{error.message}). " \
                      "The page renders in the browser only.")
      end
    end
    private_class_method :render

    # True for an HTTPS request, as Veneer::Rack::Functions tells it.
    def self.secure?(env)
      env["rack.url_scheme"] == "https"
    end
    private_class_method :secure?

    # The Vary header with Accept, one time. "*" stays "*", as in vary_accept() of the Python core.
    def self.vary_accept(vary)
      names = vary.split(",").map { |name| name.strip.downcase }
      return vary if names.intersect?(%w[accept *])

      vary.strip.empty? ? "Accept" : "#{vary}, Accept"
    end
    private_class_method :vary_accept

    # The headers with the Set-Cookie value that deletes the veneer-form cookie of the scheme, when
    # the request has that cookie (also with a bad value).
    def self.delete_form_cookie(env, headers)
      return headers unless Veneer::Form.cookie?(env["HTTP_COOKIE"], secure: secure?(env))

      existing = headers["set-cookie"]
      # shortcut: a Set-Cookie of the sidecar too gives an Array (Rack 3); Rack 2 needs a String
      # with a newline. Change it if a Rack 2 app sets cookies from the Ember app.
      delete = Veneer::Form.delete_cookie(secure: secure?(env))
      headers.merge("set-cookie" => existing ? [*existing, delete] : delete)
    end
    private_class_method :delete_form_cookie

    # Renders one island for the request of env: the markup of Veneer.island_markup with the
    # server HTML of the component. Use it in each template engine (ERB, Haml, Slim, Hanami
    # views). Veneer::Rack::Helpers#veneer_island calls it.
    #
    # - name: the name of the island in the sidecar module, for example "PostCard".
    # - props: the args of the component: a Hash of JSON values.
    #
    # The sidecar gets the request headers of Veneer.config.forward_headers. When the sidecar is
    # not available and Veneer.config.fallback is true, the method gives the markup with an
    # empty body, and a warning goes to the log of env (see page). When the fallback is false,
    # it raises Veneer::Unavailable. When the sidecar refuses the request (4xx), for example for
    # an unknown island, it raises Veneer::RenderError. Raises ArgumentError for a bad name or
    # props that are not a Hash, before it sends a request.
    def self.island(env, name, props = {})
      name = Veneer.island_name(name)
      Veneer.render_island(name:, props:, headers: Veneer.forwarded_headers(env)) do |error|
        warn_log(env, "veneer: the sidecar is not available (#{error.message}). " \
                      "The island #{name} renders in the browser only.")
      end
    end

    # The path and the query of the request, as Rack::Request#fullpath gives them.
    def self.fullpath(env)
      path = "#{env['SCRIPT_NAME']}#{env['PATH_INFO']}"
      query = env["QUERY_STRING"].to_s
      query.empty? ? path : "#{path}?#{query}"
    end
    private_class_method :fullpath

    def self.redirect(result, headers)
      unless Veneer.site_path?(result.location)
        raise UnsafeRedirectError,
              "the sidecar sent a redirect that is not a path on this site: #{result.location.inspect}"
      end

      headers["location"] = result.location
      [result.status, headers, []]
    end
    private_class_method :redirect

    def self.not_found(env)
      [404, { "content-type" => "text/plain; charset=utf-8" }, body(env) { "Not Found" }]
    end
    private_class_method :not_found

    # The body of a response: the String of the block, or no String for a HEAD request (the Rack
    # SPEC: the body of the response to a HEAD request is empty).
    def self.body(env)
      env["REQUEST_METHOD"] == "HEAD" ? [] : [yield]
    end
    private_class_method :body

    # The logger of the env (rack.logger) when it has one, else the error stream of the server
    # (rack.errors, which each Rack env has).
    def self.warn_log(env, message)
      logger = env["rack.logger"]
      if logger.respond_to?(:warn)
        logger.warn(message)
      else
        env["rack.errors"]&.puts(message)
      end
    end
    private_class_method :warn_log

    # The template helpers for a Rack framework. Include the module in the class of a view or of
    # an app that has the Rack env as #env (Sinatra, Roda) or the request as #request (Hanami
    # views).
    #
    #   # Sinatra
    #   helpers Veneer::Rack::Helpers
    #   get("/posts/:id") { render_veneer(props: { post: Post.find(params[:id]).to_h }) }
    #
    #   # views/post.erb
    #   <%= veneer_island "PostCard", post: @post.to_h %>
    module Helpers
      # The markup of one island. See Veneer::Rack.island.
      def veneer_island(name, props = {})
        Veneer::Rack.island(veneer_env, name, props)
      end

      # The Rack response of the page. See Veneer::Rack.page.
      def render_veneer(props: {}, status: nil, assets: Veneer.config.assets, lang: Veneer.config.lang,
                        root_id: Veneer.config.root_id)
        Veneer::Rack.page(veneer_env, props:, status:, assets:, lang:, root_id:)
      end

      private

      def veneer_env
        return env if respond_to?(:env, true)
        return request.env if respond_to?(:request, true)

        raise NoMethodError, "Veneer::Rack::Helpers needs #env (the Rack env) or #request (with #env) in #{self.class}"
      end
    end
  end
end

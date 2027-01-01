# frozen_string_literal: true

require_relative "configuration"
require_relative "functions"

module Veneer
  module Rack
    # A Rack middleware that serves the server functions of the classes at
    # POST /_veneer/fn/<name>, for a plain Rack app, Sinatra, Roda or Hanami:
    #
    #   # config.ru
    #   require "veneer"
    #   require_relative "functions/comment_functions"
    #
    #   Veneer.configure { |config| config.allowed_origins = ["https://blog.example"] }
    #
    #   use Veneer::Rack::Functions, CommentFunctions   # POST /_veneer/fn/<name>
    #   run App
    #
    # The checks, in order: the Origin header must be there, and must be the site (the scheme
    # and the Host of the request) or an origin of Veneer.config.allowed_origins (403). The header
    # Veneer-Function: 1 must be there (403). Then the checks of Veneer::Functions.answer. Each
    # answer is JSON, with Cache-Control: no-store.
    #
    # A form post (Content-Type application/x-www-form-urlencoded) needs the Origin check only:
    # a plain HTML form cannot send Veneer-Function. Then the checks of
    # Veneer::Functions.form_answer: with Veneer-Function: 1 the answer is JSON, else a 303 to the
    # return path (the veneer-form cookie on a 422 or a 500: __Host-veneer-form with Secure on
    # HTTPS). A request that is not a POST under the path goes to the app. A function gets the Rack
    # env as env.
    #
    # When a function raises, the message and the backtrace go to env["rack.logger"] (error),
    # or else to env["rack.errors"]. The answer does not contain them.
    #
    # A function of Veneer.config.js_functions_manifest goes to the sidecar after the same checks
    # (see Veneer::JsFunctions.forward). context: gets the Rack env and gives the context of the
    # call: a Hash of JSON values, for example ->(env) { { user: env["warden"].user&.id } }. The
    # default gives {}.
    class Functions
      # The path prefix of the functions. Change it with path:.
      PATH = "/_veneer/fn/"

      def initialize(app, *classes, path: PATH, context: ->(_env) { {} })
        @app = app
        @table = Veneer::Functions.table(classes)
        @path = path
        @context = context
      end

      def call(env)
        path = env["PATH_INFO"].to_s
        return @app.call(env) unless env["REQUEST_METHOD"] == "POST" && path.start_with?(@path)

        name = path.delete_prefix(@path)
        return forbidden unless allowed_origin?(env)
        return form_answer(env, name) if Veneer::Form.content_type?(env["CONTENT_TYPE"])

        env["HTTP_VENEER_FUNCTION"] == "1" ? json(*answer(env, name)) : forbidden
      end

      private

      def json(status, text)
        [status, Veneer::Functions::HEADERS.dup, [text]]
      end

      def forbidden
        json(*Veneer::Functions.refusal(403, "forbidden"))
      end

      # A form post: the Origin is enough, a plain HTML form cannot send Veneer-Function.
      def form_answer(env, name)
        status, headers, body = Veneer::Functions.form_answer(
          @table, name:, input: env["rack.input"], js: env["HTTP_VENEER_FUNCTION"] == "1",
                  secure: env["rack.url_scheme"] == "https", log: ->(text) { log(env, text) },
                  context: -> { @context.call(env) }
        ) { |klass| klass.new(env:) }
        [status, headers, body.empty? ? [] : [body]]
      end

      def answer(env, name)
        Veneer::Functions.answer(@table, name:, content_type: env["CONTENT_TYPE"], input: env["rack.input"],
                                         log: ->(text) { log(env, text) },
                                         context: -> { @context.call(env) }) { |klass| klass.new(env:) }
      end

      # True when the Origin header is the site or an origin of the configuration. A request with
      # no Origin header is refused.
      def allowed_origin?(env)
        origin = env["HTTP_ORIGIN"]
        return false if origin.nil?

        site = env["HTTP_HOST"] && "#{env["rack.url_scheme"]}://#{env["HTTP_HOST"]}"
        origin == site || Veneer.config.allowed_origins.include?(origin)
      end

      def log(env, text)
        logger = env["rack.logger"]
        logger.respond_to?(:error) ? logger.error(text) : env["rack.errors"]&.puts(text)
      end
    end
  end
end

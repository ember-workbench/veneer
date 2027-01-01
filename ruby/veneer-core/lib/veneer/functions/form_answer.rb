# frozen_string_literal: true

require_relative "../form"
require_relative "../js_functions"
require_relative "../schema"

module Veneer
  # The answer to a form post of a server function. The answer to a JSON call is in functions.rb.
  class Functions
    class << self
      # The answer to a form post (Content-Type application/x-www-form-urlencoded) after the
      # Origin check of the host: [status, headers, body]. The checks, in the order of the "about"
      # of form-calls.json: the size (413), the form body (400), the CSRF token (403: csrf_ok gets
      # the fields), the name (404), the args (422), then the run (500). With js (the header
      # Veneer-Function: 1), the answer is the JSON of #answer. Else it is a 303 to the return
      # path, with the veneer-form cookie on a 422 or a 500 (Secure when secure). 400, 403, 404
      # and 413 are always JSON. csrf_field is the CSRF field that the args leave out.
      def form_answer(table, name:, input:, js:, secure:, log:, csrf_field: nil, csrf_ok: ->(_fields) { true },
                      context: -> { {} }, &instance)
        fields, refused = form_fields(input, csrf_ok)
        return json_answer(*refused) if refused

        klass, definition = entry(table, name)
        return json_answer(*refusal(404, "not-found")) unless definition

        ok, value = Veneer::Schema.check_args(definition.args, Veneer::Form.args(definition.args, fields, csrf_field))
        status, json = if !ok then invalid(value)
                       elsif klass == :js then Veneer::JsFunctions.forward(definition, value, context, log)
                       else run(definition, instance.call(klass), value, log)
                       end
        return json_answer(status, json) if js

        error = ok ? { "kind" => "failed" } : { "kind" => "invalid", "fields" => value }
        cookie = form_cookie(definition, error, fields, csrf_field, secure) unless status == 200
        form_redirect(fields, cookie)
      end

      private

      def json_answer(status, json)
        [status, HEADERS.dup, json]
      end

      # [fields, nil] of a form post, or [nil, refusal]: the size, the form body, the CSRF token.
      def form_fields(input, csrf_ok)
        bytes = read_limited(input)
        return [nil, refusal(413, "invalid")] unless bytes

        fields = Veneer::Form.parse_body(bytes)
        return [nil, refusal(400, "invalid")] unless fields

        csrf_ok.call(fields) ? [fields, nil] : [nil, refusal(403, "forbidden")]
      end

      # The veneer-form cookie of a form post that failed.
      def form_cookie(definition, error, fields, csrf_field, secure)
        values = Veneer::Form.values(definition.args, fields, csrf_field)
        Veneer::Form.cookie({ "name" => definition.name, "error" => error, "values" => values }, secure:)
      end

      # The 303 of a form post to the return path, with the veneer-form cookie when error is set.
      def form_redirect(fields, cookie)
        path = Veneer::Form.return_path(fields.reverse.find { |field, _| field == "_veneer_return" }&.last)
        headers = { "location" => path, "cache-control" => "no-store" }
        headers["set-cookie"] = cookie if cookie
        [303, headers, ""]
      end
    end
  end
end

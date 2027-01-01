# frozen_string_literal: true

require "json"
require_relative "client"
require_relative "errors"
require_relative "js_manifest"
require_relative "schema"

module Veneer
  # The JS functions of the sidecar (veneer-sidecar --functions): the table of the JS manifest
  # (config.js_functions_manifest, read by js_manifest.rb) and the forward of a call to POST
  # /function of the sidecar.
  # packages/ssr/tests/fixtures/function-forward.json is the reference.
  module JsFunctions
    FAILED = [500, '{"ok":false,"error":{"kind":"failed"}}'].freeze

    # The functions of the JS manifest at path: a Hash of the kebab name to a
    # Veneer::Functions::Definition with no run block. {} for no path. The reader keeps the last
    # file in memory, until its path or its modification time changes. Raises Veneer::ManifestError
    # when the file cannot be read, is not JSON or is not a JS manifest.
    def self.table(path)
      return {} if path.nil?

      key = [path, File.mtime(path)]
      @cache = [key, read(path)] unless @cache&.first == key
      @cache.last
    rescue SystemCallError => e
      raise ManifestError, "the JS manifest #{path} cannot be read: #{e.message}"
    end

    # The answer to a call of a JS function after each check of the host: [status, JSON].
    # context gives the context of the app (a Hash). The sidecar gets
    # {"name", "args" (the checked args, in kebab case), "context"} with the token. Its answer goes
    # to the client when it is the contract (contract_answer?). Each other answer, a failure of
    # the connection, a time limit (config.function_timeout) or a context that is not a Hash gives
    # 500 failed and one line to log, with no token.
    def self.forward(definition, args, context, log)
      name = definition.name
      value = context.call
      unless value.is_a?(Hash)
        log.call("veneer: the context of the server function #{name} is not a JSON object (#{value.class})")
        return FAILED
      end

      send_call({ "name" => name, "args" => args, "context" => value }, log)
    rescue Unavailable => e
      log.call("veneer: the sidecar call of the server function #{name} failed: #{e.message}")
      FAILED
    rescue StandardError => e
      log.call("veneer: the server function #{name} failed: #{e.class}: #{e.message}")
      FAILED
    end

    # Sends the call to the sidecar. The answer goes to the client when it is the contract.
    def self.send_call(call, log)
      body = Schema.json(call)
      status, text = Client.new(timeout: Veneer.config.function_timeout).function(body)
      return [status, text] if contract_answer?(status, text)

      log.call("veneer: the sidecar answered #{status} for the server function #{call["name"]}")
      FAILED
    end
    private_class_method :send_call

    # True when text is the body of the contract for status: 200 {"ok": true, "value", "refresh"},
    # 404 not-found, 422 invalid with the fields, 500 failed (isContractAnswer of the fixture).
    def self.contract_answer?(status, text)
      body = parse(text)
      return false unless body.is_a?(Hash)

      keys = body.keys.sort
      return ok_answer?(keys, body) if status == 200

      error = body["error"]
      return false unless keys == %w[error ok] && body["ok"] == false && error.is_a?(Hash)

      error_answer?(status, error)
    end

    def self.ok_answer?(keys, body)
      keys == %w[ok refresh value] && body["ok"] == true && [true, false].include?(body["refresh"])
    end

    def self.error_answer?(status, error)
      kinds = { 404 => "not-found", 500 => "failed" }
      return error.keys == ["kind"] && error["kind"] == kinds[status] if kinds.key?(status)

      status == 422 && error.keys.sort == %w[fields kind] && error["kind"] == "invalid" && messages?(error["fields"])
    end

    def self.messages?(fields)
      fields.is_a?(Hash) && fields.values.all? { |list| list.is_a?(Array) && list.all?(String) }
    end

    def self.parse(text)
      text.valid_encoding? ? JSON.parse(text) : nil
    rescue JSON::ParserError
      nil
    end

    private_class_method :parse, :messages?
  end

  # The functions of config.js_functions_manifest (see Veneer::JsFunctions.table).
  def self.js_functions
    JsFunctions.table(config.js_functions_manifest)
  end
end

# frozen_string_literal: true

require "timeout"

# The real render sidecar of @veneer-ts/ssr, in a Node process, with the blog app of the tests of
# the package. It listens on 127.0.0.1 and a free port. Build the packages first: pnpm build in
# the root of the monorepo. VENEER_NODE sets the node command, and VENEER_ROOT sets the root of
# the monorepo.
class NodeSidecar
  ROOT = ENV.fetch("VENEER_ROOT") { File.expand_path("../../../..", __dir__) }
  CLI = File.join(ROOT, "packages/ssr/dist/cli.js")
  APP = File.join(ROOT, "packages/ssr/tests/fixtures/blog-app.mjs")
  START_SECONDS = 30

  # The token of the sidecar of .with_token.
  TOKEN = "e2e-sidecar-token-0123456789abcdef0123"

  attr_reader :url

  # Starts one sidecar for all the tests of the process, and stops it at the end.
  def self.instance
    @instance ||= start.tap { |sidecar| Minitest.after_run { sidecar.stop } }
  end

  # Starts one sidecar that needs TOKEN (VENEER_SIDECAR_TOKEN) for all the tests of the process,
  # and stops it at the end.
  def self.with_token
    @with_token ||= start(token: TOKEN).tap { |sidecar| Minitest.after_run { sidecar.stop } }
  end

  # Starts a sidecar. With no token, the sidecar gets no VENEER_SIDECAR_TOKEN, also when the
  # environment of the tests has one.
  def self.start(token: nil)
    raise "#{CLI} is not there. Run pnpm build in #{ROOT}." unless File.exist?(CLI)

    node = ENV.fetch("VENEER_NODE", "node")
    env = { "VENEER_SIDECAR_TOKEN" => token }
    io = IO.popen([env, node, CLI, APP, "--port", "0"], err: %i[child out], external_encoding: Encoding::UTF_8)
    new(io, read_url(io))
  rescue Errno::ENOENT
    raise "The command #{node.inspect} is not there. Put Node 24 on the PATH, or set VENEER_NODE."
  end

  def self.read_url(io)
    output = +""
    Timeout.timeout(START_SECONDS) do
      while (line = io.gets)
        output << line
        return Regexp.last_match(1) if line =~ %r{listening on (http://127\.0\.0\.1:\d+)}
      end
    end
    raise "The sidecar stopped before it listened:\n#{output}"
  rescue Timeout::Error
    raise "The sidecar did not listen in #{START_SECONDS} seconds:\n#{output}"
  end

  def initialize(io, url)
    @io = io
    @url = url
  end

  def stop
    Process.kill("TERM", @io.pid)
    @io.close
  rescue Errno::ESRCH, IOError
    # The process stopped already.
  end
end

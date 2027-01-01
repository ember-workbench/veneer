# frozen_string_literal: true

require "json"
require "socket"

# A small HTTP server in the test process, on 127.0.0.1 and a free port. It acts as the render
# sidecar: it keeps each request, and it sends the answer that the test sets with #answer.
class FakeSidecar
  Request = Data.define(:http_method, :path, :headers, :body) do
    def json = JSON.parse(body)
  end

  def initialize
    @server = TCPServer.new("127.0.0.1", 0)
    @requests = []
    @lock = Mutex.new
    @workers = []
    @answer = ->(_request) { [200, { "content-type" => "application/json" }, "{}"] }
    @thread = Thread.new { serve }
  end

  def port = @server.addr[1]

  def url = "http://127.0.0.1:#{port}"

  def requests = @lock.synchronize { @requests.dup }

  # Sets the answer. The block gets the Request and returns [status, headers, body].
  def answer(&block)
    @answer = block
  end

  # Sets an answer with a JSON body.
  def answer_json(status, value)
    answer { [status, { "content-type" => "application/json; charset=utf-8" }, JSON.generate(value)] }
  end

  def stop
    @server.close unless @server.closed?
    @thread.join(1)
    @workers.each(&:kill)
  end

  private

  def serve
    loop do
      socket = @server.accept
      @workers << Thread.new(socket) { |client| handle(client) }
    end
  rescue IOError, SystemCallError
    # #stop closed the server.
  end

  def handle(socket)
    request = read_request(socket)
    return unless request

    @lock.synchronize { @requests << request }
    status, headers, body = @answer.call(request)
    socket.write(response(status, headers, body))
  rescue IOError, SystemCallError
    # The client closed the connection, for example after its timeout.
  ensure
    socket.close
  end

  def read_request(socket)
    line = socket.gets or return
    http_method, path, = line.split(" ", 3)
    headers = {}
    while (header = socket.gets) && header != "\r\n"
      name, value = header.split(":", 2)
      headers[name.strip.downcase] = value.strip
    end
    body = socket.read(headers.fetch("content-length", "0").to_i).to_s
    Request.new(http_method:, path:, headers:, body: body.force_encoding(Encoding::UTF_8))
  end

  def response(status, headers, body)
    body = body.b
    lines = ["HTTP/1.1 #{status} Fake"]
    headers.merge("content-length" => body.bytesize.to_s, "connection" => "close")
           .each { |name, value| lines << "#{name}: #{value}" }
    "#{lines.join("\r\n")}\r\n\r\n".b + body
  end
end

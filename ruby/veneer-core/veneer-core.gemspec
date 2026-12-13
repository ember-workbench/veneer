# frozen_string_literal: true

require_relative "lib/veneer/version"

Gem::Specification.new do |spec|
  spec.name = "veneer-core"
  spec.version = Veneer::VERSION
  spec.authors = ["Joe Gaudet"]
  spec.summary = "Server rendering of Ember apps for each Ruby host, through the Veneer render sidecar."
  spec.description = <<~TEXT.tr("\n", " ").strip
    The core of the Ruby adapters of Veneer: the client of the render sidecar, the state script,
    the markup of an island, the page document and the fallback. It has no framework
    dependency. Veneer::Rack renders a page and an island for each Rack framework (Sinatra,
    Roda, Hanami or a plain Rack app). The gem veneer-rails adds Rails. Load it with
    require "veneer".
  TEXT
  spec.homepage = "https://ember-workbench.dev/veneer/"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.2"

  spec.metadata = {
    "homepage_uri" => spec.homepage,
    "source_code_uri" => "https://github.com/ember-workbench/veneer/tree/main/ruby/veneer-core",
    "bug_tracker_uri" => "https://github.com/ember-workbench/veneer/issues",
    "rubygems_mfa_required" => "true"
  }

  spec.files = Dir["lib/**/*.rb", "README.md", "LICENSE"]
  spec.require_paths = ["lib"]

  # No runtime dependency: the gem uses the Ruby standard library only. Veneer::Rack reads the
  # Rack env (a Hash, see the Rack SPEC) and returns a Rack response, so it does not load Rack.
end

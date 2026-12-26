# frozen_string_literal: true

# The version of the core gem: veneer-rails has the same version.
require_relative "../veneer-core/lib/veneer/version"

Gem::Specification.new do |spec|
  spec.name = "veneer-rails"
  spec.version = Veneer::VERSION
  spec.authors = ["Joe Gaudet"]
  spec.summary = "Server rendering of Ember apps for Rails, through the Veneer render sidecar."
  spec.description = <<~TEXT.tr("\n", " ").strip
    The Rails adapter of Veneer. A controller loads the data for a page and sends it as props
    to the Veneer render sidecar. The sidecar renders the Ember app in Node. The gem writes the
    HTML and the state of the page into a Rails layout.
  TEXT
  spec.homepage = "https://ember-workbench.dev/veneer/"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.2"

  spec.metadata = {
    "homepage_uri" => spec.homepage,
    "source_code_uri" => "https://github.com/ember-workbench/veneer/tree/main/ruby/veneer-rails",
    "bug_tracker_uri" => "https://github.com/ember-workbench/veneer/issues",
    "rubygems_mfa_required" => "true"
  }

  spec.files = Dir["lib/**/*.rb", "app/controllers/**/*.rb", "app/views/**/*.erb", "README.md", "LICENSE"]
  spec.require_paths = ["lib"]

  # The core gem veneer-core (ruby/veneer-core) has the client, the state tag, the island markup
  # and the fallback. It uses the Ruby standard library only. The controller concern, the layout
  # helpers and veneer_island use Action Pack. The engine (the controller of the server functions
  # and the rake task) uses Railties.
  spec.add_dependency "veneer-core", Veneer::VERSION
  spec.add_dependency "actionpack", ">= 7.1"
  spec.add_dependency "railties", ">= 7.1"
end

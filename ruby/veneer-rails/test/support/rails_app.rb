# frozen_string_literal: true

ENV["RAILS_ENV"] ||= "test"

require "logger"
require "stringio"
require "rails"
require "action_controller/railtie"
require "veneer-rails"
require_relative "../../../veneer-core/test/support/fixture_functions"
require_relative "../../../veneer-core/test/support/function_fixtures"

# The six functions of function-calls.json. create_comment calls current_user, a private method
# of the controller, as an app does.
class RailsFixtureFunctions < FixtureFunctions
  function :create_comment do
    params do
      integer :post_id, min: 1
      string :body, min: 1, max: 2000
    end
    returns do
      integer :id
      string :body
    end
    run do |post_id:, body:|
      raise "no current user" unless current_user == "ann" && post_id.is_a?(Integer)

      refresh!
      { id: 3, body: }
    end
  end
end

# A small Rails app for the tests of Veneer::Rendering. Its views are in test/support/rails_app.
module VeneerTestApp
  LOG = StringIO.new

  class Application < Rails::Application
    config.root = File.expand_path("rails_app", __dir__)
    config.eager_load = false
    config.logger = Logger.new(LOG)
    config.secret_key_base = "veneer-test-#{"0" * 52}"
    config.hosts.clear
    config.consider_all_requests_local = true
    config.action_dispatch.show_exceptions = :none
    config.active_support.deprecation = :raise
    # As in the test environment of a new Rails app. The tests of the server functions turn it on.
    config.action_controller.allow_forgery_protection = false

    routes.append do
      veneer_functions RailsFixtureFunctions
      # The cases of props-answers.json (props_test.rb): the header X-Props-Case selects a case.
      get "/posts/:id", to: "props#show", constraints: ->(request) { request.headers["X-Props-Case"] }
      get "/posts/:id", to: "posts#show"
      get "/presented", to: "posts#presented"
      get "/invalid", to: "posts#invalid"
      get "/form", to: "posts#form"
      get "/custom", to: "posts#custom"
      get "/bare", to: "posts#bare"
      get "/islands/show", to: "islands#show"
      get "/islands/presented", to: "islands#presented"
      get "/islands/unknown", to: "islands#unknown"
      get "/islands/bad_name", to: "islands#bad_name"
      get "/islands/bad_props", to: "islands#bad_props"
      # A catch-all route, as an Ember app has: the header X-Catch-All turns it on (props_test.rb).
      get "*rest", to: "posts#show", format: false, constraints: ->(request) { request.headers["X-Catch-All"] }
    end
  end
end

# The ApplicationController of an app: Veneer::FunctionsController inherits from it.
class ApplicationController < ActionController::Base
  protect_from_forgery with: :exception
  wrap_parameters format: [:json]

  private

  def current_user = "ann"
end

VeneerTestApp::Application.initialize!

# An object that a serializer gem gives: Rails converts it with #as_json.
class PostPresenter
  def initialize(title) = @title = title

  def as_json(*) = { "title" => @title, "presented" => true }
end

class PostsController < ApplicationController
  include Veneer::Rendering

  def show
    render_veneer(props: { post: { title: "From Rails", tags: %w[a b] } })
  end

  def presented
    render_veneer(props: { post: PostPresenter.new("Shown") })
  end

  def invalid
    render_veneer(props: [1, 2])
  end

  def form
    render_veneer(props: { errors: ["title is empty"] }, status: 422)
  end

  def custom
    render_veneer(props: { n: 1 }, layout: "custom")
  end

  def bare
    render_veneer(layout: false)
  end
end

# The page action of each case of props-answers.json. The case gives the props, the status and the
# CSRF token of the state.
class PropsController < ApplicationController
  include Veneer::Rendering

  def show
    entry = PropsCases::ALL.fetch(Integer(request.headers["X-Props-Case"]))
    status = entry.fetch("status") == 200 ? nil : entry.fetch("status")
    render_veneer(props: entry.fetch("state").fetch("props"), status:)
  end

  private

  def props_csrf = PropsCases::ALL.fetch(Integer(request.headers["X-Props-Case"])).fetch("state")["csrf"]

  # A case with a token is a page of an app with forgery protection, with that token.
  def protect_against_forgery? = !props_csrf.nil?

  def form_authenticity_token(**) = props_csrf
end

module PropsCases
  ALL = FunctionFixtures.json("props-answers.json").fetch("answers")
end

# A controller with no Veneer::Rendering: veneer_island is a helper of each view.
class IslandsController < ActionController::Base
  def show
    @post = { title: "From Rails", tags: %w[a b] }
  end

  def presented
    render inline: '<%= veneer_island "PostCard", post: PostPresenter.new("Shown") %>'
  end

  def unknown
    render inline: '<%= veneer_island "Nope" %>'
  end

  def bad_name
    render inline: '<%= veneer_island "Post Card" %>'
  end

  def bad_props
    render inline: '<%= veneer_island "PostCard", [1, 2] %>'
  end
end

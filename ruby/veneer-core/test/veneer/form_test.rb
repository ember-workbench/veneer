# frozen_string_literal: true

require "test_helper"
require_relative "../support/function_fixtures"

# The parts of the form post (Veneer::Form): a port of the form part of
# packages/ssr/src/functions.ts. The cookie reader runs each "pageCookie" case of form-calls.json.
# rack_form_test.rb runs the "cases" through the middleware.
class FormTest < Minitest::Test
  FormFixtures::FIXTURE.fetch("pageCookie").each do |entry|
    define_method("test_page_cookie_#{entry.fetch("name")}") do
      form = Veneer::Form.read_cookie(entry.fetch("cookie"), secure: entry.fetch("secure", false))

      if entry.fetch("form").nil?
        assert_nil form
      else
        assert_equal entry.fetch("form"), form
      end
    end
  end

  def test_the_cookie_reader_gets_nil_for_no_header
    assert_nil Veneer::Form.read_cookie(nil, secure: false)
  end

  def test_the_cookie_has_the_bytes_of_form_cookie
    entry = FormFixtures::FIXTURE.fetch("pageCookie").first
    value = entry.fetch("cookie").delete_prefix("veneer-form=")

    assert_equal "veneer-form=#{value}; Path=/; Max-Age=60; SameSite=Lax; HttpOnly",
                 Veneer::Form.cookie(entry.fetch("form"), secure: false)
  end

  def test_the_delete_cookie_of_the_fixture
    assert_equal FormFixtures::FIXTURE.fetch("deleteCookie"), Veneer::Form.delete_cookie(secure: false)
    assert_equal FormFixtures::FIXTURE.fetch("deleteCookieSecure"), Veneer::Form.delete_cookie(secure: true)
  end

  def test_the_cookie_present
    assert Veneer::Form.cookie?("a=1; veneer-form=x", secure: false)
    refute Veneer::Form.cookie?("a=1; my-veneer-form=x", secure: false)
    refute Veneer::Form.cookie?(nil, secure: false)
  end

  # On HTTPS the cookie is __Host-veneer-form: a subdomain cannot set it.
  def test_the_cookie_name_of_each_scheme
    form = FormFixtures::FIXTURE.fetch("pageCookie").first.fetch("form")
    value = Veneer::Form.cookie(form, secure: false).split(";").first.delete_prefix("veneer-form=")

    assert_equal "__Host-veneer-form=#{value}; Path=/; Max-Age=60; SameSite=Lax; HttpOnly; Secure",
                 Veneer::Form.cookie(form, secure: true)
    assert_equal "__Host-veneer-form=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly; Secure",
                 Veneer::Form.delete_cookie(secure: true)
    assert_equal Veneer::Form::COOKIE_DELETE, Veneer::Form.delete_cookie(secure: false)
  end

  def test_each_scheme_reads_only_the_cookie_of_its_name
    form = FormFixtures::FIXTURE.fetch("pageCookie").first.fetch("form")
    plain = Veneer::Form.cookie(form, secure: false).split(";").first
    host = Veneer::Form.cookie(form, secure: true).split(";").first

    assert_equal form, Veneer::Form.read_cookie("a=1; #{host}", secure: true)
    assert_nil Veneer::Form.read_cookie(plain, secure: true)
    assert_nil Veneer::Form.read_cookie(host, secure: false)
    assert_equal form, Veneer::Form.read_cookie("#{host}; #{plain}", secure: false)
    assert Veneer::Form.cookie?("__Host-veneer-form=x", secure: true)
    refute Veneer::Form.cookie?("veneer-form=x", secure: true)
    refute Veneer::Form.cookie?("__Host-veneer-form=x", secure: false)
  end

  SCHEMA = { "type" => "object", "properties" => { "body" => { "type" => "string" } }, "required" => [],
             "additionalProperties" => false }.freeze

  def test_the_values_leave_out_each_password_field
    names = %w[password password-confirmation current-password new-password user.password]
    fields = [%w[body x], %w[passwords p], %w[my-passwordish q], *names.map { |name| [name, "secret"] }]

    assert_equal({ "body" => "x", "passwords" => "p", "my-passwordish" => "q" }, Veneer::Form.values(SCHEMA, fields))
    assert_equal "secret", Veneer::Form.args(SCHEMA, fields).fetch("password")
  end

  def test_a_long_integer_text_stays_text
    schema = { "type" => "object", "properties" => { "n" => { "type" => "integer" } }, "required" => ["n"],
               "additionalProperties" => false }

    assert_equal "1" * 5000, Veneer::Form.args(schema, [["n", "1" * 5000]]).fetch("n")
    assert_equal "1" * 18, Veneer::Form.args(schema, [["n", "1" * 18]]).fetch("n")
    assert_equal(-9_007_199_254_740_991, Veneer::Form.args(schema, [["n", "-9007199254740991"]]).fetch("n"))
  end

  def test_a_name_with_a_nul_byte_is_an_unknown_key
    args = Veneer::Form.args(SCHEMA, Veneer::Form.parse_body("%00x=1".b))

    assert_equal [false, { "\u0000x" => ["is not allowed"] }], Veneer::Schema.check_args(SCHEMA, args)
  end

  def test_the_return_path
    assert_equal "/posts/1?a=b", Veneer::Form.return_path("/posts/1?a=b")
    ["//evil.test", "/\\evil", "https://evil.test/", "/a b", "/é", "/a\n//evil.test", "", nil].each do |text|
      assert_equal "/", Veneer::Form.return_path(text), text.inspect
    end
  end

  def test_the_form_body
    assert_equal [["a b", "c+d"], ["e", ""], ["f", ""], ["", "g"]], Veneer::Form.parse_body("a+b=c%2Bd&&e&f=&=g".b)
    assert_equal [%w[t é]], Veneer::Form.parse_body("t=%C3%A9".b)
    ["t=%FF", "t=%zz", "t=%", "t=\xff".b, "t=%ED%A0%80"].each do |body|
      assert_nil Veneer::Form.parse_body(body.b), body.inspect
    end
  end

  def test_a_form_content_type
    assert Veneer::Form.content_type?("Application/X-WWW-Form-Urlencoded; charset=UTF-8")
    refute Veneer::Form.content_type?("multipart/form-data; boundary=x")
    refute Veneer::Form.content_type?(nil)
  end
end

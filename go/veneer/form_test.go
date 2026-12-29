package veneer_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/ember-workbench/veneer/go/veneer"
)

func TestFormFixtures(t *testing.T) {
	data := fixture[struct {
		Cases []struct {
			Name, Hosts string
			Request     struct {
				fixtureRequest
				Secure bool
			}
			Response struct {
				fixtureResponse
				Headers map[string]string
			}
		}
	}](t, "form-calls")
	reg, err := veneer.NewRegistry(nil)
	if err != nil {
		t.Fatal(err)
	}
	registerFixtures(t, reg)
	handler := clientFor(t, veneer.Config{}).FunctionHandler(reg)
	for _, sample := range data.Cases {
		if sample.Hosts == "csrf" {
			continue
		}
		t.Run(sample.Name, func(t *testing.T) {
			req := sample.Request.fixtureRequest
			req.Body = strings.ReplaceAll(req.Body, "{csrfField}", "")
			request := fixtureHTTP(req)
			if sample.Request.Secure {
				request.TLS = httptest.NewRequest(http.MethodPost, "https://app.test", nil).TLS
			}
			writer := httptest.NewRecorder()
			handler.ServeHTTP(writer, request)
			if writer.Code != sample.Response.Status || writer.Body.String() != sample.Response.Body {
				t.Fatalf("got %d %s; want %d %s", writer.Code, writer.Body.String(), sample.Response.Status, sample.Response.Body)
			}
			for key, value := range sample.Response.Headers {
				if strings.EqualFold(key, "Set-Cookie") {
					continue
				}
				if got := writer.Header().Get(key); got != value {
					t.Fatalf("header %s differs: got %q, want %q", key, got, value)
				}
			}
			assertFormCookie(t, writer.Header().Values("Set-Cookie"), sample.Response.Headers["set-cookie"])
		})
	}
}

func TestNativeFormCompatibility(t *testing.T) {
	manifest := fixture[struct{ Manifest json.RawMessage }](t, "function-forward").Manifest
	reg, err := veneer.NewRegistry(manifest)
	if err != nil {
		t.Fatal(err)
	}
	schema := veneer.Schema{
		Args: veneer.Node{
			"type":                 "object",
			"additionalProperties": false,
			"required":             []string{"details"},
			"properties": map[string]any{
				"details": veneer.Node{
					"type":                 []string{"object", "null"},
					"additionalProperties": false,
					"required":             []string{"name"},
					"properties":           map[string]any{"name": veneer.Node{"type": "string"}},
				},
			},
		},
		Result: veneer.Node{"type": "null"},
	}
	var details any
	if err := reg.Register("save-profile", schema, func(_ context.Context, args veneer.Props) (veneer.FunctionResult, error) {
		details = args["details"]
		return veneer.FunctionResult{}, nil
	}); err != nil {
		t.Fatal(err)
	}
	transport := transportFunc(func(_ *http.Request) (*http.Response, error) {
		const notFoundBody = `{"ok":false,"error":{"kind":"not-found"}}`
		return &http.Response{
			StatusCode: http.StatusNotFound,
			Body:       io.NopCloser(strings.NewReader(notFoundBody)),
		}, nil
	})
	client := clientFor(t, veneer.Config{
		Token:      "test-token",
		HTTPClient: &http.Client{Transport: transport},
	})
	for _, sample := range []struct {
		name, path, contentType, body string
		status                        int
	}{
		{"multipart", "save-profile", "multipart/form-data; boundary=form", "", http.StatusUnsupportedMediaType},
		{"sidecar not found", "echo-js", "application/x-www-form-urlencoded", "text=veneer", http.StatusNotFound},
		{"nullable object", "save-profile", "application/x-www-form-urlencoded", "details=&details.name=Veneer", http.StatusSeeOther},
	} {
		t.Run(sample.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, "http://app.test/_veneer/fn/"+sample.path, strings.NewReader(sample.body))
			request.Header.Set("Origin", "http://app.test")
			request.Header.Set("Content-Type", sample.contentType)
			response := httptest.NewRecorder()
			client.FunctionHandler(reg).ServeHTTP(response, request)
			if response.Code != sample.status || response.Header().Get("Set-Cookie") != "" {
				t.Fatalf("status %d, cookie %q; want status %d without a cookie", response.Code, response.Header().Get("Set-Cookie"), sample.status)
			}
		})
	}
	if !reflect.DeepEqual(details, veneer.Props{"name": "Veneer"}) {
		t.Fatalf("wrong details: %v", details)
	}
}

func TestPageDeletesInvalidFirstFormCookie(t *testing.T) {
	valid := base64.RawURLEncoding.EncodeToString([]byte(`{"name":"save-profile","error":{"kind":"invalid"}}`))
	for _, first := range []string{`"` + valid + `"`, "bad value"} {
		request := httptest.NewRequest(http.MethodGet, "http://app.test/posts", nil)
		request.Header.Set("Accept", "application/vnd.veneer.props+json")
		request.Header.Set("Cookie", "veneer-form="+first+"; veneer-form="+valid)
		result, err := clientFor(t, veneer.Config{}).Page(request, nil)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(result.Body), `"form"`) || !strings.Contains(result.Header.Get("Set-Cookie"), "Max-Age=0") {
			t.Fatalf("expected no form state and a deletion cookie; got %s and %q", result.Body, result.Header.Get("Set-Cookie"))
		}
	}
}

func TestFormCookieOnPropsRefresh(t *testing.T) {
	data := fixture[struct {
		DeleteCookie, DeleteCookieSecure string
		PageCookie                       []struct {
			Name, Cookie string
			Secure       bool
			Form         any
		}
	}](t, "form-calls")
	client := clientFor(t, veneer.Config{})
	for _, sample := range data.PageCookie {
		t.Run(sample.Name, func(t *testing.T) {
			origin, name, deletion := "http://app.test", "veneer-form", data.DeleteCookie
			if sample.Secure {
				origin, name, deletion = "https://app.test", "__Host-veneer-form", data.DeleteCookieSecure
			}
			request := httptest.NewRequest(http.MethodGet, origin+"/posts/1", nil)
			request.Header.Set("Accept", "application/vnd.veneer.props+json")
			request.Header.Set("Cookie", sample.Cookie)
			result, err := client.Page(request, nil)
			if err != nil {
				t.Fatal(err)
			}
			var state struct{ Form any }
			if err := json.Unmarshal(result.Body, &state); err != nil || !reflect.DeepEqual(state.Form, sample.Form) {
				t.Fatalf("wrong form state: %s, %v", result.Body, err)
			}
			if _, err := request.Cookie(name); err != nil {
				deletion = ""
			}
			assertFormCookie(t, result.Header.Values("Set-Cookie"), deletion)
		})
	}
}

func assertFormCookie(t *testing.T, values []string, expected string) {
	t.Helper()
	if expected == "" {
		if len(values) != 0 {
			t.Fatalf("expected no cookie, got %d", len(values))
		}
		return
	}
	if len(values) != 1 {
		t.Fatalf("expected one cookie, got %d", len(values))
	}
	got, err := http.ParseSetCookie(values[0])
	if err != nil {
		t.Fatalf("invalid response cookie: %v", err)
	}
	want, err := http.ParseSetCookie(expected)
	if err != nil {
		t.Fatalf("invalid fixture cookie: %v", err)
	}
	got.Raw, want.Raw = "", ""
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("cookie = %q, want %q", values[0], expected)
	}
}

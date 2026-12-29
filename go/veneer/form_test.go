package veneer_test

import (
	"encoding/json"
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
				if got := writer.Header().Get(key); got != value {
					t.Fatalf("header %s differs: got %q, want %q", key, got, value)
				}
			}
			if writer.Header().Get("Set-Cookie") != sample.Response.Headers["set-cookie"] {
				t.Error("wrong cookie")
			}
		})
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
			if got := result.Header.Get("Set-Cookie"); got != deletion {
				t.Errorf("got %q; want %q", got, deletion)
			}
		})
	}
}

package veneer_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/ember-workbench/veneer/go/veneer"
)

func TestIslandFixtures(t *testing.T) {
	type islandCase struct {
		Name, Body, Markup string
		Props              map[string]json.RawMessage
	}
	fallbackCovered := false
	for _, sample := range fixture[[]islandCase](t, "island-markup") {
		fallback := sample.Name == "PostCard" && sample.Body == ""
		name := sample.Name
		if fallback {
			fallbackCovered = true
			name += " fallback"
		}
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				if request.Method != http.MethodPost || request.URL.Path != "/island" {
					t.Error("wrong island endpoint")
				}
				var sent islandCase
				if err := json.NewDecoder(request.Body).Decode(&sent); err != nil || sent.Name != sample.Name {
					t.Error("wrong island request")
				}
				if fallback {
					writer.WriteHeader(http.StatusServiceUnavailable)
					return
				}
				_ = json.NewEncoder(writer).Encode(map[string]any{"status": http.StatusOK, "html": sample.Markup})
			}))
			defer server.Close()
			client := clientFor(t, veneer.Config{SidecarURL: server.URL})
			request := httptest.NewRequest(http.MethodGet, "/", nil)
			got, err := client.Island(request, sample.Name, fixtureProps(sample.Props))
			if err != nil || got != sample.Markup {
				t.Fatalf("got %q, %v; want %q", got, err, sample.Markup)
			}
		})
	}
	if !fallbackCovered {
		t.Fatal("missing browser-only PostCard fixture")
	}
}

func TestIslandFallbackAndRefusal(t *testing.T) {
	client := clientFor(t, veneer.Config{HTTPClient: &http.Client{Transport: transportFunc(func(request *http.Request) (*http.Response, error) {
		if request.URL.Path != "/island" {
			t.Error("wrong island path")
		}
		return nil, errors.New("sidecar is down")
	})}})
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	got, err := client.Island(request, "Example", veneer.Props{"text": "</script>"})
	want := `<div data-veneer-island="Example"><script type="application/json" data-veneer-props>{"text":"\u003c/script\u003e"}</script><div data-veneer-root></div></div>`
	if err != nil || got != want {
		t.Fatalf("wrong fallback: %q %v", got, err)
	}
	client = clientFor(t, veneer.Config{HTTPClient: &http.Client{Transport: transportFunc(func(request *http.Request) (*http.Response, error) {
		t.Error("invalid island made a network call")
		return nil, errors.New("unexpected request")
	})}})
	if _, err := client.Island(request, `bad"name`, nil); err == nil {
		t.Error("accepted invalid island name")
	}
	if _, err := client.Island(request, "Example", veneer.Props{"value": func() {}}); err == nil {
		t.Error("accepted non-JSON props")
	}
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) { writer.WriteHeader(http.StatusNotFound) }))
	defer server.Close()
	client = clientFor(t, veneer.Config{SidecarURL: server.URL})
	var refusal *veneer.RenderError
	if _, err := client.Island(request, "Unknown", nil); !errors.As(err, &refusal) || refusal.StatusCode != http.StatusNotFound {
		t.Fatalf("wrong unknown-island error: %v", err)
	}
}

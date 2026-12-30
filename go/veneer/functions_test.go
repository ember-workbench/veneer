package veneer_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/ember-workbench/veneer/go/veneer"
)

type fixtureRequest struct {
	Method, Path, Body string
	Headers            map[string]string
	PadTo              int
}

type fixtureResponse struct {
	Status int
	Body   string
}

type fixtureFunction struct {
	Name, Runtime string
	veneer.Schema
}

type fixtureManifest struct{ Functions []fixtureFunction }

type requestKey struct{}

func fixtureHTTP(req fixtureRequest) *http.Request {
	body := req.Body + strings.Repeat(" ", max(0, req.PadTo-len(req.Body)))
	request := httptest.NewRequest(req.Method, "http://app.test"+req.Path, strings.NewReader(body))
	for name, value := range req.Headers {
		request.Header.Set(name, value)
	}
	return request.WithContext(context.WithValue(request.Context(), requestKey{}, true))
}

func fixtureHandler(t *testing.T, name string) veneer.Handler {
	return func(ctx context.Context, args veneer.Props) (veneer.FunctionResult, error) {
		if ctx.Value(requestKey{}) != true {
			t.Error("request context lost")
		}
		result := veneer.FunctionResult{}
		switch name {
		case "create-comment":
			result.Value = veneer.Props{"id": 3, "body": args["body"]}
			result.Refresh = true
		case "echo":
			result.Value = args
		case "leak":
			result.Value = veneer.Props{"id": 1, "secret": "private"}
		case "bad-result":
			result.Value = "three"
		case "fail":
			return result, errors.New("private error")
		}
		return result, nil
	}
}

func registerFixtures(t *testing.T, reg *veneer.Registry) {
	t.Helper()
	for _, entry := range fixture[fixtureManifest](t, "function-manifest").Functions {
		if entry.Runtime == "host" {
			if err := reg.Register(entry.Name, entry.Schema, fixtureHandler(t, entry.Name)); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestFunctionCallFixtures(t *testing.T) {
	data := fixture[struct {
		Cases []struct {
			Name, Hosts string
			Request     fixtureRequest
			Response    fixtureResponse
		}
	}](t, "function-calls")
	reg, err := veneer.NewRegistry(nil)
	if err != nil {
		t.Fatal(err)
	}
	registerFixtures(t, reg)
	client := clientFor(t, veneer.Config{})
	mux := http.NewServeMux()
	mux.Handle("/_veneer/fn/", client.FunctionHandler(reg))
	mux.HandleFunc("/other", func(writer http.ResponseWriter, request *http.Request) { writer.WriteHeader(http.StatusNoContent) })
	writer := httptest.NewRecorder()
	mux.ServeHTTP(writer, httptest.NewRequest(http.MethodGet, "/other", nil))
	if writer.Code != http.StatusNoContent {
		t.Fatal("function handler affected other route")
	}
	for _, sample := range data.Cases {
		if sample.Hosts == "csrf" {
			continue
		}
		t.Run(sample.Name, func(t *testing.T) {
			writer := httptest.NewRecorder()
			mux.ServeHTTP(writer, fixtureHTTP(sample.Request))
			if writer.Code != sample.Response.Status || writer.Body.String() != sample.Response.Body || writer.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("got %d %s; want %d %s", writer.Code, writer.Body.String(), sample.Response.Status, sample.Response.Body)
			}
		})
	}
}

func TestManifestAndNameFixtures(t *testing.T) {
	manifest := fixture[fixtureManifest](t, "function-manifest")
	reg, err := veneer.NewRegistry(nil)
	if err != nil {
		t.Fatal(err)
	}
	registerFixtures(t, reg)
	data, err := reg.Manifest()
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range manifest.Functions {
		if entry.Runtime != "host" {
			t.Fatalf("unexpected non-host fixture %v", entry.Name)
		}
	}
	expected, err := os.ReadFile("../../packages/ssr/tests/fixtures/function-manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != string(expected) {
		t.Fatalf("manifest differs from fixture:\n%s", data)
	}
	names := fixture[struct {
		Valid        []struct{ Kebab string }
		InvalidKebab []string
	}](t, "function-names")
	reg, err = veneer.NewRegistry(nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names.Valid {
		if err := reg.Register(name.Kebab, manifest.Functions[0].Schema, fixtureHandler(t, name.Kebab)); err != nil {
			t.Errorf("rejected %s: %v", name.Kebab, err)
		}
	}
	for _, name := range names.InvalidKebab {
		if err := reg.Register(name, manifest.Functions[0].Schema, fixtureHandler(t, name)); err == nil {
			t.Errorf("accepted %q", name)
		}
	}
	if !json.Valid(data) {
		t.Fatal("manifest is not JSON")
	}
}

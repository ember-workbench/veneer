package veneer_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ember-workbench/veneer/go/veneer"
)

func TestPageFixtures(t *testing.T) {
	type pageCase struct {
		Name, HTML string
		Page       struct {
			Head, Body string
			State      json.RawMessage
		}
		Options struct {
			Lang, RootID string
			Assets       veneer.Assets
		}
	}
	for _, sample := range fixture[[]pageCase](t, "page-html") {
		t.Run(sample.Name, func(t *testing.T) {
			var state struct {
				URL   string
				Props veneer.Props
			}
			if err := json.Unmarshal(sample.Page.State, &state); err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				var sent struct {
					URL     string
					Headers map[string]string
				}
				decodeErr := json.NewDecoder(request.Body).Decode(&sent)
				if decodeErr != nil || request.URL.Path != "/render" || sent.URL != state.URL ||
					sent.Headers["accept-language"] != "en" || len(sent.Headers) != 1 {
					t.Errorf("wrong render request: %v", decodeErr)
				}
				_ = json.NewEncoder(writer).Encode(map[string]any{
					"status": http.StatusNotFound,
					"head":   sample.Page.Head,
					"body":   sample.Page.Body,
					"headers": map[string]any{
						"content-length": "0",
						"Connection":     "close, x-hop",
						"X-Hop":          "internal",
						"Bad Field":      "invalid name",
						"X-Bad-Value":    "invalid\r\nvalue",
						"X-Null":         nil,
						"vary":           "Accept-Language",
					},
					"state": sample.Page.State,
				})
			}))
			defer server.Close()
			client := clientFor(t, veneer.Config{
				SidecarURL: server.URL,
				Lang:       sample.Options.Lang,
				RootID:     sample.Options.RootID,
				Assets:     sample.Options.Assets,
			})
			request := httptest.NewRequest(http.MethodGet, state.URL, nil)
			request.Header.Set("Accept-Language", "en")
			request.Header.Set("Cookie", "private=session")
			result, err := client.Page(request, state.Props)
			if err != nil {
				t.Fatal(err)
			}
			if string(result.Body) != sample.HTML {
				t.Fatalf("got:\n%s\nwant:\n%s", result.Body, sample.HTML)
			}
			if result.StatusCode != http.StatusNotFound || result.Header.Get("Vary") != "Accept-Language, Accept" {
				t.Fatalf("wrong page response: %d %v", result.StatusCode, result.Header)
			}
			for _, name := range []string{"Content-Length", "Connection", "X-Hop", "Bad Field", "X-Bad-Value", "X-Null"} {
				if len(result.Header.Values(name)) != 0 {
					t.Errorf("unexpected %s header: %q", name, result.Header.Values(name))
				}
			}
		})
	}
}

func TestPageRefusalAndFallback(t *testing.T) {
	for _, status := range []int{http.StatusFound, http.StatusUnauthorized, http.StatusServiceUnavailable} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				writer.WriteHeader(status)
				_, _ = io.WriteString(writer, "secret-from-sidecar")
			}))
			defer server.Close()
			request := httptest.NewRequest(http.MethodGet, "/posts?tab=all", nil)
			client := clientFor(t, veneer.Config{SidecarURL: server.URL})
			result, err := client.Page(request, veneer.Props{"title": "Hello"})
			if status == http.StatusUnauthorized {
				var refusal *veneer.RenderError
				if !errors.As(err, &refusal) || refusal.StatusCode != status || strings.Contains(err.Error(), "secret-from-sidecar") {
					t.Fatalf("wrong refusal: %v", err)
				}
				return
			}
			if err != nil || !strings.Contains(string(result.Body), `{"url":"/posts?tab=all","props":{"title":"Hello"}}`) {
				t.Fatalf("wrong fallback: %v", err)
			}
			strict := clientFor(t, veneer.Config{SidecarURL: server.URL, DisableFallback: true})
			if _, err := strict.Page(request, nil); !errors.Is(err, veneer.ErrUnavailable) {
				t.Fatalf("wrong strict error: %v", err)
			}
		})
	}
}

func TestPageRedirect(t *testing.T) {
	for _, location := range []string{"/posts/2", "//other.example", "/\\other.example", "https://other.example", "/%2fother.example"} {
		t.Run(location, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				_ = json.NewEncoder(writer).Encode(map[string]any{
					"status":  http.StatusFound,
					"head":    "",
					"body":    "",
					"state":   map[string]any{"url": "/", "props": map[string]any{}},
					"headers": map[string]string{"location": location},
				})
			}))
			defer server.Close()
			client := clientFor(t, veneer.Config{SidecarURL: server.URL})
			request := httptest.NewRequest(http.MethodGet, "/", nil)
			result, err := client.Page(request, nil)
			if location == "/posts/2" {
				if err != nil || result.StatusCode != http.StatusFound ||
					result.Header.Get("Location") != location || len(result.Body) != 0 {
					t.Fatalf("wrong local redirect: %v", err)
				}
			} else if err == nil {
				t.Fatal("unsafe redirect accepted")
			}
		})
	}
}

func TestPropsAcceptFixtures(t *testing.T) {
	type propsFixture struct {
		Accept []struct {
			Accept string
			Props  bool
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writer.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	client := clientFor(t, veneer.Config{SidecarURL: server.URL})
	for _, sample := range fixture[propsFixture](t, "props-answers").Accept {
		request := httptest.NewRequest(http.MethodGet, "/posts?tab=all", nil)
		request.Header.Set("Accept", sample.Accept)
		result, err := client.Page(request, nil)
		if !sample.Props {
			if err == nil {
				t.Errorf("expected a render for %q", sample.Accept)
			}
			continue
		}
		if err != nil || string(result.Body) != `{"url":"/posts?tab=all","props":{}}` ||
			result.Header.Get("Vary") != "Accept" || result.Header.Get("Cache-Control") != "no-store" {
			t.Errorf("wrong props answer for %q: %v", sample.Accept, err)
		}
	}
}

func TestPropsAnswerFixtures(t *testing.T) {
	type propsFixture struct {
		MediaType string
		Headers   map[string]string
		Answers   []struct {
			Name, Body string
			Status     int
			State      struct {
				URL, CSRF string
				Props     map[string]json.RawMessage
			}
		}
	}
	data := fixture[propsFixture](t, "props-answers")
	transport := transportFunc(func(*http.Request) (*http.Response, error) {
		return nil, errors.New("props refresh must not call the sidecar")
	})
	client := clientFor(t, veneer.Config{
		SidecarURL: "http://127.0.0.1",
		HTTPClient: &http.Client{Transport: transport},
	})
	for _, sample := range data.Answers {
		t.Run(sample.Name, func(t *testing.T) {
			if sample.State.CSRF != "" {
				t.Skip("fixture is for hosts that issue CSRF tokens")
			}
			request := httptest.NewRequest(http.MethodGet, sample.State.URL, nil)
			request.Header.Set("Accept", data.MediaType)
			result, err := client.Page(request, fixtureProps(sample.State.Props))
			if err != nil {
				t.Fatal(err)
			}
			if result.StatusCode != http.StatusOK {
				t.Fatalf("default status = %d, want %d", result.StatusCode, http.StatusOK)
			}
			result.StatusCode = sample.Status
			writer := httptest.NewRecorder()
			if err := result.WriteResponse(writer); err != nil {
				t.Fatal(err)
			}
			if writer.Code != sample.Status || writer.Body.String() != sample.Body {
				t.Errorf("got %d %s, want %d %s", writer.Code, writer.Body, sample.Status, sample.Body)
			}
			if len(writer.Header()) != len(data.Headers) {
				t.Errorf("unexpected response headers: %v", writer.Header())
			}
			for name, expected := range data.Headers {
				if values := writer.Header().Values(name); len(values) != 1 || values[0] != expected {
					t.Errorf("%s = %q, want %q", name, values, expected)
				}
			}
		})
	}
}

func fixtureProps(values map[string]json.RawMessage) veneer.Props {
	props := make(veneer.Props, len(values))
	for name, value := range values {
		props[name] = value
	}
	return props
}

func TestPageRejectsCancellationDuringBodyRead(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	body := `{"status":200,"head":"","body":"rendered","state":{"url":"/","props":{}}}`
	transport := transportFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       io.NopCloser(cancelOnRead{Reader: strings.NewReader(body), cancel: cancel}),
		}, nil
	})
	client := clientFor(t, veneer.Config{
		SidecarURL: "http://127.0.0.1",
		HTTPClient: &http.Client{Transport: transport},
	})
	request := httptest.NewRequest(http.MethodGet, "/", nil).WithContext(ctx)
	result, err := client.Page(request, nil)
	if result != nil || !errors.Is(err, context.Canceled) {
		t.Fatalf("Page() = %v, %v; want nil, context.Canceled", result, err)
	}
}

type cancelOnRead struct {
	io.Reader
	cancel context.CancelFunc
}

func (reader cancelOnRead) Read(buffer []byte) (int, error) {
	reader.cancel()
	return reader.Reader.Read(buffer)
}

type failingWriter struct{ *httptest.ResponseRecorder }

func (failingWriter) Write([]byte) (int, error) { return 0, io.ErrClosedPipe }

func TestWriteResponse(t *testing.T) {
	result := &veneer.Result{
		StatusCode: http.StatusNotFound,
		Header:     http.Header{"Set-Cookie": {"a=1", "b=2"}},
		Body:       []byte("body"),
	}
	result.Header.Set("Cache-Control", "private")
	writer := httptest.NewRecorder()
	if err := result.WriteResponse(writer); err != nil {
		t.Fatal(err)
	}
	if writer.Code != http.StatusNotFound || writer.Body.String() != "body" ||
		strings.Join(writer.Header().Values("Set-Cookie"), ",") != "a=1,b=2" ||
		writer.Header().Get("Cache-Control") != "private" {
		t.Fatal("response changed")
	}
	if err := result.WriteResponse(failingWriter{httptest.NewRecorder()}); !errors.Is(err, io.ErrClosedPipe) {
		t.Fatalf("lost writer error: %v", err)
	}
}

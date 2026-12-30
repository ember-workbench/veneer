// Package veneer connects net/http applications to the Veneer render sidecar.
package veneer

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"
)

// Props is a JSON object supplied by the application.
type Props map[string]any

// Assets lists stylesheet and module URLs and trusted HTML for a page.
type Assets struct {
	Styles, Scripts []string
	Head, Body      string
}

// Config sets the client options. Its zero value selects the host defaults.
type Config struct {
	SidecarURL, Token        string
	Timeout, FunctionTimeout time.Duration
	HTTPClient               *http.Client
	DisableFallback          bool
	ForwardHeaders           []string
	Assets                   Assets
	Lang, RootID             string
	AllowedOrigins           []string
	FunctionContext          func(*http.Request) (Props, error)
}

// Format hides the token and all caller-supplied values in diagnostics.
func (cfg Config) Format(out fmt.State, verb rune) { fmt.Fprint(out, "veneer.Config{[redacted]}") }

// Result contains a page response that the app can edit before writing it.
type Result struct {
	StatusCode int
	Header     http.Header
	Body       []byte
}

// WriteResponse writes the result without discarding repeated headers.
func (res *Result) WriteResponse(writer http.ResponseWriter) error {
	for name, values := range res.Header {
		for _, value := range values {
			writer.Header().Add(name, value)
		}
	}
	writer.WriteHeader(res.StatusCode)
	if len(res.Body) == 0 {
		return nil
	}
	_, err := writer.Write(res.Body)
	return err
}

// Handler runs a Go function with checked arguments and the request context.
type Handler func(ctx context.Context, args Props) (FunctionResult, error)

// FunctionResult contains the function value and an optional props refresh flag.
type FunctionResult struct {
	Value   any
	Refresh bool
}

// Schema describes the argument and result shapes in the shared manifest.
type Schema struct {
	Args   Node `json:"args"`
	Result Node `json:"result"`
}

// Node is a schema in the Veneer subset of JSON Schema.
type Node map[string]any

// ErrUnavailable marks a sidecar outage or an invalid sidecar response.
var ErrUnavailable = errors.New("veneer: sidecar unavailable")

// RenderError reports a sidecar rejection without exposing its body.
type RenderError struct{ StatusCode int }

func (err *RenderError) Error() string {
	return fmt.Sprintf("veneer: sidecar refused request (%d)", err.StatusCode)
}

var errNotReady = errors.New("veneer: operation not ready")

// Client connects to one render sidecar.
type Client struct{}

// NewClient configures a client.
func NewClient(cfg Config) (*Client, error) { return nil, errNotReady }

// Page produces the HTTP result for a page request.
func (*Client) Page(request *http.Request, props Props) (*Result, error) { return nil, errNotReady }

// Island returns the markup of one island.
func (*Client) Island(request *http.Request, name string, props Props) (string, error) {
	return "", errNotReady
}

// Healthy checks the sidecar without requesting a render.
func (*Client) Healthy(ctx context.Context) bool { return false }

// Registry stores Go and JavaScript function declarations.
type Registry struct{}

// NewRegistry creates a registry from an optional JavaScript manifest.
func NewRegistry(jsManifest []byte) (*Registry, error) { return nil, errNotReady }

// Register adds a Go function before the app serves requests.
func (*Registry) Register(name string, schema Schema, handler Handler) error { return errNotReady }

// Manifest gives the manifest for the browser and sidecar.
func (*Registry) Manifest() ([]byte, error) { return nil, errNotReady }

// FunctionHandler serves declared functions under /_veneer/fn/.
func (*Client) FunctionHandler(reg *Registry) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		http.Error(writer, "Function handler not ready", http.StatusNotImplemented)
	})
}

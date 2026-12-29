package veneer_test

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/ember-workbench/veneer/go/veneer"
)

var (
	_ func(veneer.Config) (*veneer.Client, error)                               = veneer.NewClient
	_ func(*veneer.Client, *http.Request, veneer.Props) (*veneer.Result, error) = (*veneer.Client).Page
	_ func(*veneer.Client, *http.Request, string, veneer.Props) (string, error) = (*veneer.Client).Island
	_ func(*veneer.Client, context.Context) bool                                = (*veneer.Client).Healthy
	_ func(*veneer.Result, http.ResponseWriter) error                           = (*veneer.Result).WriteResponse
	_ func([]byte) (*veneer.Registry, error)                                    = veneer.NewRegistry
	_ func(*veneer.Registry, string, veneer.Schema, veneer.Handler) error       = (*veneer.Registry).Register
	_ func(*veneer.Registry) ([]byte, error)                                    = (*veneer.Registry).Manifest
	_ func(*veneer.Client, *veneer.Registry) http.Handler                       = (*veneer.Client).FunctionHandler
	_ error                                                                     = (*veneer.RenderError)(nil)
)

func fixture[Value any](t *testing.T, name string) Value {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "packages", "ssr", "tests", "fixtures", name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var value Value
	if err := json.Unmarshal(data, &value); err != nil {
		t.Fatal(err)
	}
	return value
}

func TestRenderError(t *testing.T) {
	err := &veneer.RenderError{StatusCode: http.StatusUnauthorized}
	if got := err.Error(); got != "veneer: sidecar refused request (401)" {
		t.Fatalf("unexpected error: %s", got)
	}
}

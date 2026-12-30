package veneer_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ember-workbench/veneer/go/veneer"
)

func clientFor(t *testing.T, cfg veneer.Config) *veneer.Client {
	t.Helper()
	client, err := veneer.NewClient(cfg)
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func TestHealthy(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet || request.URL.Path != "/health" ||
			request.Header.Get("Authorization") != "" {
			t.Error("health sent an unexpected request")
			writer.WriteHeader(http.StatusBadRequest)
			return
		}
		writer.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	client := clientFor(t, veneer.Config{SidecarURL: server.URL, Token: "test-secret"})
	if !client.Healthy(context.Background()) {
		t.Fatal("healthy sidecar reported unavailable")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if client.Healthy(ctx) {
		t.Fatal("canceled health check reported healthy")
	}
}

func TestClientFormattingRedactsConfiguration(testRunner *testing.T) {
	const secret = "test-secret"
	config := veneer.Config{SidecarURL: "http://localhost:4300", Token: secret}
	client := clientFor(testRunner, config)
	for _, test := range []struct {
		name  string
		value fmt.Formatter
	}{
		{"client pointer", client},
		{"client value", *client},
		{"config value", config},
	} {
		testRunner.Run(test.name, func(subtest *testing.T) {
			const format = "%#v %+v %v"
			if strings.Contains(fmt.Sprintf(format, test.value, test.value, test.value), secret) {
				subtest.Fatal("diagnostic exposed token")
			}
		})
	}
}

type transportFunc func(*http.Request) (*http.Response, error)

func (transport transportFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func TestHealthTimeoutAndRedirect(t *testing.T) {
	transport := transportFunc(func(request *http.Request) (*http.Response, error) {
		remaining := time.Until(deadline(t, request.Context()))
		if remaining <= 0 || remaining > time.Second {
			t.Errorf("wrong configured limit: %s", remaining)
		}
		<-request.Context().Done()
		return nil, request.Context().Err()
	})
	supplied := &http.Client{Transport: transport}
	client := clientFor(t, veneer.Config{HTTPClient: supplied, Timeout: 20 * time.Millisecond})
	if client.Healthy(context.Background()) || supplied.CheckRedirect != nil {
		t.Fatal("health succeeded or changed caller's client")
	}
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/health" {
			t.Error("followed sidecar redirect")
			return
		}
		http.Redirect(writer, request, "/other", http.StatusFound)
	}))
	defer server.Close()
	if clientFor(t, veneer.Config{SidecarURL: server.URL}).Healthy(context.Background()) {
		t.Fatal("a redirect is not healthy")
	}
}

func TestHealthyRejectsHeadersAfterDeadline(t *testing.T) {
	const timeout = 20 * time.Millisecond
	transport := transportFunc(func(request *http.Request) (*http.Response, error) {
		<-request.Context().Done()
		return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody}, nil
	})
	client := clientFor(t, veneer.Config{
		HTTPClient: &http.Client{Transport: transport},
		Timeout:    timeout,
	})
	if client.Healthy(context.Background()) {
		t.Fatal("health accepted headers received after the deadline")
	}
}

func deadline(t *testing.T, ctx context.Context) time.Time {
	t.Helper()
	value, ok := ctx.Deadline()
	if !ok {
		t.Error("missing deadline")
	}
	return value
}

func TestInvalidClientConfig(t *testing.T) {
	t.Setenv("VENEER_TOKEN", "")
	configs := []veneer.Config{
		{SidecarURL: "http://example.test"},
		{SidecarURL: "file:///tmp"},
		{Timeout: -time.Second},
		{Token: "invalid\nsecret"},
	}
	for _, cfg := range configs {
		if _, err := veneer.NewClient(cfg); err == nil || errors.Is(err, veneer.ErrUnavailable) {
			t.Fatalf("want configuration error for %v, got %v", cfg, err)
		}
	}
}

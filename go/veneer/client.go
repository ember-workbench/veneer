package veneer

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

const (
	defaultSidecarURL      = "http://127.0.0.1:4300"
	defaultTimeout         = 2 * time.Second
	defaultFunctionTimeout = 12 * time.Second
)

var sidecarTransport = &http.Transport{DialContext: (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext, ForceAttemptHTTP2: true, IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: 10 * time.Second}

// Client connects to a sidecar and is safe for concurrent requests.
type Client struct {
	cfg  Config
	base string
	http http.Client
}

// Format hides all configured values, even when printed with %#v.
func (client Client) Format(out fmt.State, verb rune) { fmt.Fprint(out, "veneer.Client{[redacted]}") }

// NewClient validates the configuration and applies defaults.
func NewClient(cfg Config) (*Client, error) {
	cfg.SidecarURL = first(cfg.SidecarURL, os.Getenv("VENEER_URL"), defaultSidecarURL)
	base, err := url.Parse(cfg.SidecarURL)
	if err != nil || !validSidecarURL(base) {
		return nil, errors.New("veneer: invalid sidecar URL")
	}
	cfg.Token = first(cfg.Token, os.Getenv("VENEER_TOKEN"))
	if strings.ContainsFunc(cfg.Token, func(char rune) bool { return char < 33 || char > 126 }) {
		return nil, errors.New("veneer: invalid sidecar token")
	}
	if cfg.Token == "" && !loopback(base.Hostname()) {
		return nil, errors.New("veneer: remote sidecar requires a token")
	}
	if cfg.Timeout < 0 || cfg.FunctionTimeout < 0 {
		return nil, errors.New("veneer: negative timeout")
	}
	cfg.Timeout = first(cfg.Timeout, defaultTimeout)
	cfg.FunctionTimeout = first(cfg.FunctionTimeout, defaultFunctionTimeout)
	return &Client{cfg: copyConfig(cfg), base: strings.TrimRight(base.String(), "/"), http: sidecarHTTPClient(cfg.HTTPClient)}, nil
}

func first[Value comparable](values ...Value) Value {
	var zero Value
	for _, value := range values {
		if value != zero {
			return value
		}
	}
	return zero
}

func validSidecarURL(base *url.URL) bool {
	return (base.Scheme == "http" || base.Scheme == "https") && base.Hostname() != "" && base.User == nil && base.RawQuery == "" && !base.ForceQuery && base.Fragment == ""
}

func loopback(host string) bool {
	addr, err := netip.ParseAddr(host)
	return strings.EqualFold(host, "localhost") || (err == nil && addr.Unmap().IsLoopback())
}

func copyConfig(cfg Config) Config {
	cfg.HTTPClient = nil
	if cfg.ForwardHeaders == nil {
		cfg.ForwardHeaders = []string{"accept-language"}
	}
	cfg.ForwardHeaders = slices.Clone(cfg.ForwardHeaders)
	cfg.AllowedOrigins = slices.Clone(cfg.AllowedOrigins)
	cfg.Assets.Styles = slices.Clone(cfg.Assets.Styles)
	cfg.Assets.Scripts = slices.Clone(cfg.Assets.Scripts)
	return cfg
}

func sidecarHTTPClient(supplied *http.Client) http.Client {
	client := http.Client{Transport: sidecarTransport}
	if supplied != nil {
		client = *supplied
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return client
}

// Healthy returns true only when GET /health answers 200 within the render timeout.
func (client *Client) Healthy(ctx context.Context) bool {
	status, _, err := client.call(ctx, "/health", nil, client.cfg.Timeout)
	return err == nil && status == http.StatusOK
}

func (client *Client) call(ctx context.Context, path string, payload []byte, limit time.Duration) (int, []byte, error) {
	timed, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	request, err := client.sidecarRequest(timed, path, payload)
	if err != nil {
		return 0, nil, err
	}
	response, err := client.http.Do(request)
	if err != nil {
		return 0, nil, transportError(ctx, err)
	}
	defer response.Body.Close()
	if err := ctx.Err(); err != nil {
		return 0, nil, err
	}
	if payload == nil || response.StatusCode != http.StatusOK && path != "/function" {
		return response.StatusCode, nil, nil
	}
	body, err := io.ReadAll(response.Body)
	if err != nil {
		return 0, nil, transportError(ctx, err)
	}
	return response.StatusCode, body, nil
}

func (client *Client) sidecarRequest(ctx context.Context, path string, payload []byte) (*http.Request, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	method := http.MethodGet
	if payload != nil {
		method = http.MethodPost
	}
	request, err := http.NewRequestWithContext(ctx, method, client.base+path, bytes.NewReader(payload))
	if err != nil {
		return nil, errors.New("veneer: cannot build sidecar request")
	}
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
		if client.cfg.Token != "" {
			request.Header.Set("Authorization", "Bearer "+client.cfg.Token)
		}
	}
	return request, nil
}

func transportError(ctx context.Context, cause error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if errors.Is(cause, context.DeadlineExceeded) {
		return errors.Join(ErrUnavailable, context.DeadlineExceeded)
	}
	if errors.Is(cause, context.Canceled) {
		return context.Canceled
	}
	return ErrUnavailable
}

func (client *Client) render(ctx context.Context, path string, payload any, reply any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return errors.New("veneer: request must contain JSON values")
	}
	status, response, err := client.call(ctx, path, data, client.cfg.Timeout)
	if err != nil {
		return err
	}
	switch {
	case status >= http.StatusBadRequest && status < http.StatusInternalServerError:
		return &RenderError{StatusCode: status}
	case status != http.StatusOK || json.Unmarshal(response, reply) != nil:
		return ErrUnavailable
	default:
		return nil
	}
}

func (client *Client) selectedHeaders(request *http.Request) map[string]string {
	headers := make(map[string]string)
	for _, name := range client.cfg.ForwardHeaders {
		if values := request.Header.Values(name); len(values) > 0 {
			headers[strings.ToLower(name)] = strings.Join(values, ", ")
		}
	}
	return headers
}

package veneer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"golang.org/x/net/http/httpguts"
)

const (
	propsMediaType = "application/vnd.veneer.props+json"
	maxPageStatus  = 599

	headerAccept       = "Accept"
	headerCacheControl = "Cache-Control"
	headerConnection   = "Connection"
	headerLocation     = "Location"
	headerVary         = "Vary"
	cacheNoStore       = "no-store"
)

type pageState struct {
	URL   string          `json:"url"`
	Props Props           `json:"props"`
	Form  json.RawMessage `json:"form,omitempty"`
}

type pageReply struct {
	Status  int                        `json:"status"`
	Headers map[string]json.RawMessage `json:"headers"`
	Head    *string                    `json:"head"`
	Body    *string                    `json:"body"`
	State   json.RawMessage            `json:"state"`
}

// Page returns HTML, a local redirect, or props JSON. It does not write the response.
func (client *Client) Page(request *http.Request, props Props) (*Result, error) {
	path := request.URL.RequestURI()
	if !localPath(path) {
		return nil, ErrUnsafeRedirect
	}
	form, deletion := takeFormCookie(request)
	state := pageState{URL: path, Props: objectOrEmpty(props), Form: form}
	result, err := client.buildPage(request, state)
	if err == nil && deletion != "" {
		result.Header.Add(headerSetCookie, deletion)
		result.Header.Set(headerCacheControl, cacheNoStore)
	}
	return result, err
}

func (client *Client) buildPage(request *http.Request, state pageState) (*Result, error) {
	encoded, err := json.Marshal(state)
	if err != nil {
		return nil, errors.New("veneer: props must contain JSON values")
	}
	if err := request.Context().Err(); err != nil {
		return nil, err
	}
	if wantsProps(request.Header.Values(headerAccept)) {
		return &Result{
			StatusCode: http.StatusOK,
			Header: http.Header{
				headerContentType:  {jsonMediaType},
				headerCacheControl: {cacheNoStore},
				headerVary:         {headerAccept},
			},
			Body: encoded,
		}, nil
	}
	reply, err := client.renderPage(request, state)
	if err != nil && !client.fallback(request.Context(), "page", err) {
		return nil, err
	}
	if err != nil {
		return client.pageResult(http.StatusOK, make(http.Header), "", "", encoded)
	}
	return client.renderedPage(reply, state.Form)
}

func (client *Client) renderPage(request *http.Request, state pageState) (pageReply, error) {
	payload := struct {
		pageState
		Headers map[string]string `json:"headers"`
	}{state, client.selectedHeaders(request)}
	var reply pageReply
	err := client.render(request.Context(), "/render", payload, &reply)
	if err == nil && !reply.valid() {
		err = ErrUnavailable
	}
	return reply, err
}

func (reply pageReply) valid() bool {
	if reply.Status < http.StatusOK || reply.Status > maxPageStatus ||
		reply.Head == nil || reply.Body == nil || reply.Headers == nil {
		return false
	}
	var state pageState
	return json.Unmarshal(reply.State, &state) == nil && localPath(state.URL) && state.Props != nil
}

func (client *Client) renderedPage(reply pageReply, form json.RawMessage) (*Result, error) {
	headers, location := pageHeaders(reply.Headers)
	if location != "" && reply.Status >= http.StatusMultipleChoices && reply.Status < http.StatusBadRequest {
		if !localPath(location) {
			return nil, ErrUnsafeRedirect
		}
		headers.Set(headerLocation, location)
		return &Result{StatusCode: reply.Status, Header: headers}, nil
	}
	state, err := reply.documentState(form)
	if err != nil {
		return nil, ErrUnavailable
	}
	return client.pageResult(reply.Status, headers, *reply.Head, *reply.Body, state)
}

func (reply pageReply) documentState(form json.RawMessage) ([]byte, error) {
	if len(form) == 0 {
		return json.Marshal(reply.State)
	}
	state := struct {
		URL   string          `json:"url"`
		Props json.RawMessage `json:"props"`
		Form  json.RawMessage `json:"form"`
	}{}
	if err := json.Unmarshal(reply.State, &state); err != nil {
		return nil, err
	}
	state.Form = form
	return json.Marshal(state)
}

func (client *Client) pageResult(status int, headers http.Header, head, body string, state []byte) (*Result, error) {
	headers.Set(headerContentType, "text/html; charset=utf-8")
	vary := headers.Values(headerVary)
	if !httpguts.HeaderValuesContainsToken(vary, headerAccept) &&
		!httpguts.HeaderValuesContainsToken(vary, "*") {
		headers.Set(headerVary, strings.TrimPrefix(strings.Join(vary, ", ")+", "+headerAccept, ", "))
	}
	document, err := client.document(head, body, state)
	if err != nil {
		return nil, fmt.Errorf("veneer: render page template: %w", err)
	}
	return &Result{StatusCode: status, Header: headers, Body: document}, nil
}

func wantsProps(headers []string) bool {
	for _, item := range strings.Split(strings.Join(headers, ","), ",") {
		media, _, _ := strings.Cut(item, ";")
		if strings.EqualFold(strings.TrimSpace(media), propsMediaType) {
			return true
		}
	}
	return false
}

func objectOrEmpty(props Props) Props {
	if props == nil {
		return Props{}
	}
	return props
}

// ErrUnsafeRedirect marks a location that is not a local site path.
var ErrUnsafeRedirect = errors.New("veneer: expected a local site path")

func localPath(value string) bool {
	if !strings.HasPrefix(value, "/") || unsafePath(value) {
		return false
	}
	parsed, err := url.ParseRequestURI(value)
	return err == nil && !unsafePath(parsed.Path)
}

func unsafePath(value string) bool {
	return strings.HasPrefix(value, "//") || strings.Contains(value, "\\") ||
		strings.ContainsFunc(value, func(char rune) bool { return char < 32 || char == 127 })
}

func (client *Client) fallback(ctx context.Context, operation string, err error) bool {
	if client.cfg.DisableFallback || ctx.Err() != nil || !errors.Is(err, ErrUnavailable) {
		return false
	}
	slog.WarnContext(ctx, "Veneer browser fallback", "operation", operation, "error_class", "unavailable")
	return true
}

func pageHeaders(values map[string]json.RawMessage) (http.Header, string) {
	headers := make(http.Header)
	for name, raw := range values {
		var value *string
		if !httpguts.ValidHeaderFieldName(name) || json.Unmarshal(raw, &value) != nil ||
			value == nil || !httpguts.ValidHeaderFieldValue(*value) {
			continue
		}
		headers.Add(name, *value)
	}
	location := headers.Get(headerLocation)
	headers.Del(headerLocation)
	connection := headers.Values(headerConnection)
	for name := range headers {
		if ownedHeader(name) || httpguts.HeaderValuesContainsToken(connection, name) {
			headers.Del(name)
		}
	}
	return headers, location
}

func ownedHeader(name string) bool {
	switch name {
	case "Content-Length", headerContentType, "Content-Encoding",
		headerConnection, "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization",
		"Te", "Trailer", "Transfer-Encoding", "Upgrade":
		return true
	default:
		return false
	}
}

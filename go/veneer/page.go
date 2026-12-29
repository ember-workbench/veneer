package veneer

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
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
	state := pageState{URL: path, Props: objectOrEmpty(props)}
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
		return client.pageResult(http.StatusOK, make(http.Header), "", "", encoded), nil
	}
	return client.renderedPage(reply)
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

func (client *Client) renderedPage(reply pageReply) (*Result, error) {
	headers, location := pageHeaders(reply.Headers)
	if location != "" && reply.Status >= http.StatusMultipleChoices && reply.Status < http.StatusBadRequest {
		if !localPath(location) {
			return nil, ErrUnsafeRedirect
		}
		headers.Set(headerLocation, location)
		return &Result{StatusCode: reply.Status, Header: headers}, nil
	}
	state, err := json.Marshal(reply.State)
	if err != nil {
		return nil, ErrUnavailable
	}
	return client.pageResult(reply.Status, headers, *reply.Head, *reply.Body, state), nil
}

func (client *Client) pageResult(status int, headers http.Header, head, body string, state []byte) *Result {
	headers.Set(headerContentType, "text/html; charset=utf-8")
	vary := strings.Join(headers.Values(headerVary), ", ")
	if !hasToken(vary, headerAccept) && !hasToken(vary, "*") {
		headers.Set(headerVary, strings.TrimPrefix(vary+", "+headerAccept, ", "))
	}
	return &Result{StatusCode: status, Header: headers, Body: []byte(client.document(head, body, string(state)))}
}

func hasToken(list, token string) bool {
	for _, part := range strings.Split(list, ",") {
		if strings.EqualFold(strings.TrimSpace(part), token) {
			return true
		}
	}
	return false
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
	var location, connection string
	for name, raw := range values {
		if strings.EqualFold(name, headerConnection) {
			_ = json.Unmarshal(raw, &connection)
		}
	}
	for name, raw := range values {
		name = http.CanonicalHeaderKey(name)
		var value string
		if json.Unmarshal(raw, &value) != nil || !validHeader(name, value) {
			continue
		}
		if name == headerLocation {
			location = value
			continue
		}
		if !hasToken(connection, name) && !ownedHeader(name) {
			headers.Add(name, value)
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

func validHeader(name, value string) bool {
	const token = "!#$%&'*+-.^_`|~"
	if name == "" || strings.ContainsFunc(name, func(char rune) bool {
		letter := char >= 'a' && char <= 'z' || char >= 'A' && char <= 'Z'
		digit := char >= '0' && char <= '9'
		return !(letter || digit || strings.ContainsRune(token, char))
	}) {
		return false
	}
	return !strings.ContainsFunc(value, func(char rune) bool { return char < 32 && char != '\t' || char == 127 })
}

var attribute = strings.NewReplacer("&", "&amp;", `"`, "&quot;", "<", "&lt;", ">", "&gt;")

func (client *Client) document(head, body, state string) string {
	var html strings.Builder
	html.WriteString("<!DOCTYPE html>\n<html")
	if client.cfg.Lang != "" {
		html.WriteString(` lang="` + attribute.Replace(client.cfg.Lang) + `"`)
	}
	html.WriteString(">\n  <head>\n" +
		"    <meta charset=\"utf-8\">\n" +
		"    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n")
	writeHead := func(part string) {
		if part != "" {
			html.WriteString("    " + part + "\n")
		}
	}
	writeHead(head)
	for _, style := range client.cfg.Assets.Styles {
		writeHead(`<link rel="stylesheet" href="` + attribute.Replace(style) + `">`)
	}
	for _, script := range client.cfg.Assets.Scripts {
		writeHead(`<script type="module" src="` + attribute.Replace(script) + `"></script>`)
	}
	writeHead(client.cfg.Assets.Head)
	if client.cfg.RootID != "" {
		body = `<div id="` + attribute.Replace(client.cfg.RootID) + `">` + body + `</div>`
	}
	html.WriteString("  </head>\n  <body>")
	html.WriteString(body)
	html.WriteString(`<script type="application/json" id="veneer-state">`)
	html.WriteString(state)
	html.WriteString(`</script>`)
	html.WriteString(client.cfg.Assets.Body)
	html.WriteString("</body>\n</html>\n")
	return html.String()
}

package veneer

import (
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

const (
	functionPrefix       = "/_veneer/fn/"
	maxFunctionBody      = 65_536
	headerVeneerFunction = "Veneer-Function"
)

type errorKind string

const (
	invalid   errorKind = "invalid"
	forbidden errorKind = "forbidden"
	notFound  errorKind = "not-found"
	failed    errorKind = "failed"
)

type functionError struct {
	Kind   errorKind     `json:"kind"`
	Fields orderedFields `json:"fields,omitempty"`
}

type functionReply struct {
	status  int
	body    []byte
	headers http.Header
}

// FunctionHandler serves declared functions under /_veneer/fn/.
func (client *Client) FunctionHandler(reg *Registry) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		reply := client.handleFunction(writer, request, reg)
		if reply.body != nil {
			writer.Header().Set(headerContentType, jsonMediaType)
		}
		writer.Header().Set(headerCacheControl, cacheNoStore)
		result := Result{StatusCode: reply.status, Header: reply.headers, Body: reply.body}
		_ = result.WriteResponse(writer)
	})
}

func (client *Client) handleFunction(
	writer http.ResponseWriter, request *http.Request, reg *Registry,
) functionReply {
	if request.Method != http.MethodPost {
		return errorReply(http.StatusMethodNotAllowed, invalid, nil)
	}
	media, _, _ := mime.ParseMediaType(request.Header.Get(headerContentType))
	if !client.allowedOrigin(request) {
		return errorReply(http.StatusForbidden, forbidden, nil)
	}
	if media == multipartMediaType {
		return errorReply(http.StatusUnsupportedMediaType, invalid, nil)
	}
	if media != formMediaType && request.Header.Get(headerVeneerFunction) != "1" {
		return errorReply(http.StatusForbidden, forbidden, nil)
	}
	if media == formMediaType {
		data, err := functionBody(writer, request)
		if err != nil {
			return bodyError(err)
		}
		return client.postForm(request, reg, data)
	}
	entry, found := findFunction(reg, request.URL.Path)
	if !found {
		return errorReply(http.StatusNotFound, notFound, nil)
	}
	if media != jsonMediaType {
		return errorReply(http.StatusUnsupportedMediaType, invalid, nil)
	}
	data, err := functionBody(writer, request)
	if err != nil {
		return bodyError(err)
	}
	args, ok := readArgs(data)
	if !ok {
		return errorReply(http.StatusBadRequest, invalid, nil)
	}
	return client.dispatch(request, entry, args)
}

func functionBody(writer http.ResponseWriter, request *http.Request) ([]byte, error) {
	if request.Body == nil {
		return nil, nil
	}
	return io.ReadAll(http.MaxBytesReader(writer, request.Body, maxFunctionBody))
}

func findFunction(reg *Registry, path string) (functionEntry, bool) {
	name, ok := strings.CutPrefix(path, functionPrefix)
	if !ok || reg == nil || !functionName.MatchString(name) {
		return functionEntry{}, false
	}
	return reg.lookup(name)
}

func (client *Client) allowedOrigin(request *http.Request) bool {
	origins := request.Header.Values("Origin")
	if len(origins) != 1 {
		return false
	}
	origin, err := url.Parse(origins[0])
	if err != nil || !validSidecarURL(origin) || origin.Path != "" {
		return false
	}
	same := requestScheme(request) + "://" + request.Host
	return strings.EqualFold(same, origin.String()) || slices.Contains(client.cfg.AllowedOrigins, origin.String())
}

func requestScheme(request *http.Request) string {
	if request.TLS != nil {
		return "https"
	}
	return "http"
}

func bodyError(err error) functionReply {
	var limit *http.MaxBytesError
	if errors.As(err, &limit) {
		return errorReply(http.StatusRequestEntityTooLarge, invalid, nil)
	}
	return errorReply(http.StatusBadRequest, invalid, nil)
}

func readArgs(data []byte) (orderedObject, bool) {
	value, err := readValue(data)
	body, ok := value.(orderedObject)
	if err != nil || !ok || len(body.keys) != 1 {
		return orderedObject{}, false
	}
	args, ok := body.values["args"].(orderedObject)
	return args, ok
}

func (client *Client) dispatch(request *http.Request, entry functionEntry, input orderedObject) functionReply {
	args := schemaInstance(input, nil).(map[string]any)
	if err := entry.validators.args.Validate(args); err != nil {
		return argumentError(err, entry.Args, input)
	}
	checked := handlerValue(args).(Props)
	if entry.Runtime == runtimeJS {
		return client.forward(request, entry, checked)
	}
	return runGo(request, entry, checked)
}

func runGo(request *http.Request, entry functionEntry, args Props) (reply functionReply) {
	defer func() {
		if recover() != nil {
			reply = failureReply()
		}
	}()
	result, err := entry.handler(request.Context(), args)
	if err != nil {
		return failureReply()
	}
	value, ok := shapeResult(entry.validators.result, result.Value)
	if !ok {
		return failureReply()
	}
	return successReply(value, result.Refresh)
}

func successReply(value any, refresh bool) functionReply {
	return encodeReply(http.StatusOK, struct {
		OK      bool `json:"ok"`
		Value   any  `json:"value"`
		Refresh bool `json:"refresh"`
	}{true, value, refresh})
}

func shapeResult(schema *jsonschema.Schema, input any) (any, bool) {
	encoded, err := wireJSON(input)
	if err != nil {
		return nil, false
	}
	value, err := readValue(encoded)
	if err != nil {
		return nil, false
	}
	shaped := schemaInstance(value, schema)
	if schema.Validate(shaped) != nil {
		return nil, false
	}
	return handlerValue(shaped), true
}

func errorReply(status int, kind errorKind, fields []issue) functionReply {
	return encodeReply(status, struct {
		OK    bool          `json:"ok"`
		Error functionError `json:"error"`
	}{Error: functionError{Kind: kind, Fields: fields}})
}

func encodeReply(status int, value any) functionReply {
	encoded, err := wireJSON(value)
	if err != nil {
		return failureReply()
	}
	return functionReply{status: status, body: encoded}
}

func failureReply() functionReply {
	return functionReply{
		status: http.StatusInternalServerError,
		body:   []byte(`{"ok":false,"error":{"kind":"failed"}}`),
	}
}

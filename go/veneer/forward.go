package veneer

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

func readManifest(data []byte, reg *Registry) error {
	var manifest struct {
		Version   int             `json:"version"`
		Functions []functionEntry `json:"functions"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if !json.Valid(data) || decoder.Decode(&manifest) != nil || manifest.Version != 1 || manifest.Functions == nil {
		return errors.New("veneer: invalid JavaScript manifest")
	}
	for _, entry := range manifest.Functions {
		if entry.Runtime != runtimeJS || !functionName.MatchString(entry.Name) {
			return errors.New("veneer: invalid JavaScript function declaration")
		}
		validators, err := compileSchema(entry.Schema)
		if err != nil {
			return errors.New("veneer: invalid JavaScript function declaration")
		}
		entry.validators = validators
		if err := reg.add(entry); err != nil {
			return err
		}
	}
	return nil
}

func (client *Client) forward(request *http.Request, entry functionEntry, args Props) functionReply {
	if client.cfg.Token == "" {
		return failureReply()
	}
	props, err := client.functionContext(request)
	if err != nil {
		return failureReply()
	}
	data, err := json.Marshal(struct {
		Name    string `json:"name"`
		Args    Props  `json:"args"`
		Context Props  `json:"context"`
	}{entry.Name, args, props})
	if err != nil {
		return failureReply()
	}
	status, body, err := client.call(request.Context(), "/function", data, client.cfg.FunctionTimeout)
	if err != nil || replyContainsToken(body, client.cfg.Token) {
		return failureReply()
	}
	return forwardedReply(status, body, entry.validators.result)
}

func replyContainsToken(body []byte, token string) bool {
	if !bytes.Contains(body, []byte(token)) && bytes.IndexByte(body, '\\') == -1 {
		return false
	}
	return replyObjectContainsToken(body, token, false)
}

func replyObjectContainsToken(body []byte, token string, errorObject bool) bool {
	decoder := json.NewDecoder(bytes.NewReader(body))
	if opening, err := decoder.Token(); err != nil || opening != json.Delim('{') {
		return jsonStringsContainToken(body, token)
	}
	for decoder.More() {
		field, err := decoder.Token()
		name, isName := field.(string)
		if err != nil || !isName {
			return false
		}
		var value json.RawMessage
		if decoder.Decode(&value) != nil {
			return false
		}
		if replyFieldContainsToken(name, value, token, errorObject) {
			return true
		}
	}
	return false
}

func replyFieldContainsToken(name string, value json.RawMessage, token string, errorObject bool) bool {
	if !replyProtocolKey(name, errorObject) && strings.Contains(name, token) {
		return true
	}
	if !errorObject && name == "error" {
		return replyObjectContainsToken(value, token, true)
	}
	return jsonStringsContainToken(value, token)
}

func replyProtocolKey(name string, errorObject bool) bool {
	if errorObject {
		return name == "kind" || name == "fields"
	}
	switch name {
	case "ok", "value", "refresh", "error":
		return true
	default:
		return false
	}
}

func jsonStringsContainToken(body []byte, token string) bool {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	for item, err := decoder.Token(); err == nil; item, err = decoder.Token() {
		if text, ok := item.(string); ok && strings.Contains(text, token) {
			return true
		}
	}
	return false
}

func (client *Client) functionContext(request *http.Request) (Props, error) {
	if client.cfg.FunctionContext == nil {
		return Props{}, nil
	}
	props, err := client.cfg.FunctionContext(request)
	return objectOrEmpty(props), err
}

func forwardedReply(status int, body []byte, schema *jsonschema.Schema) functionReply {
	var object map[string]json.RawMessage
	if json.Unmarshal(body, &object) != nil {
		return failureReply()
	}
	switch status {
	case http.StatusOK:
		return forwardedSuccess(object, body, schema)
	case http.StatusUnprocessableEntity:
		if validFailure(object, invalid) {
			return functionReply{status: status, body: body}
		}
	case http.StatusNotFound:
		if validFailure(object, notFound) {
			return functionReply{status: status, body: body}
		}
	}
	return failureReply()
}

func forwardedSuccess(object map[string]json.RawMessage, body []byte, schema *jsonschema.Schema) functionReply {
	var refresh *bool
	var value any
	if len(object) != 3 || string(object["ok"]) != "true" ||
		json.Unmarshal(object["refresh"], &refresh) != nil || refresh == nil ||
		json.Unmarshal(object["value"], &value) != nil {
		return failureReply()
	}
	shaped, ok := shapeResult(schema, value)
	if !ok {
		return failureReply()
	}
	if reflect.DeepEqual(shaped, value) {
		return functionReply{status: http.StatusOK, body: body}
	}
	return successReply(shaped, *refresh)
}

func validFailure(object map[string]json.RawMessage, kind errorKind) bool {
	if len(object) != 2 || string(object["ok"]) != "false" {
		return false
	}
	var detail map[string]json.RawMessage
	if json.Unmarshal(object["error"], &detail) != nil {
		return false
	}
	var got errorKind
	if json.Unmarshal(detail["kind"], &got) != nil || got != kind {
		return false
	}
	if kind == notFound {
		return len(detail) == 1
	}
	var fields map[string][]any
	if len(detail) != 2 || json.Unmarshal(detail["fields"], &fields) != nil || fields == nil {
		return false
	}
	for _, messages := range fields {
		if len(messages) == 0 || !isTextArray(messages) {
			return false
		}
	}
	return true
}

func isTextArray(list []any) bool {
	for _, item := range list {
		if _, ok := item.(string); !ok {
			return false
		}
	}
	return true
}

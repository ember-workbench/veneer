package veneer

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"
)

const maxCookieJSON = 3000

type formState struct {
	Name   string          `json:"name"`
	Error  json.RawMessage `json:"error"`
	Values json.RawMessage `json:"values,omitempty"`
}

func formCookieName(request *http.Request) string {
	if request.TLS != nil {
		return "__Host-veneer-form"
	}
	return "veneer-form"
}

func formCookieHeader(request *http.Request, value, age string) string {
	suffix := ""
	if request.TLS != nil {
		suffix = "; Secure"
	}
	return formCookieName(request) + "=" + value + "; Path=/; Max-Age=" + age + "; SameSite=Lax; HttpOnly" + suffix
}

func encodeFormCookie(request *http.Request, state formState) string {
	data, _ := wireJSON(state)
	if len(data) > maxCookieJSON {
		state.Values = nil
		data, _ = wireJSON(state)
	}
	if len(data) > maxCookieJSON {
		state.Error = json.RawMessage(`{"kind":"invalid"}`)
		data, _ = wireJSON(state)
	}
	return formCookieHeader(request, base64.RawURLEncoding.EncodeToString(data), "60")
}

func takeFormCookie(request *http.Request) (json.RawMessage, string) {
	value, found := rawFormCookie(request)
	if !found {
		return nil, ""
	}
	deletion := formCookieHeader(request, "", "0")
	if len(value) > base64.RawURLEncoding.EncodedLen(maxCookieJSON) {
		return nil, deletion
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(value)
	if err != nil || base64.RawURLEncoding.EncodeToString(data) != value || !validFormState(data) {
		return nil, deletion
	}
	return data, deletion
}

func rawFormCookie(request *http.Request) (string, bool) {
	name := formCookieName(request)
	for _, header := range request.Header.Values("Cookie") {
		for _, part := range strings.Split(header, ";") {
			key, value, found := strings.Cut(part, "=")
			if found && strings.TrimSpace(key) == name {
				return strings.TrimSpace(value), true
			}
		}
	}
	return "", false
}

func validFormState(data []byte) bool {
	if !utf8.Valid(data) {
		return false
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(data, &fields) != nil || !onlyKeys(fields, "name", "error", "values") {
		return false
	}
	var name string
	if json.Unmarshal(fields["name"], &name) != nil || !functionName.MatchString(name) || !validFormError(fields["error"]) {
		return false
	}
	return fields["values"] == nil || textObject(fields["values"], true)
}

func validFormError(raw json.RawMessage) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || !onlyKeys(fields, "kind", "fields") {
		return false
	}
	var kind errorKind
	if json.Unmarshal(fields["kind"], &kind) != nil {
		return false
	}
	switch kind {
	case invalid:
		return fields["fields"] == nil || textObject(fields["fields"], false)
	case forbidden, notFound, failed:
		return len(fields) == 1
	default:
		return false
	}
}

func onlyKeys(fields map[string]json.RawMessage, allowed ...string) bool {
	for key := range fields {
		if !contains(allowed, key) {
			return false
		}
	}
	return true
}

func contains(items []string, value string) bool {
	for _, item := range items {
		if item == value {
			return true
		}
	}
	return false
}

func textObject(raw json.RawMessage, allowString bool) bool {
	var values map[string]any
	if json.Unmarshal(raw, &values) != nil || values == nil {
		return false
	}
	for _, value := range values {
		if _, ok := value.(string); ok && allowString {
			continue
		}
		list, ok := value.([]any)
		if !ok {
			return false
		}
		for _, item := range list {
			if _, ok := item.(string); !ok {
				return false
			}
		}
	}
	return true
}

package veneer

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	formMediaType      = "application/x-www-form-urlencoded"
	multipartMediaType = "multipart/form-data"
)

var (
	integerText  = regexp.MustCompile(`^-?(0|[1-9][0-9]*)$`)
	numberText   = regexp.MustCompile(`^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$`)
	passwordName = regexp.MustCompile(`(^|-)password(-|$)`)
)

type formFields struct {
	names  []string
	values url.Values
}

func readForm(data []byte) (formFields, error) {
	fields := formFields{values: make(url.Values)}
	for remaining := string(data); remaining != ""; {
		part, rest, _ := strings.Cut(remaining, "&")
		remaining = rest
		if part == "" {
			continue
		}
		left, right, _ := strings.Cut(part, "=")
		name, nameErr := url.QueryUnescape(left)
		text, textErr := url.QueryUnescape(right)
		if nameErr != nil || textErr != nil || !utf8.ValidString(name) || !utf8.ValidString(text) {
			return fields, errInvalidJSON
		}
		if _, ok := fields.values[name]; !ok {
			fields.names = append(fields.names, name)
		}
		fields.values.Add(name, text)
	}
	return fields, nil
}

func newObject() orderedObject { return orderedObject{values: make(map[string]any)} }

func (object *orderedObject) set(key string, value any) {
	if _, exists := object.values[key]; !exists {
		object.keys = append(object.keys, key)
	}
	object.values[key] = value
}

func (object orderedObject) MarshalJSON() ([]byte, error) {
	var data bytes.Buffer
	data.WriteByte('{')
	for index, key := range object.keys {
		if index > 0 {
			data.WriteByte(',')
		}
		name, _ := wireJSON(key)
		value, err := wireJSON(object.values[key])
		if err != nil {
			return nil, err
		}
		data.Write(name)
		data.WriteByte(':')
		data.Write(value)
	}
	data.WriteByte('}')
	return data.Bytes(), nil
}

func readFormArgs(schema Node, fields formFields) orderedObject {
	out := newObject()
	for _, name := range fields.names {
		if strings.HasPrefix(name, "_veneer_") {
			continue
		}
		keys := strings.Split(name, ".")
		leaf, optional := formSchema(schema, keys)
		texts := fields.values[name]
		last := texts[len(texts)-1]
		if leaf == nil || !setFormField(&out, keys, leaf, optional, texts) {
			out.set(name, last)
		}
	}
	defaultsForBoxes(schema, &out)
	return out
}

func formSchema(node Node, keys []string) (Node, bool) {
	optional := false
	for _, key := range keys {
		properties, _ := node["properties"].(map[string]any)
		required, _ := node["required"].([]any)
		child, _ := properties[key].(map[string]any)
		if child == nil {
			return nil, false
		}
		node = child
		optional = !slices.Contains(required, any(key))
	}
	return node, optional
}

func setFormField(object *orderedObject, keys []string, leaf Node, optional bool, texts []string) bool {
	key := keys[0]
	existing, exists := object.values[key]
	if len(keys) > 1 {
		child, ok := existing.(orderedObject)
		if !ok {
			if exists && existing != nil {
				return false
			}
			child = newObject()
		}
		ok = setFormField(&child, keys[1:], leaf, optional, texts)
		object.set(key, child)
		return ok
	}
	if exists {
		return false
	}
	if items, ok := leaf["items"].(map[string]any); ok {
		values := make([]any, len(texts))
		for index, text := range texts {
			values[index] = formValue(items, text)
		}
		object.set(key, values)
	} else {
		text := texts[len(texts)-1]
		value := formValue(leaf, text)
		if !optional || text != "" || value == nil {
			object.set(key, value)
		}
	}
	return true
}

func defaultsForBoxes(node Node, object *orderedObject) {
	properties, _ := node["properties"].(map[string]any)
	for key, value := range properties {
		child, _ := value.(map[string]any)
		kind, _ := schemaType(child)
		existing, exists := object.values[key]
		if !exists && kind == kindBoolean {
			object.set(key, false)
		}
		if nested, ok := existing.(orderedObject); ok {
			defaultsForBoxes(child, &nested)
			object.set(key, nested)
		}
	}
}

func formValue(schema Node, text string) any {
	if items, ok := schema["enum"].([]any); ok {
		return formEnumValue(items, text)
	}
	kind, nullable := schemaType(schema)
	if text == "" && (nullable || kind == kindNull) {
		return nil
	}
	switch kind {
	case kindInteger:
		if len(text) <= 17 && integerText.MatchString(text) {
			number, _ := strconv.ParseFloat(text, 64)
			return number
		}
	case kindNumber:
		if numberText.MatchString(text) {
			if number, err := strconv.ParseFloat(text, 64); err == nil {
				return number
			}
		}
	case kindBoolean:
		if text == "true" || text == "on" {
			return true
		}
		if text == "false" {
			return false
		}
	}
	return text
}

func formEnumValue(items []any, text string) any {
	for _, item := range items {
		if number, ok := item.(float64); ok && strconv.FormatFloat(number, 'f', -1, 64) == text {
			return number
		}
	}
	return text
}

func (client *Client) postForm(request *http.Request, reg *Registry, data []byte) functionReply {
	fields, err := readForm(data)
	if err != nil {
		return errorReply(http.StatusBadRequest, invalid, nil)
	}
	entry, found := findFunction(reg, request.URL.Path)
	if !found {
		return errorReply(http.StatusNotFound, notFound, nil)
	}
	reply := client.dispatch(request, entry, readFormArgs(entry.Args, fields))
	if reply.status == http.StatusNotFound || request.Header.Get(headerVeneerFunction) == "1" {
		return reply
	}
	return formRedirect(request, entry, fields, reply)
}

func formRedirect(
	request *http.Request, entry functionEntry, fields formFields, reply functionReply,
) functionReply {
	path := "/"
	if parts := fields.values["_veneer_return"]; len(parts) > 0 {
		back := parts[len(parts)-1]
		if localPath(back) && !strings.ContainsFunc(back, func(char rune) bool { return char < 33 || char > 126 }) {
			path = back
		}
	}
	headers := http.Header{headerLocation: {path}}
	if reply.status != http.StatusOK {
		var outcome struct {
			Error json.RawMessage `json:"error"`
		}
		if json.Unmarshal(reply.body, &outcome) == nil {
			state := formState{Name: entry.Name, Error: outcome.Error}
			values := cookieValues(entry.Args, fields)
			state.Values, _ = wireJSON(values)
			headers.Set(headerSetCookie, encodeFormCookie(request, state))
		}
	}
	return functionReply{status: http.StatusSeeOther, headers: headers}
}

func cookieValues(schema Node, fields formFields) orderedObject {
	values := newObject()
	for _, name := range fields.names {
		tail := name[strings.LastIndex(name, ".")+1:]
		if strings.HasPrefix(name, "_veneer_") || passwordName.MatchString(tail) {
			continue
		}
		leaf, _ := formSchema(schema, strings.Split(name, "."))
		texts := fields.values[name]
		if leaf["items"] != nil {
			values.set(name, texts)
		} else {
			values.set(name, texts[len(texts)-1])
		}
	}
	return values
}

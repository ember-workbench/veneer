package veneer

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"unicode/utf8"
)

const maxFunctionDepth = 32

var errInvalidJSON = errors.New("veneer: invalid function JSON")

type orderedObject struct {
	values map[string]any
	keys   []string
}

func newObject() *orderedObject {
	return &orderedObject{values: make(map[string]any)}
}

func (object *orderedObject) set(key string, value any) {
	if _, exists := object.values[key]; !exists {
		object.keys = append(object.keys, key)
	}
	object.values[key] = value
}

func readValue(data []byte) (any, error) {
	if !utf8.Valid(data) {
		return nil, errInvalidJSON
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	value, err := readToken(decoder, 1)
	if err != nil {
		return nil, err
	}
	if _, err = decoder.Token(); err != io.EOF {
		return nil, errInvalidJSON
	}
	return value, nil
}

func readToken(decoder *json.Decoder, depth int) (any, error) {
	token, err := decoder.Token()
	if err != nil {
		return nil, err
	}
	switch token {
	case json.Delim('{'), json.Delim('['):
		if depth > maxFunctionDepth {
			return nil, errInvalidJSON
		}
		if token == json.Delim('{') {
			return readObject(decoder, depth)
		}
		return readArray(decoder, depth)
	default:
		return token, nil
	}
}

func readObject(decoder *json.Decoder, depth int) (*orderedObject, error) {
	object := newObject()
	for decoder.More() {
		token, err := decoder.Token()
		key, ok := token.(string)
		if err != nil || !ok {
			return object, errInvalidJSON
		}
		value, err := readToken(decoder, depth+1)
		if err != nil {
			return object, err
		}
		object.set(key, value)
	}
	_, err := decoder.Token()
	return object, err
}

func readArray(decoder *json.Decoder, depth int) ([]any, error) {
	array := make([]any, 0)
	for decoder.More() {
		value, err := readToken(decoder, depth+1)
		if err != nil {
			return nil, err
		}
		array = append(array, value)
	}
	_, err := decoder.Token()
	return array, err
}

func wireJSON(value any) ([]byte, error) {
	var data bytes.Buffer
	encoder := json.NewEncoder(&data)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return literalSeparators(bytes.TrimSuffix(data.Bytes(), []byte("\n"))), nil
}

func literalSeparators(data []byte) []byte {
	if !bytes.Contains(data, []byte(`\u202`)) {
		return data
	}
	out := make([]byte, 0, len(data))
	for index := 0; index < len(data); index++ {
		rest := data[index:]
		switch {
		case bytes.HasPrefix(rest, []byte(`\\`)):
			out = append(out, '\\', '\\')
			index++
		case bytes.HasPrefix(rest, []byte(`\u2028`)):
			out = append(out, "\u2028"...)
			index += 5
		case bytes.HasPrefix(rest, []byte(`\u2029`)):
			out = append(out, "\u2029"...)
			index += 5
		default:
			out = append(out, data[index])
		}
	}
	return out
}

type orderedFields []issue

func (fields orderedFields) MarshalJSON() ([]byte, error) {
	var data bytes.Buffer
	data.WriteByte('{')
	for index, field := range fields {
		if index != 0 {
			data.WriteByte(',')
		}
		key, _ := wireJSON(field.path)
		text, _ := wireJSON([]string{field.message})
		data.Write(key)
		data.WriteByte(':')
		data.Write(text)
	}
	data.WriteByte('}')
	return data.Bytes(), nil
}

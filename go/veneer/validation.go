package veneer

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"github.com/santhosh-tekuri/jsonschema/v6/kind"
)

// A result schema projects declared fields before validation. A nil schema keeps all input fields.
func schemaInstance(value any, result *jsonschema.Schema) any {
	switch value := value.(type) {
	case *orderedObject:
		object := make(map[string]any, len(value.values))
		for key, child := range value.values {
			var property *jsonschema.Schema
			if result != nil {
				property = result.Properties[key]
				if property == nil {
					continue
				}
			}
			object[key] = schemaInstance(child, property)
		}
		return object
	case []any:
		var item *jsonschema.Schema
		if result != nil {
			item = result.Items2020
		}
		list := make([]any, len(value))
		for index, child := range value {
			list[index] = schemaInstance(child, item)
		}
		return list
	default:
		return value
	}
}

func handlerValue(value any) any {
	switch value := value.(type) {
	case map[string]any:
		for key, child := range value {
			value[key] = handlerValue(child)
		}
		return Props(value)
	case []any:
		for index, child := range value {
			value[index] = handlerValue(child)
		}
	}
	return value
}

type issue struct{ path, message string }

type fieldErrors struct {
	failure  jsonschema.ErrorKind
	message  string
	children map[string]*fieldErrors
}

func argumentError(err error, schema Node, input *orderedObject) functionReply {
	var validationErr *jsonschema.ValidationError
	if !errors.As(err, &validationErr) {
		return failureReply()
	}
	var fields fieldErrors
	fields.collect(validationErr)
	issues := fields.appendIssues(nil, schema, input, "")
	if len(issues) == 0 {
		return failureReply()
	}
	return errorReply(http.StatusUnprocessableEntity, invalid, issues)
}

func (fields *fieldErrors) child(key string) *fieldErrors {
	if fields.children == nil {
		fields.children = make(map[string]*fieldErrors)
	}
	if fields.children[key] == nil {
		fields.children[key] = new(fieldErrors)
	}
	return fields.children[key]
}

func (fields *fieldErrors) collect(err *jsonschema.ValidationError) {
	switch failure := err.ErrorKind.(type) {
	case *kind.Schema, *kind.Group:
		for _, cause := range err.Causes {
			fields.collect(cause)
		}
	default:
		at := fields
		for _, segment := range err.InstanceLocation {
			at = at.child(segment)
		}
		switch failure := failure.(type) {
		case *kind.Required:
			for _, key := range failure.Missing {
				at.child(key).message = "is required"
			}
		case *kind.AdditionalProperties:
			for _, key := range failure.Properties {
				at.child(key).message = "is not allowed"
			}
		default:
			at.failure = failure
		}
	}
}

// Declared keys are sorted; extras retain input order. Array bounds take precedence over item errors.
func (fields *fieldErrors) appendIssues(issues []issue, schema Node, input any, path string) []issue {
	if fields.message != "" {
		return append(issues, issue{path, fields.message})
	}
	if fields.failure != nil {
		return append(issues, issue{path, validationMessage(fields.failure, schema, input)})
	}
	switch value := input.(type) {
	case *orderedObject:
		return fields.appendObjectIssues(issues, schema, value, path)
	case []any:
		return fields.appendItemIssues(issues, schema, value, path)
	default:
		return issues
	}
}

func (fields *fieldErrors) appendObjectIssues(
	issues []issue, schema Node, object *orderedObject, path string,
) []issue {
	properties := schema["properties"].(map[string]any)
	for _, key := range slices.Sorted(maps.Keys(properties)) {
		if child := fields.children[key]; child != nil {
			property := properties[key].(map[string]any)
			issues = child.appendIssues(issues, property, object.values[key], fieldPath(path, key))
		}
	}
	for _, key := range object.keys {
		if child := fields.children[key]; child != nil && properties[key] == nil {
			issues = append(issues, issue{fieldPath(path, key), child.message})
		}
	}
	return issues
}

func (fields *fieldErrors) appendItemIssues(issues []issue, schema Node, list []any, path string) []issue {
	item := schema["items"].(map[string]any)
	for index, element := range list {
		key := strconv.Itoa(index)
		if child := fields.children[key]; child != nil {
			issues = child.appendIssues(issues, item, element, fieldPath(path, key))
		}
	}
	return issues
}

func fieldPath(path, key string) string {
	if path == "" {
		return key
	}
	return path + "." + key
}

func validationMessage(failure jsonschema.ErrorKind, schema Node, input any) string {
	name, nullable := schemaType(schema)
	bound := limits[name]
	switch failure := failure.(type) {
	case *kind.Type:
		return typeMessage(name, nullable)
	case *kind.Enum:
		return enumMessage(failure.Want)
	case *kind.MinLength, *kind.MinItems, *kind.Not:
		return countMessage(bound.noun, int64(schema[bound.min].(float64)), "more")
	case *kind.MaxLength, *kind.MaxItems:
		return countMessage(bound.noun, int64(schema[bound.max].(float64)), "fewer")
	case *kind.Minimum:
		return numericMessage(schema, input, bound.min, "more")
	case *kind.Maximum:
		return numericMessage(schema, input, bound.max, "less")
	default:
		return "is invalid"
	}
}

func enumMessage(choices []any) string {
	quoted := make([]string, 0, len(choices))
	for _, item := range choices {
		encoded, _ := wireJSON(item)
		quoted = append(quoted, string(encoded))
	}
	return "must be one of " + strings.Join(quoted, ", ")
}

func numericMessage(schema Node, input any, bound, direction string) string {
	name, nullable := schemaType(schema)
	if name == kindInteger && math.Abs(input.(float64)) > maxSafeInteger {
		return typeMessage(name, nullable)
	}
	encoded, _ := json.Marshal(schema[bound])
	return fmt.Sprintf("must be %s or %s", encoded, direction)
}

func typeMessage(name schemaKind, nullable bool) string {
	message := "must be " + schemaNouns[name]
	if nullable {
		message += " or null"
	}
	return message
}

func countMessage(noun string, limit int64, direction string) string {
	if limit != 1 {
		noun += "s"
	}
	return fmt.Sprintf("must have %d %s or %s", limit, noun, direction)
}

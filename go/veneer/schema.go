package veneer

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

type schemaKind string

const (
	kindString  schemaKind = "string"
	kindInteger schemaKind = "integer"
	kindNumber  schemaKind = "number"
	kindBoolean schemaKind = "boolean"
	kindNull    schemaKind = "null"
	kindArray   schemaKind = "array"
	kindObject  schemaKind = "object"
)

type bounds struct{ min, max, noun string }

var limits = map[schemaKind]bounds{
	kindString:  {"minLength", "maxLength", "character"},
	kindArray:   {"minItems", "maxItems", "item"},
	kindInteger: {"minimum", "maximum", ""},
	kindNumber:  {"minimum", "maximum", ""},
}

var schemaNouns = map[schemaKind]string{
	kindString:  "a string",
	kindInteger: "an integer",
	kindNumber:  "a number",
	kindBoolean: "true or false",
	kindNull:    "null",
	kindArray:   "a list",
	kindObject:  "an object",
}

func schemaType(node Node) (schemaKind, bool) {
	if name, ok := node["type"].(string); ok {
		return schemaKind(name), false
	}
	if names, ok := node["type"].([]any); ok && len(names) == 2 && names[1] == string(kindNull) {
		if name, ok := names[0].(string); ok && name != string(kindNull) {
			return schemaKind(name), true
		}
	}
	return "", false
}

func validSchema(schema Schema) bool {
	return schema.Args["type"] == string(kindObject) && validNode(schema.Args, 1) && validNode(schema.Result, 1)
}

func validNode(node Node, depth int) bool {
	if depth > maxFunctionDepth {
		return false
	}
	if values, exists := node["enum"]; exists {
		return len(node) == 1 && validEnum(values)
	}
	name, _ := schemaType(node)
	if _, ok := schemaNouns[name]; !ok || !allowedSchemaKeys(node, name) || !validBounds(node, limits[name]) {
		return false
	}
	switch name {
	case kindObject:
		return validProperties(node, depth)
	case kindArray:
		child, _ := node["items"].(map[string]any)
		return validNode(child, depth+1)
	default:
		return true
	}
}

func allowedSchemaKeys(node Node, name schemaKind) bool {
	bound := limits[name]
	for key := range node {
		if key == "type" || key != "" && (key == bound.min || key == bound.max) {
			continue
		}
		if name == kindObject && slices.Contains([]string{"properties", "required", "additionalProperties"}, key) {
			continue
		}
		if name == kindArray && key == "items" {
			continue
		}
		return false
	}
	return true
}

func validBounds(node Node, bound bounds) bool {
	low, hasLow := node[bound.min]
	high, hasHigh := node[bound.max]
	min, minOK := low.(float64)
	max, maxOK := high.(float64)
	if hasLow && !minOK || hasHigh && !maxOK || hasLow && hasHigh && min > max {
		return false
	}
	return bound.noun == "" || (!hasLow || safeInteger(min) && min >= 0) && (!hasHigh || safeInteger(max) && max >= 0)
}

func validEnum(value any) bool {
	items, ok := value.([]any)
	if !ok || len(items) == 0 {
		return false
	}
	seen := make(map[any]bool)
	for _, item := range items {
		switch value := item.(type) {
		case string:
		case float64:
			if !safeInteger(value) {
				return false
			}
		default:
			return false
		}
		if seen[item] {
			return false
		}
		seen[item] = true
	}
	return true
}

func validProperties(node Node, depth int) bool {
	properties, ok := node["properties"].(map[string]any)
	required, list := node["required"].([]any)
	if !ok || !list || node["additionalProperties"] != false {
		return false
	}
	for name, child := range properties {
		schema, _ := child.(map[string]any)
		if !functionName.MatchString(name) || !validNode(schema, depth+1) {
			return false
		}
	}
	return sortRequired(required, properties)
}

func sortRequired(required []any, properties map[string]any) bool {
	names := make([]string, 0, len(required))
	for _, value := range required {
		key, ok := value.(string)
		if !ok || properties[key] == nil {
			return false
		}
		names = append(names, key)
	}
	slices.Sort(names)
	if len(slices.Compact(slices.Clone(names))) != len(names) {
		return false
	}
	for index, name := range names {
		required[index] = name
	}
	return true
}

func safeInteger(number float64) bool {
	return math.Abs(number) <= 1<<53-1 && math.Trunc(number) == number
}

type issue struct{ path, message string }

type validation struct {
	issues []issue
	shape  bool
}

func (check *validation) value(schema Node, value any, path string) any {
	if message := valueError(schema, value); message != "" {
		check.issues = append(check.issues, issue{path, message})
		return nil
	}
	switch typed := value.(type) {
	case orderedObject:
		return check.object(schema, typed, path)
	case []any:
		items, _ := schema["items"].(map[string]any)
		for index, item := range typed {
			typed[index] = check.value(items, item, fieldPath(path, strconv.Itoa(index)))
		}
	}
	return value
}

func (check *validation) object(schema Node, object orderedObject, path string) Props {
	properties, _ := schema["properties"].(map[string]any)
	required, _ := schema["required"].([]any)
	out := make(Props)
	for _, key := range slices.Sorted(maps.Keys(properties)) {
		next := fieldPath(path, key)
		value, exists := object.values[key]
		if exists {
			child, _ := properties[key].(map[string]any)
			out[key] = check.value(child, value, next)
		} else if slices.Contains(required, any(key)) {
			check.issues = append(check.issues, issue{next, "is required"})
		}
	}
	if !check.shape {
		for _, key := range object.keys {
			if properties[key] == nil {
				check.issues = append(check.issues, issue{fieldPath(path, key), "is not allowed"})
			}
		}
	}
	return out
}

func fieldPath(path, key string) string {
	if path == "" {
		return key
	}
	return path + "." + key
}

func valueError(schema Node, value any) string {
	if valid, ok := schema["enum"].([]any); ok {
		return enumError(valid, value)
	}
	name, nullable := schemaType(schema)
	if nullable && value == nil {
		return ""
	}
	if !hasType(name, value) {
		suffix := ""
		if nullable {
			suffix = " or null"
		}
		return "must be " + schemaNouns[name] + suffix
	}
	return boundError(schema, limits[name], value)
}

func enumError(valid []any, value any) string {
	switch value.(type) {
	case string, float64:
		if slices.Contains(valid, value) {
			return ""
		}
	}
	choices := make([]string, 0, len(valid))
	for _, item := range valid {
		encoded, _ := wireJSON(item)
		choices = append(choices, string(encoded))
	}
	return "must be one of " + strings.Join(choices, ", ")
}

func hasType(name schemaKind, value any) bool {
	switch name {
	case kindString:
		_, ok := value.(string)
		return ok
	case kindInteger:
		number, ok := value.(float64)
		return ok && safeInteger(number)
	case kindNumber:
		_, ok := value.(float64)
		return ok
	case kindBoolean:
		_, ok := value.(bool)
		return ok
	case kindNull:
		return value == nil
	case kindArray:
		_, ok := value.([]any)
		return ok
	case kindObject:
		_, ok := value.(orderedObject)
		return ok
	default:
		return false
	}
}

func boundError(schema Node, bound bounds, value any) string {
	var actual float64
	switch value := value.(type) {
	case float64:
		actual = value
	case string:
		actual = float64(utf8.RuneCountInString(value))
	case []any:
		actual = float64(len(value))
	default:
		return ""
	}
	if min, ok := schema[bound.min].(float64); ok && actual < min {
		return boundMessage(bound.noun, min, "more")
	}
	if max, ok := schema[bound.max].(float64); ok && actual > max {
		return boundMessage(bound.noun, max, "fewer")
	}
	return ""
}

func boundMessage(noun string, value float64, direction string) string {
	if noun == "" {
		if direction == "fewer" {
			direction = "less"
		}
		number, _ := json.Marshal(value)
		return fmt.Sprintf("must be %s or %s", number, direction)
	}
	if value != 1 {
		noun += "s"
	}
	return fmt.Sprintf("must have %.0f %s or %s", value, noun, direction)
}

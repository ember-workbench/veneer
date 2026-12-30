package veneer

import (
	"maps"
	"math"
	"slices"

	"github.com/santhosh-tekuri/jsonschema/v6"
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

const maxSafeInteger = 1<<53 - 1

func safeInteger(number float64) bool {
	return math.Abs(number) <= maxSafeInteger && math.Trunc(number) == number
}

type functionValidators struct {
	args, result *jsonschema.Schema
}

func compileSchema(schema Schema) (functionValidators, error) {
	return compileSchemaWithLimit(schema, math.MaxInt)
}

func compileSchemaWithLimit(schema Schema, maxCount int64) (functionValidators, error) {
	if !validSchema(schema) {
		return functionValidators{}, errInvalidFunctionSchema
	}
	compiler := jsonschema.NewCompiler()
	compiler.DefaultDraft(jsonschema.Draft2020)
	const resource = "urn:veneer:function"
	err := compiler.AddResource(resource, map[string]any{
		"$defs": map[string]any{
			"args":   schemaDocument(schema.Args, maxCount),
			"result": schemaDocument(schema.Result, maxCount),
		},
	})
	if err != nil {
		return functionValidators{}, err
	}
	args, err := compiler.Compile(resource + "#/$defs/args")
	if err != nil {
		return functionValidators{}, err
	}
	result, err := compiler.Compile(resource + "#/$defs/result")
	return functionValidators{args: args, result: result}, err
}

// The manifest retains the caller's bounds. The compiled document also enforces JavaScript's safe integer range.
func schemaDocument(node Node, maxCount int64) map[string]any {
	document := maps.Clone(map[string]any(node))
	name, _ := schemaType(node)
	switch name {
	case kindInteger:
		setSafeIntegerBounds(document)
	case kindObject:
		properties := node["properties"].(map[string]any)
		children := make(map[string]any, len(properties))
		for key, child := range properties {
			children[key] = schemaDocument(child.(map[string]any), maxCount)
		}
		document["properties"] = children
	case kindArray:
		document["items"] = schemaDocument(node["items"].(map[string]any), maxCount)
	}
	if bound := limits[name]; bound.noun != "" {
		fitCountBounds(document, name, bound, maxCount)
	}
	return document
}

func setSafeIntegerBounds(document map[string]any) {
	if minimum, ok := document["minimum"].(float64); !ok || minimum < -maxSafeInteger {
		document["minimum"] = float64(-maxSafeInteger)
	}
	if maximum, ok := document["maximum"].(float64); !ok || maximum > maxSafeInteger {
		document["maximum"] = float64(maxSafeInteger)
	}
}

func fitCountBounds(document map[string]any, name schemaKind, bound bounds, maxCount int64) {
	if minimum, _ := document[bound.min].(float64); minimum > float64(maxCount) {
		delete(document, bound.min)
		document["not"] = map[string]any{"type": string(name)}
	}
	if maximum, _ := document[bound.max].(float64); maximum > float64(maxCount) {
		delete(document, bound.max)
	}
}

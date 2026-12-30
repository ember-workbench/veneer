package veneer_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/ember-workbench/veneer/go/veneer"
)

func objectNode(properties map[string]veneer.Node, required ...string) veneer.Node {
	if required == nil {
		required = []string{}
	}
	return veneer.Node{
		"type": "object", "properties": properties,
		"required": required, "additionalProperties": false,
	}
}

func TestFunctionSchemaValidationWire(t *testing.T) {
	args := objectNode(map[string]veneer.Node{
		"list": {"type": "array", "minItems": 2, "maxItems": 12, "items": veneer.Node{"type": "string"}},
		"nested": objectNode(map[string]veneer.Node{
			"count": {"type": []string{"integer", "null"}, "minimum": 3},
			"text":  {"type": "string", "minLength": 2, "maxLength": 3},
		}, "text", "count"),
		"choice": {"enum": []any{"<x>", 2}},
		"rate":   {"type": "number", "maximum": 0.25},
	}, "rate", "nested", "list", "choice")
	reg, err := veneer.NewRegistry(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := reg.Register("schema-check", veneer.Schema{Args: args, Result: veneer.Node{"type": "null"}},
		func(_ context.Context, got veneer.Props) (veneer.FunctionResult, error) {
			if _, ok := got["nested"].(veneer.Props); !ok {
				t.Errorf("handler received nested %T, want veneer.Props", got["nested"])
			}
			return veneer.FunctionResult{}, nil
		},
	); err != nil {
		t.Fatal(err)
	}
	args["properties"].(map[string]veneer.Node)["choice"]["enum"] = []any{"changed"}
	handler := clientFor(t, veneer.Config{}).FunctionHandler(reg)
	for _, sample := range []struct {
		name, args, body string
		status           int
	}{
		{
			name: "declared order and input order for extras",
			args: `{"z":0,"nested":{"z":0,"count":9007199254740992,"a":0},"list":[7],"a":0}`,
			body: `{"ok":false,"error":{"kind":"invalid","fields":{` +
				`"choice":["is required"],"list":["must have 2 items or more"],` +
				`"nested.count":["must be an integer or null"],"nested.text":["is required"],` +
				`"nested.z":["is not allowed"],"nested.a":["is not allowed"],` +
				`"rate":["is required"],"z":["is not allowed"],"a":["is not allowed"]}}}`,
			status: http.StatusUnprocessableEntity,
		},
		{
			name: "numeric indexes and exact enum and range messages",
			args: `{"choice":3,"list":["","",0,"","","","","","","",null],` +
				`"nested":{"count":2,"text":"😀"},"rate":0.5}`,
			body: `{"ok":false,"error":{"kind":"invalid","fields":{` +
				`"choice":["must be one of \"<x>\", 2"],"list.2":["must be a string"],` +
				`"list.10":["must be a string"],"nested.count":["must be 3 or more"],` +
				`"nested.text":["must have 2 characters or more"],"rate":["must be 0.25 or less"]}}}`,
			status: http.StatusUnprocessableEntity,
		},
		{
			name: "nullable and detached declaration",
			args: `{"choice":"<x>","list":["a","b"],"nested":{"count":null,"text":"😀a"},"rate":0}`,
			body: `{"ok":true,"value":null,"refresh":false}`, status: http.StatusOK,
		},
	} {
		t.Run(sample.name, func(t *testing.T) {
			reply := schemaCall(handler, sample.args)
			if reply.Code != sample.status || reply.Body.String() != sample.body {
				t.Fatalf("got %d %s; want %d %s", reply.Code, reply.Body.String(), sample.status, sample.body)
			}
		})
	}
}

func TestFunctionSchemaShapesNestedResultsBeforeValidation(t *testing.T) {
	reg, err := veneer.NewRegistry(nil)
	if err != nil {
		t.Fatal(err)
	}
	result := veneer.Node{"type": "array", "items": objectNode(
		map[string]veneer.Node{"keep": {"type": "integer"}}, "keep",
	)}
	if err := reg.Register("schema-check", veneer.Schema{Args: objectNode(map[string]veneer.Node{}), Result: result},
		func(context.Context, veneer.Props) (veneer.FunctionResult, error) {
			return veneer.FunctionResult{Value: []veneer.Props{{"keep": 1, "private": true}}}, nil
		},
	); err != nil {
		t.Fatal(err)
	}
	reply := schemaCall(clientFor(t, veneer.Config{}).FunctionHandler(reg), `{}`)
	const want = `{"ok":true,"value":[{"keep":1}],"refresh":false}`
	if reply.Code != http.StatusOK || reply.Body.String() != want {
		t.Fatalf("got %d %s; want 200 %s", reply.Code, reply.Body.String(), want)
	}
}

func schemaCall(handler http.Handler, args string) *httptest.ResponseRecorder {
	reply := httptest.NewRecorder()
	handler.ServeHTTP(reply, fixtureHTTP(fixtureRequest{
		Method: http.MethodPost, Path: "/_veneer/fn/schema-check", Body: `{"args":` + args + `}`,
		Headers: map[string]string{
			"Content-Type": "application/json", "Origin": "http://app.test", "Veneer-Function": "1",
		},
	}))
	return reply
}

func TestFunctionSchemaPreservesLargeLengthBounds(t *testing.T) {
	reg, err := veneer.NewRegistry(nil)
	if err != nil {
		t.Fatal(err)
	}
	args := objectNode(map[string]veneer.Node{
		"short": {"type": "string", "maxLength": float64(2147483648)},
		"long":  {"type": []string{"string", "null"}, "minLength": float64(2147483648)},
	}, "short", "long")
	if err := reg.Register("schema-check", veneer.Schema{Args: args, Result: veneer.Node{"type": "null"}},
		func(context.Context, veneer.Props) (veneer.FunctionResult, error) {
			return veneer.FunctionResult{}, nil
		},
	); err != nil {
		t.Fatal(err)
	}
	handler := clientFor(t, veneer.Config{}).FunctionHandler(reg)
	for _, sample := range []struct {
		name, args, body string
		status           int
	}{
		{"oversized minimum", `{"short":"a","long":"a"}`,
			`{"ok":false,"error":{"kind":"invalid","fields":{"long":["must have 2147483648 characters or more"]}}}`,
			http.StatusUnprocessableEntity},
		{"nullable", `{"short":"a","long":null}`, `{"ok":true,"value":null,"refresh":false}`, http.StatusOK},
	} {
		t.Run(sample.name, func(t *testing.T) {
			reply := schemaCall(handler, sample.args)
			if reply.Code != sample.status || reply.Body.String() != sample.body {
				t.Fatalf("got %d %s; want %d %s", reply.Code, reply.Body.String(), sample.status, sample.body)
			}
		})
	}
}

func TestFunctionSchemaRejectsKeywordsOutsideSubset(t *testing.T) {
	reg, err := veneer.NewRegistry(nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, sample := range []struct {
		name   string
		result veneer.Node
	}{
		{"unsupported keyword", veneer.Node{"type": "string", "pattern": "^a"}},
		{"fractional length", veneer.Node{"type": "string", "minLength": 0.5}},
		{"reversed nullable types", veneer.Node{"type": []string{"null", "string"}}},
		{"unknown required key", objectNode(map[string]veneer.Node{}, "missing")},
		{"inverted bounds", veneer.Node{"type": "number", "minimum": 2, "maximum": 1}},
	} {
		t.Run(sample.name, func(t *testing.T) {
			err := reg.Register("schema-check", veneer.Schema{Args: objectNode(map[string]veneer.Node{}), Result: sample.result},
				func(context.Context, veneer.Props) (veneer.FunctionResult, error) {
					return veneer.FunctionResult{}, nil
				},
			)
			if err == nil || err.Error() != "veneer: invalid function schema" {
				t.Fatalf("got %v; want invalid function schema", err)
			}
		})
	}
}

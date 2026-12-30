package veneer

import (
	"math"
	"net/http"
	"testing"
)

func TestCompileSchemaPreservesLargeBoundsWith32BitCounts(t *testing.T) {
	const bound = float64(math.MaxInt32) + 1
	args := Node{
		"type": "object", "required": []any{"long", "short"}, "additionalProperties": false,
		"properties": map[string]any{
			"long":  map[string]any{"type": []any{"string", "null"}, "minLength": bound},
			"short": map[string]any{"type": "string", "maxLength": bound},
		},
	}
	validators, err := compileSchemaWithLimit(Schema{Args: args, Result: Node{"type": "null"}}, math.MaxInt32)
	if err != nil {
		t.Fatal(err)
	}
	if err := validators.args.Validate(map[string]any{"long": nil, "short": "a"}); err != nil {
		t.Fatalf("nullable value or legal maximum rejected: %v", err)
	}
	input, err := readValue([]byte(`{"long":"a","short":"a"}`))
	if err != nil {
		t.Fatal(err)
	}
	err = validators.args.Validate(schemaInstance(input, nil))
	reply := argumentError(err, args, input.(*orderedObject))
	const want = `{"ok":false,"error":{"kind":"invalid","fields":{"long":["must have 2147483648 characters or more"]}}}`
	if reply.status != http.StatusUnprocessableEntity || string(reply.body) != want {
		t.Fatalf("got %d %s; want 422 %s", reply.status, reply.body, want)
	}
}

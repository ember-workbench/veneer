package veneer

import (
	"encoding/json"
	"testing"
)

func TestReplyContainsToken(testingContext *testing.T) {
	const escapedToken = "<test-only>"
	tests := []struct {
		name  string
		token string
		value any
		want  bool
	}{
		{"plain text", "test-only", "test-only", true},
		{
			"nested text after a large number",
			escapedToken,
			[]any{json.Number("1e400"), []string{"prefix <test-only> suffix"}},
			true,
		},
		{"field name", escapedToken, map[string]string{escapedToken: "message"}, true},
		{"unrelated escape", escapedToken, "<public>", false},
		{"no escape", escapedToken, "public", false},
		{
			"success envelope field is public",
			"ok",
			map[string]any{"ok": true, "value": "public", "refresh": false},
			false,
		},
		{
			"error envelope field is public",
			"kind",
			map[string]any{"ok": false, "error": map[string]string{"kind": "not_found"}},
			false,
		},
		{
			"payload field is not part of the envelope",
			"ok",
			map[string]any{"ok": true, "value": map[string]string{"ok": "public"}},
			true,
		},
	}
	for _, test := range tests {
		testingContext.Run(test.name, func(subtest *testing.T) {
			body, err := json.Marshal(test.value)
			if err != nil {
				subtest.Fatal(err)
			}
			if got := replyContainsToken(body, test.token); got != test.want {
				subtest.Fatalf("replyContainsToken() = %v, want %v", got, test.want)
			}
		})
	}
}

package veneer

import (
	"net/http"
	"testing"
)

func TestForwardedValidationMessages(t *testing.T) {
	for _, sample := range []struct {
		name, messages string
		status         int
	}{
		{"text", `["must not be blank"]`, http.StatusUnprocessableEntity},
		{"empty", `[]`, http.StatusInternalServerError},
		{"null item", `["must not be blank",null]`, http.StatusInternalServerError},
	} {
		t.Run(sample.name, func(t *testing.T) {
			body := `{"ok":false,"error":{"kind":"invalid","fields":{"text":` + sample.messages + `}}}`
			wantBody := body
			if sample.status == http.StatusInternalServerError {
				wantBody = `{"ok":false,"error":{"kind":"failed"}}`
			}
			reply := forwardedReply(http.StatusUnprocessableEntity, []byte(body), nil)
			if reply.status != sample.status || string(reply.body) != wantBody {
				t.Errorf("got %d %s, want %d %s", reply.status, reply.body, sample.status, wantBody)
			}
		})
	}
}

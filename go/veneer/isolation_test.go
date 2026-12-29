package veneer_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ember-workbench/veneer/go/veneer"
)

func TestConcurrentRequestsStaySeparate(t *testing.T) {
	arrived := make(chan struct{}, 8)
	release := make(chan struct{})
	var arrivals sync.Once
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		var state json.RawMessage
		if err := json.NewDecoder(request.Body).Decode(&state); err != nil {
			t.Error(err)
		}
		arrived <- struct{}{}
		if len(arrived) == cap(arrived) {
			arrivals.Do(func() { close(release) })
		}
		select {
		case <-release:
		case <-request.Context().Done():
			return
		}
		_ = json.NewEncoder(writer).Encode(map[string]any{
			"status":  http.StatusOK,
			"head":    "",
			"body":    "",
			"headers": map[string]string{},
			"state":   state,
		})
	}))
	defer server.Close()
	client := clientFor(t, veneer.Config{SidecarURL: server.URL, Timeout: 5 * time.Second})
	var requests sync.WaitGroup
	for index := range 8 {
		requests.Add(1)
		go func() {
			defer requests.Done()
			user := fmt.Sprintf("user-%d!", index)
			result, err := client.Page(httptest.NewRequest(http.MethodGet, "/", nil), veneer.Props{"user": user})
			if err != nil || strings.Count(string(result.Body), "user-") != 1 || !strings.Contains(string(result.Body), user) {
				t.Errorf("wrong user response: %v", err)
			}
		}()
	}
	requests.Wait()
}

func TestIndependentRegistries(t *testing.T) {
	client := clientFor(t, veneer.Config{})
	schema := veneer.Schema{Args: veneer.Node{"type": "object", "additionalProperties": false, "properties": veneer.Node{}, "required": []string{}}, Result: veneer.Node{"type": "string"}}
	for _, value := range []string{"first", "second"} {
		t.Run(value, func(t *testing.T) {
			t.Parallel()
			reg, err := veneer.NewRegistry(nil)
			if err != nil {
				t.Fatal(err)
			}
			err = reg.Register("echo", schema, func(context.Context, veneer.Props) (veneer.FunctionResult, error) {
				return veneer.FunctionResult{Value: value}, nil
			})
			if err != nil {
				t.Fatal(err)
			}
			for range 32 {
				writer := httptest.NewRecorder()
				request := fixtureHTTP(fixtureRequest{
					Method: http.MethodPost,
					Path:   "/_veneer/fn/echo",
					Body:   `{"args":{}}`,
					Headers: map[string]string{
						"Origin":          "http://app.test",
						"Content-Type":    "application/json",
						"Veneer-Function": "1",
					},
				})
				client.FunctionHandler(reg).ServeHTTP(writer, request)
				if writer.Code != http.StatusOK || writer.Body.String() != fmt.Sprintf(`{"ok":true,"value":%q,"refresh":false}`, value) {
					t.Fatalf("unexpected reply %s", writer.Body.String())
				}
			}
		})
	}
}

func TestPageCancellationDoesNotFallBack(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	client := clientFor(t, veneer.Config{HTTPClient: &http.Client{Transport: transportFunc(func(request *http.Request) (*http.Response, error) {
		remaining := time.Until(deadline(t, request.Context()))
		if remaining < time.Second || remaining > 2*time.Second {
			t.Errorf("wrong render deadline: %s", remaining)
		}
		cancel()
		<-request.Context().Done()
		return nil, request.Context().Err()
	})}})
	request := httptest.NewRequest(http.MethodGet, "/", nil).WithContext(ctx)
	if _, err := client.Page(request, nil); !errors.Is(err, context.Canceled) {
		t.Fatalf("lost caller cancellation: %v", err)
	}
}

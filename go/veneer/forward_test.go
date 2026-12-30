package veneer_test

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/ember-workbench/veneer/go/veneer"
)

func TestForwardFixtures(t *testing.T) {
	data := fixture[struct {
		Manifest json.RawMessage
		Host     struct {
			Token string
			Cases []struct {
				Name           string
				Request        fixtureRequest
				Response       fixtureResponse
				Context        veneer.Props
				SidecarRequest map[string]any
				SidecarAnswer  json.RawMessage
			}
		}
	}](t, "function-forward")
	reg, err := veneer.NewRegistry(data.Manifest)
	if err != nil {
		t.Fatal(err)
	}
	registerFixtures(t, reg)
	for _, sample := range data.Host.Cases {
		t.Run(sample.Name, func(t *testing.T) {
			sent := false
			transport := transportFunc(func(request *http.Request) (*http.Response, error) {
				sent = true
				if request.URL.Path != "/function" || request.Method != http.MethodPost || request.Header.Get("Authorization") != "Bearer "+data.Host.Token {
					t.Error("unexpected forward request")
				}
				var payload map[string]any
				if err := json.NewDecoder(request.Body).Decode(&payload); err != nil || !reflect.DeepEqual(payload, sample.SidecarRequest) {
					t.Errorf("wrong payload: %v", payload)
				}
				switch string(sample.SidecarAnswer) {
				case `"timeout"`:
					<-request.Context().Done()
					return nil, request.Context().Err()
				case `"refused"`:
					return nil, errors.New(data.Host.Token)
				}
				var reply fixtureResponse
				if err := json.Unmarshal(sample.SidecarAnswer, &reply); err != nil {
					t.Error(err)
				}
				return &http.Response{StatusCode: reply.Status, Body: io.NopCloser(strings.NewReader(reply.Body))}, nil
			})
			client := clientFor(t, veneer.Config{Token: data.Host.Token, FunctionTimeout: time.Second, HTTPClient: &http.Client{Transport: transport}, FunctionContext: func(request *http.Request) (veneer.Props, error) {
				if request.Context().Value(requestKey{}) != true {
					t.Error("missing host context")
				}
				return sample.Context, nil
			}})
			writer := httptest.NewRecorder()
			client.FunctionHandler(reg).ServeHTTP(writer, fixtureHTTP(sample.Request))
			if writer.Code != sample.Response.Status || writer.Body.String() != sample.Response.Body || sent != (sample.SidecarRequest != nil) {
				t.Fatalf("got %d %s; want %d %s; sent %v", writer.Code, writer.Body.String(), sample.Response.Status, sample.Response.Body, sent)
			}
		})
	}
	entry := fixture[fixtureManifest](t, "function-manifest").Functions[0]
	if err := reg.Register("echo-js", entry.Schema, fixtureHandler(t, "echo")); err == nil {
		t.Error("accepted duplicate across runtimes")
	}
}

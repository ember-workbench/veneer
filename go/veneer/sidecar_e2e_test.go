//go:build e2e

package veneer_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/ember-workbench/veneer/go/veneer"
)

const sidecarTestToken = "go-e2e-sidecar-token-0123456789abcdef"

func startSidecar(t *testing.T) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	t.Cleanup(cancel)
	process := exec.CommandContext(ctx, "node",
		"packages/ssr/dist/cli.js",
		"packages/ssr/tests/fixtures/blog-app.mjs",
		"--port", "0",
		"--functions", "packages/ssr/tests/functions/js-functions.ts",
	)
	process.Dir = "../.."
	process.Env = append(os.Environ(), "VENEER_SIDECAR_TOKEN="+sidecarTestToken)
	output, err := process.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := process.Start(); err != nil {
		t.Fatal(err)
	}
	ready := make(chan string, 1)
	done := make(chan error, 1)
	go func() {
		scanner := bufio.NewScanner(output)
		for scanner.Scan() {
			if address, ok := strings.CutPrefix(scanner.Text(), "veneer-sidecar: listening on "); ok {
				ready <- address
			}
		}
		done <- process.Wait()
	}()
	select {
	case address := <-ready:
		t.Cleanup(func() { cancel(); <-done })
		return address
	case err := <-done:
		t.Fatalf("sidecar stopped before it listened: %v", err)
	case <-ctx.Done():
		<-done
		t.Fatal("sidecar did not start; run pnpm build first")
	}
	return ""
}

func TestRealSidecar(t *testing.T) {
	address := startSidecar(t)
	client := clientFor(t, veneer.Config{SidecarURL: address, Token: sidecarTestToken, Timeout: 10 * time.Second})
	if !client.Healthy(context.Background()) {
		t.Fatal("sidecar not healthy")
	}
	request := httptest.NewRequest(http.MethodGet, "/posts/3", nil)
	props := veneer.Props{"post": veneer.Props{"title": "From Go", "tags": []string{"a", "b"}}}
	page, err := client.Page(request, props)
	if err != nil || page.StatusCode != http.StatusOK || !strings.Contains(string(page.Body), "<h1>From Go</h1>") {
		t.Fatalf("post render failed: %v", err)
	}
	t.Run("failed form state in SSR", func(t *testing.T) {
		assertRenderedForm(t, client, props)
	})
	markup, err := client.Island(request, "PostCard", props)
	if err != nil || !strings.Contains(markup, `data-veneer-root><article class="post-card"><h2>From Go</h2>`) {
		t.Fatalf("island render failed: %v", err)
	}
	refused := clientFor(t, veneer.Config{SidecarURL: address, Token: "wrong-token"})
	var refusal *veneer.RenderError
	if _, err := refused.Page(request, props); !errors.As(err, &refusal) || refusal.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wanted 401, got %v", err)
	}
	if _, err := refused.Island(request, "PostCard", props); !errors.As(err, &refusal) || refusal.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wanted 401, got %v", err)
	}
	fallback, err := client.Page(httptest.NewRequest(http.MethodGet, "/broken", nil), props)
	if err != nil || !strings.Contains(string(fallback.Body), `<body><script type="application/json" id="veneer-state">`) || !strings.Contains(string(fallback.Body), "From Go") {
		t.Fatalf("wrong browser fallback: %v", err)
	}
	manifest := fixture[struct{ Manifest json.RawMessage }](t, "function-forward")
	reg, err := veneer.NewRegistry(manifest.Manifest)
	if err != nil {
		t.Fatal(err)
	}
	writer := httptest.NewRecorder()
	call := fixtureHTTP(fixtureRequest{
		Method: http.MethodPost,
		Path:   "/_veneer/fn/refresh-js",
		Body:   `{"args":{}}`,
		Headers: map[string]string{
			"Origin":          "http://app.test",
			"Content-Type":    "application/json",
			"Veneer-Function": "1",
		},
	})
	client.FunctionHandler(reg).ServeHTTP(writer, call)
	if writer.Code != http.StatusOK || writer.Body.String() != `{"ok":true,"value":null,"refresh":true}` {
		t.Fatalf("wrong JS reply: %d %s", writer.Code, writer.Body.String())
	}
}

func assertRenderedForm(t *testing.T, client *veneer.Client, props veneer.Props) {
	t.Helper()
	data := fixture[struct {
		DeleteCookie string
		PageCookie   []struct {
			Name, Cookie string
			Form         json.RawMessage
		}
	}](t, "form-calls")
	for _, sample := range data.PageCookie {
		if sample.Name != "the cookie of a form post that failed" {
			continue
		}
		request := httptest.NewRequest(http.MethodGet, "/posts/3", nil)
		request.Header.Set("Cookie", sample.Cookie)
		page, err := client.Page(request, props)
		if err != nil {
			t.Fatal(err)
		}
		writer := httptest.NewRecorder()
		if err := page.WriteResponse(writer); err != nil {
			t.Fatal(err)
		}
		body := writer.Body.String()
		if writer.Code != http.StatusOK || !strings.Contains(body, "<h1>From Go</h1>") {
			t.Fatalf("expected a server-rendered page, got %d %s", writer.Code, body)
		}
		_, script, _ := strings.Cut(body, `<script type="application/json" id="veneer-state">`)
		state, _, _ := strings.Cut(script, "</script>")
		var got struct{ Form json.RawMessage }
		wantForm, err := json.Marshal(sample.Form)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(state), &got); err != nil || string(got.Form) != string(wantForm) {
			t.Fatalf("form state = %s (%v), want %s", got.Form, err, wantForm)
		}
		assertFormCookie(t, writer.Header().Values("Set-Cookie"), data.DeleteCookie)
		if got := writer.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("Cache-Control = %q, want no-store", got)
		}
		return
	}
	t.Fatal("missing failed form cookie fixture")
}

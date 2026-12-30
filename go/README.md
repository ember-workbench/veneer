# Veneer for Go

Your Go app supplies the data and controls the HTTP response. The Node sidecar renders Ember.

## Install

Use Go 1.23 or later. Replace `vX.Y.Z` with a Go module version from the repository tags.

```sh
go get github.com/ember-workbench/veneer/go@vX.Y.Z
```

Build the Ember app and start the Veneer sidecar with its render module.

## Pages and islands

Pass the request and the props the user can see to `Page`. Edit the result before you write it.
A local route redirect or 404 is a valid result.

```go
package example

import (
	"log"
	"net/http"

	"github.com/ember-workbench/veneer/go/veneer"
)

func routes() (http.Handler, error) {
	client, err := veneer.NewClient(veneer.Config{
		Assets: veneer.Assets{Scripts: []string{"/assets/app.js"}},
		RootID: "veneer-root",
	})
	if err != nil {
		return nil, err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/posts/1", func(w http.ResponseWriter, r *http.Request) {
		result, err := client.Page(r, veneer.Props{
			"post": veneer.Props{"title": "Hello", "tags": []string{"ember"}},
		})
		if err != nil {
			http.Error(w, "Render failed", http.StatusBadGateway)
			return
		}
		result.Header.Set("Cache-Control", "private, no-store")
		if err := result.WriteResponse(w); err != nil {
			log.Print("Page response failed")
		}
	})
	return mux, nil
}
```

To embed a component, call `client.Island(request, "PostCard", props)`. Insert the returned markup
into a trusted HTML slot and load the island boot script.

Go's JSON encoder sorts map keys. For a nested prop whose JSON key order matters, use a
struct with fields in the desired order or pass existing JSON as `json.RawMessage`. This applies to
both `Page` and `Island`.

The [SSR and islands demo](https://ember-workbench.dev/veneer/demos/ssr-islands/) uses Hono as
its live host. The equivalent Go calls are `Page` and `Island`.

## Server functions

See [Go with net/http](https://ember-workbench.dev/veneer/guide/server-functions/#host-go) in the
shared Server Functions guide for a registry and router example.

## Configuration and errors

- `SidecarURL` defaults to `VENEER_URL` or `http://127.0.0.1:4300`. `Token` defaults to
  `VENEER_TOKEN`. Use a token for a remote sidecar and for every JavaScript function. Set the
  matching `VENEER_SIDECAR_TOKEN` on the sidecar or pass its `--token-file` option.
- Share one client. `Timeout` changes the 2-second page, island, and health limit.
  `FunctionTimeout` changes the 12-second JavaScript limit. `HTTPClient` supplies a transport.
  The client does not follow sidecar redirects. `Healthy(ctx)` checks `GET /health` without a render.
- `ForwardHeaders` defaults to `accept-language`. Set an empty list to send none.
  `AllowedOrigins` adds exact origins to the site origin. Use `Assets`, `Lang`, and `RootID` to
  configure the document. Supply only trusted markup in `Assets.Head` and `Assets.Body`.
- The Go server must receive TLS requests to use secure form cookies on HTTPS. If a reverse proxy
  terminates TLS, use TLS from the proxy to the Go server too. The adapter does not read forwarded
  scheme headers.
- A render outage returns a browser-only result by default. Set `DisableFallback` to return the
  error instead. Use `errors.Is(err, veneer.ErrUnavailable)` for an outage and `errors.As` with
  `*veneer.RenderError` for a sidecar refusal. A refusal, including 401, never falls back. A canceled
  request does not retry or fall back.

To adopt the adapter, start with one page. Check the sidecar, then enable islands and function
routes. To roll back, restore the previous app and browser assets together and remove unused routes.

## Checks

From the repository root, run `pnpm test:go`. Build the Node packages with `pnpm build`, then run `pnpm test:go:e2e` to test the adapter against the real render sidecar.

## Cross-host compatibility

- `html/template` renders pages and island fallbacks. The page template keeps the shared attribute spellings (`&quot;` and literal apostrophes) and the original asset URL bytes. It inserts trusted app and sidecar markup, and only inserts state into a script after `encoding/json` has escaped it.
- The adapter uses Go HTTP types and `httpguts` for headers. Veneer decides which headers belong to the host response, accepts only local redirect paths, and recognizes an explicit props media type without weighting it against HTML.
- Go decodes the individual form fields and cookies. Veneer keeps form field order because it affects dotted field conflicts and validation errors. The adapter also consumes the first matching form cookie even if it is invalid, and writes the cookie attributes in the order used by the other hosts.
- Function registration and JavaScript manifest loading check Veneer's schema subset and compile it with `jsonschema/v6` (Draft 2020-12). Veneer converts form values, drops undeclared result fields before validation, and maps structured errors to the existing field messages and order. The compiled schema enforces the JavaScript safe-integer range without changing the exported manifest.

## Release the Go module

The Go module has its own version. An npm release does not need a Go tag. A Go tag does not match the `v*` tag filter of the npm release workflow. A push to `main` can still start that workflow.

1. Select the tested commit and a Go module version. Run the shared tests and the sidecar test before you release.
2. Check whether `go/vX.Y.Z` exists on the remote. If it does, verify that it points to the selected commit. Stop if it points to a different commit. Do not move it.
3. If the tag does not exist, create `go/vX.Y.Z` at the selected commit and push only that tag. The `go/` prefix is required because `go.mod` is in the `go/` directory. Do not create an npm tag for this release.
4. In a clean Go project, run `go get github.com/ember-workbench/veneer/go@vX.Y.Z`. Import `github.com/ember-workbench/veneer/go/veneer` without an alias, run `go mod tidy`, and build a call to `veneer.NewClient`.

From `go/`, run `go mod download` and `go mod download github.com/dlclark/regexp2` to prepare the module cache. The second command fetches a test dependency of `jsonschema/v6` that the clean consumer's `go mod tidy` needs. Then run `GOPROXY=off GOSUMDB=off go test ./... -run '^TestIndependentGoRelease$'`. The test uses a local Git fixture and makes no network requests.

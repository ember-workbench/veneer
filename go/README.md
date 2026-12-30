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

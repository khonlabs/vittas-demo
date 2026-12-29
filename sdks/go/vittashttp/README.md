# Vittas for net/http

Sends every step of an app that uses only Go's own [`net/http`](https://pkg.go.dev/net/http) to Vittas: middleware, guards, handlers, services, database queries and outgoing requests. Also sends its logs and metrics.

```go
import (
	"net/http"

	"github.com/khonlabs/vittas-poc/sdks/go/vittashttp"
)

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /orders/{id}", getOrder)

	http.ListenAndServe(":3000", vittashttp.Handler(mux))
}
```

`vittashttp.Handler` goes around what you give to the server, and your mux stays as it is. It finds the handler and the route of each request, such as `/orders/{id}`, by asking the mux. When your app uses `http.HandleFunc` without a mux of its own, write `vittashttp.Handler(nil)`.

Names of functions, services, background work, logs, metrics and everything else that is the same for all frameworks are in [the main README](../README.md).

## Middleware

Nobody can look into `Logging(RequireUser(mux))`, because Go has already joined the functions. Let `vittashttp.Chain` join them, and each one is a step. The first one runs first:

```go
app := vittashttp.Chain(mux, Logging, RequireUser)
http.ListenAndServe(":3000", vittashttp.Handler(app))
```

It does the same for a single route:

```go
mux.Handle("POST /orders", vittashttp.Chain(http.HandlerFunc(createOrder), RequireAdmin))
```

Middleware is a `func(http.Handler) http.Handler`. Without `Chain`, middleware and handler of a route are one step, and middleware around the mux can hide the routes of the whole app. The SDK says so once in your terminal when that happens.

## A mux inside another one

A mux that you give to `mux.Handle` is found by itself. Behind `http.StripPrefix` it needs a `Handler` of its own, and then its routes have the prefix in front:

```go
mux.Handle("/admin/", http.StripPrefix("/admin", vittashttp.Handler(admin)))
```

## Errors

A handler returns no error, so say why it failed:

```go
vittas.RecordError(r.Context(), err)
http.Error(w, "Could not load the order", http.StatusInternalServerError)
```

## Limits

- `net/http` has no part that reads a body or writes JSON, so this is a part of the handler. Give an error of `json.Decoder` to `vittas.RecordError`, and a rejected request shows which field was wrong
- When you set the API key or `Layers` in code, give them to the `Handler` that you call first
- Only `http.ServeMux` and types that embed it can say their route. [chi](../vittaschi/README.md) has an SDK of its own
- `h2c.NewHandler` of `golang.org/x/net` takes over the connection, so it goes around the SDK: `h2c.NewHandler(vittashttp.Handler(mux), server)`. The `Protocols` of `http.Server` need nothing
- When a handler calls `WriteHeader` twice, the line that `net/http` logs about it names a file of the SDK, which is where the call came through
- After `http.MaxBytesReader` refused a body, the connection is not closed right away. `net/http` only does that for its own writer, so other middleware that replaces the writer has the same effect

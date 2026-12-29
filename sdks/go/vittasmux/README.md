# Vittas for Gorilla Mux

Sends every step of a [Gorilla Mux](https://github.com/gorilla/mux) 1.8 app to Vittas: middleware, guards, handlers, services, database queries and outgoing requests. Also sends its logs and metrics.

```go
import (
	"net/http"

	"github.com/gorilla/mux"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasmux"
)

func main() {
	r := mux.NewRouter()

	r.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("Hello")) })
	http.ListenAndServe(":3000", vittasmux.Handler(r))
}
```

Put `vittasmux.Handler` around the router where you give it to the server. Your router stays a `*mux.Router`, and the routers that `Subrouter()` makes are measured with it. What you add until the first request is measured too.

Names of functions, services, background work, logs, metrics and everything else that is the same for all frameworks are in [the main README](../README.md).

## Middleware around the router

Middleware from `gorilla/handlers` often goes around the whole router. Leave it outside:

```go
http.ListenAndServe(":3000", handlers.CORS()(vittasmux.Handler(r)))
```

## A router behind `http.StripPrefix`

The SDK can't look into the function that `http.StripPrefix` returns, so the router in it needs its own `Handler`. The request is still counted once, and has its whole route, such as `/api/orders/{id}`:

```go
r.PathPrefix("/api").Handler(http.StripPrefix("/api", vittasmux.Handler(api)))
```

## Errors

A handler of `net/http` returns no error, so say why it failed:

```go
vittas.RecordError(r.Context(), err)
http.Error(w, "Could not load the order", http.StatusInternalServerError)
```

## Limits

- `NotFoundHandler` and `MethodNotAllowedHandler` have no step of their own. What they do shows up in the request itself
- A middleware gets a function of the SDK as `next`. One that asks for the type of the handler finds it with `mux.CurrentRoute(r).GetHandler()`, which gives yours
- Reading a body with `encoding/json` is a part of the handler, because mux has no function for it
- After `http.MaxBytesReader` refused a body, the connection is not closed right away. `net/http` only does that for its own writer

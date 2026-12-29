# Vittas for chi

Sends every step of a [chi](https://go-chi.io) 5.2 or later app to Vittas: middleware, guards, binding, handlers, services, database queries and outgoing requests. Also sends its logs and metrics.

```go
import (
	"net/http"

	"github.com/khonlabs/vittas-poc/sdks/go/vittaschi"
)

func main() {
	r := vittaschi.NewRouter()

	r.Get("/", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("Hello")) })
	http.ListenAndServe(":3000", r)
}
```

`vittaschi.NewRouter()` takes the place of `chi.NewRouter()`. Use it for routers that you mount too, because chi joins the functions of a router as soon as it gets them. A router that `chi.NewRouter()` made is one step, such as `router on /old`, with its route.

It is a `chi.Router`. Where your code says `*chi.Mux`, change that to `chi.Router`.

Names of functions, services, background work, logs, metrics and everything else that is the same for all frameworks are in [the main README](../README.md).

## Errors

A handler of `net/http` returns no error, so say why it failed:

```go
vittas.RecordError(r.Context(), err)
http.Error(w, "Could not load the order", http.StatusInternalServerError)
```

## Limits

- When you set the API key in code, give it to the router that you make first. Functions that a router gets before the SDK has started are not measured
- After `http.MaxBytesReader` refused a body, the connection is not closed right away. `net/http` only does that for its own writer, so middleware such as `middleware.Logger` has the same effect
- What `chi.Walk` and `docgen` show are the functions of the SDK around yours
- A router of `chi.NewRouter()` gives its pages for unknown routes and methods only to routers of its own type. When you mount a `vittaschi` router on one, mount its `Mux`, as in `r.Mount("/api", api.Mux)`. A function that takes a `*chi.Mux`, such as `middleware.SupressNotFound`, gets `r.Mux` too
- Middleware that looks at the type of `next` finds a function of the SDK
- After `next`, `r.PathValue` can be empty in middleware when one behind it gave the request a new context, as one with a span of its own does. `chi.URLParam` always works

# Vitthas for chi

Sends every step of a [chi](https://go-chi.io) 5.2 or later app to Vitthas: middleware, guards, binding, handlers, services, database queries and outgoing requests. Also sends its logs and metrics.

```go
import (
	"net/http"

	"github.com/khonlabs/vitthas-demo/sdks/go/vitthaschi"
)

func main() {
	r := vitthaschi.NewRouter()

	r.Get("/", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("Hello")) })
	http.ListenAndServe(":3000", r)
}
```

`vitthaschi.NewRouter()` takes the place of `chi.NewRouter()`. Use it for routers that you mount too, because chi joins the functions of a router as soon as it gets them. Of a router that `chi.NewRouter()` made, only the route is known.

It is a `chi.Router`. Where your code says `*chi.Mux`, change that to `chi.Router`.

Names of functions, services, background work, logs, metrics and everything else that is the same for all frameworks are in [the main README](../README.md).

## Errors

A handler of `net/http` returns no error, so say why it failed:

```go
vitthas.RecordError(r.Context(), err)
http.Error(w, "Could not load the order", http.StatusInternalServerError)
```

## Limits

- What `chi.Walk` and `docgen` show are the functions of the SDK around yours

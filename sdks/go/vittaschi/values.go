package vittaschi

import (
	"net/http"
	"sync"

	"github.com/go-chi/render"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// The package `render` keeps what reads a request and writes an answer in variables that an app may replace
var traceValues = sync.OnceFunc(func() {
	decode, respond := render.Decode, render.Respond
	render.Decode = func(r *http.Request, target any) error {
		return core.Measure(r.Context(), core.Binding(target, "body", "render.Decode"), func() error { return decode(r, target) })
	}
	render.Respond = func(w http.ResponseWriter, r *http.Request, value any) {
		_ = core.Measure(r.Context(), core.Writing("write response", "render.Respond"), func() error {
			respond(w, r, value)
			return nil
		})
	}
})

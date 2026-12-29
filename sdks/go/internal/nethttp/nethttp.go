// Package nethttp has what the adapters for frameworks on top of `net/http` share.
package nethttp

import (
	"context"
	"net/http"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// Serve lets the app answer a request, and ends it. `ctx` is what `core.StartRequest` gave, or a context around it.
// `findRoute` is asked at the end. It gives the status, unless the app panics.
func Serve(ctx context.Context, request *core.HTTPRequest, app http.Handler, w http.ResponseWriter, r *http.Request, findRoute func() string) (status int) {
	answer := &writer{ResponseWriter: w}
	if core.Upgrades(r) {
		answer.upgraded = func() { request.Upgraded(findRoute()) }
	}
	inside := r.WithContext(ctx)
	returned := false
	defer func() {
		giveBack(r, inside)
		if !returned {
			request.Crash(findRoute())
		}
	}()
	app.ServeHTTP(answer.likeTheOneBelow(), inside)
	returned = true
	// `net/http` answers with this status when the app says nothing
	answer.answered(http.StatusOK)
	request.End(core.Answer{Route: findRoute(), Status: answer.status, Size: answer.size, Writer: answer})
	return answer.status
}

// Run lets one function of the app work on the request, as a step. `after` may be nil. It hears whether the function
// has answered by itself, instead of calling a measured one behind it. That is also the case when it panics.
func Run(request *core.HTTPRequest, options core.StepOptions, function http.Handler, w http.ResponseWriter, r *http.Request, after func(answered bool)) {
	ctx, replaced, passage := request.Enter(r.Context(), options)
	inside := r
	if replaced {
		inside = r.WithContext(ctx)
	}
	returned := false
	defer func() {
		if replaced {
			giveBack(r, inside)
		}
		if after != nil {
			after(passage.Answered())
		}
	}()
	defer passage.Catch(&returned)
	function.ServeHTTP(w, inside)
	returned = true
	// A middleware that does not call the next one has answered by itself
	passage.Leave(nil, true)
}

// Without the SDK, all functions of an app share one request. A request with another context is a copy, so whoever has
// the first one gets what the app changed in the copy, such as the pattern, the form and the values of the path.
// The server needs this as well. It deletes the uploaded files of the request that it knows, and leaves others on the disk for ever.
func giveBack(given, used *http.Request) {
	*given = *used.WithContext(given.Context())
}

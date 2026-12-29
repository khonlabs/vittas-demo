// Package nethttp has what the adapters for frameworks on top of `net/http` share.
package nethttp

import (
	"cmp"
	"context"
	"io"
	"net/http"
	"reflect"
	"regexp"
	"strings"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// Serve lets the app answer a request, and ends it. `ctx` is what `core.StartRequest` gave, or a context around it.
// `findRoute` is asked at the end. It gives the status, unless the app panics.
func Serve(ctx context.Context, request *core.HTTPRequest, app http.Handler, w http.ResponseWriter, r *http.Request, findRoute func() string) (status int) {
	answer := &writer{ResponseWriter: w}
	if core.Upgrades(r) {
		answer.upgraded = func() { request.Upgraded(findRoute()) }
	}
	if len(r.TransferEncoding) > 0 && r.Trailer == nil {
		// The server puts trailers that nobody announced into the request that it knows, so the copy has to share them
		r.Trailer = http.Header{}
	}
	inside := r.WithContext(ctx)
	given := answer.likeTheOneBelow()
	if request != nil {
		request.Writer = given
	}
	returned := false
	defer func() {
		// After a timeout, a function that still runs may write to its request
		if !request.IsRunning() {
			giveBack(r, inside)
		}
		if returned {
			return
		}
		if answer.status == 0 {
			request.Crash(findRoute())
			return
		}
		request.End(core.Answer{Route: findRoute(), Status: answer.status, Size: answer.size, IsBroken: true, Writer: answer})
	}()
	app.ServeHTTP(given, inside)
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
		if returned {
			// A middleware that does not call the next one has answered by itself
			passage.Leave(nil, true)
		}
		if after != nil {
			after(passage.Answered())
		}
	}()
	defer passage.Catch(&returned)
	defer func() {
		// While this function has not left, the one around it knows that it must not read the request.
		// After a timeout, the same goes for this one and the function behind it.
		if replaced && passage.IsLast() {
			giveBack(r, inside)
		}
	}()
	function.ServeHTTP(w, inside)
	returned = true
}

// Without the SDK, all functions of an app share one request. A request with another context is a copy, so whoever has
// the first one gets what the app and its mux changed in the copy. The server needs this as well. It deletes the
// uploaded files of the request that it knows, and leaves others on the disk for ever.
//
// Only what is new is written, because a goroutine that the app left behind may still read the first one.
func giveBack(given, used *http.Request) {
	give(&given.Method, used.Method)
	give(&given.URL, used.URL)
	give(&given.Host, used.Host)
	give(&given.RemoteAddr, used.RemoteAddr)
	give(&given.RequestURI, used.RequestURI)
	give(&given.ContentLength, used.ContentLength)
	give(&given.TLS, used.TLS)
	give(&given.Close, used.Close)
	give(&given.MultipartForm, used.MultipartForm)
	giveMap(&given.Header, used.Header)
	giveMap(&given.Trailer, used.Trailer)
	giveMap(&given.Form, used.Form)
	giveMap(&given.PostForm, used.PostForm)
	if !isSame(given.Body, used.Body) {
		given.Body = used.Body
	}
	if given.Pattern != used.Pattern {
		given.Pattern = used.Pattern
		for _, wildcard := range wildcards.FindAllStringSubmatch(used.Pattern, -1) {
			name := cmp.Or(strings.TrimSuffix(wildcard[1], "..."), "*")
			if value := used.PathValue(name); value != "" {
				given.SetPathValue(name, value)
			}
		}
	}
}

func give[T comparable](to *T, value T) {
	if *to != value {
		*to = value
	}
}

func giveMap[M ~map[string][]string](to *M, value M) {
	if reflect.ValueOf(*to).UnsafePointer() != reflect.ValueOf(value).UnsafePointer() {
		*to = value
	}
}

// Go panics when it compares two bodies of a type that it can't compare
func isSame(one, other io.ReadCloser) bool {
	if one == nil || other == nil {
		return one == nil && other == nil
	}
	return reflect.ValueOf(one).Comparable() && reflect.ValueOf(other).Comparable() && one == other
}

// The names in a pattern, such as `id` in `/orders/{id}` and `path...` in `/files/{path...}`. Chi also has `{id:[0-9]+}` and `*`,
// which has no name here.
var wildcards = regexp.MustCompile(`\{([^:{}]+)[:}]|\*`)

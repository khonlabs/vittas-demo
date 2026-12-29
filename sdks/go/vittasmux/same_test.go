package vittasmux_test

import (
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/gorilla/mux"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasmux"
)

func TestTheAppAnswersTheSameWithoutTheSDK(t *testing.T) {
	plain := httptest.NewServer(newApp())
	defer plain.Close()
	for _, each := range []string{
		"GET /", "HEAD /", "DELETE /", "GET /nowhere", "GET /orders/7", "GET /orders/abc", "GET /orders/404", "POST /orders", "PUT /orders",
		"POST /orders/7", "GET /report", "GET /own", "GET /panic", "GET /abort", "GET /files/go.mod", "GET /files/nowhere", "GET //report", "GET /a/../report",
	} {
		t.Run(each, func(t *testing.T) {
			method, path, _ := strings.Cut(each, " ")
			testkit.Equal(t, testkit.AnswerOf(app.URL, method, path, ""), testkit.AnswerOf(plain.URL, method, path, ""))
		})
	}
}

// Says which route mux found, and what the request holds after the answer
func afterwards(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
		route := mux.CurrentRoute(r)
		template, _ := route.GetPathTemplate()
		fmt.Fprint(w, " ", template, route.GetName(), mux.Vars(r), r.Form, fmt.Sprintf("%T", route.GetHandler()))
	})
}

func TestEveryKindOfRouterAnswersTheSame(t *testing.T) {
	for name, each := range map[string]struct {
		build        func(r *mux.Router)
		method, path string
	}{
		"nothing at all": {func(*mux.Router) {}, "GET", "/"},
		"what mux tells": {func(r *mux.Router) { r.Use(afterwards); r.Handle("/{id}", Report{}).Name("one") }, "GET", "/7?a=b"},
		"a form that a handler reads": {func(r *mux.Router) {
			r.Use(afterwards)
			r.HandleFunc("/", func(_ http.ResponseWriter, r *http.Request) { _ = r.ParseForm() })
		}, "GET", "/?a=b"},
		"a route without a handler":          {func(r *mux.Router) { r.Path("/a") }, "GET", "/a"},
		"the same with middleware":           {func(r *mux.Router) { r.Use(Recover); r.Path("/a") }, "GET", "/a"},
		"a handler that is a nil function":   {func(r *mux.Router) { r.Use(Recover); r.HandleFunc("/a", nil) }, "GET", "/a"},
		"middleware that gives back nothing": {func(r *mux.Router) { r.Use(func(http.Handler) http.Handler { return nil }); r.Handle("/a", Report{}) }, "GET", "/a"},
		"middleware that never calls the next": {func(r *mux.Router) {
			r.Use(func(http.Handler) http.Handler { return text("closed") })
			r.Handle("/a", Report{})
		}, "GET", "/a"},
		"pages of the app": {func(r *mux.Router) {
			r.Use(Tenant)
			r.NotFoundHandler, r.MethodNotAllowedHandler = text("no page"), text("no method")
			r.Handle("/a", Report{}).Methods("PUT")
		}, "GET", "/a"},
		"a page of a router inside": {func(r *mux.Router) {
			r.PathPrefix("/a").Subrouter().NotFoundHandler = text("nothing in here")
			r.NotFoundHandler = text("nothing out here")
		}, "GET", "/a/b"},
		"a matcher that chooses the handler": {func(r *mux.Router) {
			r.MatcherFunc(func(_ *http.Request, match *mux.RouteMatch) bool {
				match.Handler = text("chosen")
				return true
			}).Handler(Report{})
		}, "GET", "/a"},
		"methods for CORS": {func(r *mux.Router) {
			r.HandleFunc("/a", text("a")).Methods("GET", "OPTIONS")
			r.HandleFunc("/a", text("b")).Methods("PUT")
			r.Use(mux.CORSMethodMiddleware(r))
		}, "OPTIONS", "/a"},
		"an encoded path":            {func(r *mux.Router) { r.UseEncodedPath(); r.Use(afterwards); r.Handle("/a/{name}", Report{}) }, "GET", "/a/b%2Fc"},
		"a path that is not cleaned": {func(r *mux.Router) { r.SkipClean(true); r.Use(afterwards); r.Handle("/a/{name:.*}", Report{}) }, "GET", "/a//b"},
		"queries, headers and schemes": {func(r *mux.Router) {
			r.Use(afterwards)
			r.Handle("/a", Report{}).Queries("page", "{page}").Headers("Content-Type", "application/json").Schemes("http")
		}, "GET", "/a?page=2"},
	} {
		t.Run(name, func(t *testing.T) {
			answers := func(prepare func(*mux.Router) http.Handler) string {
				r := mux.NewRouter()
				each.build(r)
				server := httptest.NewServer(prepare(r))
				defer server.Close()
				return testkit.AnswerOf(server.URL, each.method, each.path, "")
			}
			testkit.Equal(t, answers(func(r *mux.Router) http.Handler { return vittasmux.Handler(r) }),
				answers(func(r *mux.Router) http.Handler { return r }))
		})
	}
}

func TestWalkingThroughARouterFindsTheSame(t *testing.T) {
	walk := func(r *mux.Router) string {
		var all strings.Builder
		_ = r.Walk(func(route *mux.Route, _ *mux.Router, ancestors []*mux.Route) error {
			template, err := route.GetPathTemplate()
			methods, _ := route.GetMethods()
			fmt.Fprintf(&all, "%s %v %v %T %d\n", template, err, methods, route.GetHandler(), len(ancestors))
			return nil
		})
		return all.String()
	}
	measured := newApp()
	vittasmux.Handler(measured)
	testkit.Equal(t, walk(measured), walk(newApp()))
}

// `net/http` only deletes the files of the request that it made itself
func TestAnUploadThatAMatcherReadsLeavesNoFileBehind(t *testing.T) {
	folder := t.TempDir()
	t.Setenv("TMPDIR", folder)
	r := mux.NewRouter()
	stored := 0
	r.MatcherFunc(func(r *http.Request, _ *mux.RouteMatch) bool { return r.ParseMultipartForm(1) == nil }).
		HandlerFunc(func(http.ResponseWriter, *http.Request) {
			files, _ := os.ReadDir(folder)
			stored = len(files)
		})
	server := httptest.NewServer(vittasmux.Handler(r))
	body, writer := io.Pipe()
	form := multipart.NewWriter(writer)
	go func() {
		file, _ := form.CreateFormFile("file", "large.bin")
		_, _ = file.Write(make([]byte, 11<<20))
		form.Close()
		writer.Close()
	}()
	response, err := http.Post(server.URL, form.FormDataContentType(), body)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	server.Close()
	testkit.Equal(t, stored, 1)
	left, _ := os.ReadDir(folder)
	testkit.Equal(t, len(left), 0)
}

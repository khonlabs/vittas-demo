package vittashttp_test

import (
	"bytes"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"go.opentelemetry.io/otel"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittashttp"
)

func plainChain(handler http.Handler, middlewares ...func(http.Handler) http.Handler) http.Handler {
	for index := len(middlewares) - 1; index >= 0; index-- {
		handler = middlewares[index](handler)
	}
	return handler
}

// What an app can ask a writer for, which decides how it answers
func abilities(w http.ResponseWriter, r *http.Request) {
	_, flushes := w.(http.Flusher)
	_, hijacks := w.(http.Hijacker)
	_, pushes := w.(http.Pusher)
	_, reads := w.(io.ReaderFrom)
	fmt.Fprint(w, r.Proto, " ", flushes, hijacks, pushes, reads || r.ProtoMajor == 2)
}

// Shows what is in the request after the functions behind it have run
func after(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
		fmt.Fprint(w, " ", r.Pattern, r.PathValue("id"), r.Form, r.URL.Path)
	})
}

func rescue(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if problem := recover(); problem != nil {
				w.WriteHeader(http.StatusTeapot)
				fmt.Fprint(w, problem, r.Pattern)
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func TestAnAppBehavesTheSameWithAndWithoutTheSDK(t *testing.T) {
	type chain func(http.Handler, ...func(http.Handler) http.Handler) http.Handler
	parse := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { _ = r.ParseForm(); r.URL.Path = "/changed" })
	for name, each := range map[string]struct {
		build func(chain) http.Handler
		path  string
	}{
		"abilities of the writer": {func(chain chain) http.Handler { return chain(muxOf("/", http.HandlerFunc(abilities)), Logging) }, "/"},
		"abilities of a writer that waits": {func(chain chain) http.Handler {
			return chain(muxOf("/", http.HandlerFunc(abilities)), func(next http.Handler) http.Handler { return http.TimeoutHandler(next, time.Minute, "") })
		}, "/"},
		"what a request holds after the answer": {func(chain chain) http.Handler {
			return chain(muxOf("/a/{id}", chain(parse, after)), after, Logging)
		}, "/a/1?page=2"},
		"the same with another context":   {func(chain chain) http.Handler { return chain(muxOf("/a/{id}", parse), Tenant, after) }, "/a/1?page=2"},
		"the same after a guard rejected": {func(chain chain) http.Handler { return chain(muxOf("/a/{id}", parse), after, RequireUser) }, "/a/1"},
		"a status that does not exist": {func(chain chain) http.Handler {
			return chain(muxOf("/a", http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(0) })), rescue)
		}, "/a"},
		"a panic that the app catches": {func(chain chain) http.Handler {
			return chain(muxOf("/a", http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("fire") })), rescue, Logging)
		}, "/a"},
		"early hints and two answers": {func(chain chain) http.Handler {
			return muxOf("/", chain(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Link", "</style.css>")
				w.WriteHeader(http.StatusEarlyHints)
				w.WriteHeader(http.StatusAccepted)
				w.WriteHeader(http.StatusConflict)
				_, _ = io.Copy(w, struct{ io.Reader }{strings.NewReader("copied")})
			}), Logging))
		}, "/"},
		"a deadline": {func(chain) http.Handler {
			return muxOf("/", http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprint(w, http.NewResponseController(w).SetWriteDeadline(time.Now().Add(time.Minute)))
			}))
		}, "/"},
		"middleware that asks the mux": {func(chain chain) http.Handler {
			return chain(muxOf("/a/{id}", text("a")), func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					_, pattern := next.(interface {
						Handler(*http.Request) (http.Handler, string)
					}).Handler(r)
					fmt.Fprint(w, pattern)
				})
			})
		}, "/a/1"},
	} {
		t.Run(name, func(t *testing.T) {
			// A function around the app is the one place where it can see what the server knows about the request
			want := answersOf(t, after(each.build(plainChain)), each.path)
			testkit.Equal(t, answersOf(t, after(vittashttp.Handler(each.build(vittashttp.Chain))), each.path), want)
		})
	}
}

// Over HTTP/1 and HTTP/2
func answersOf(t *testing.T, app http.Handler, path string) string {
	t.Helper()
	var all strings.Builder
	for _, isNew := range []bool{false, true} {
		server := httptest.NewUnstartedServer(app)
		server.EnableHTTP2 = isNew
		if isNew {
			server.StartTLS()
		} else {
			server.Start()
		}
		response, err := server.Client().Get(server.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(response.Body)
		response.Body.Close()
		response.Header.Del("Date")
		fmt.Fprintln(&all, response.StatusCode, response.Header, string(body))
		server.Close()
	}
	return all.String()
}

func messageOf(work func()) (message string) {
	defer func() { message = fmt.Sprint(recover()) }()
	work()
	return ""
}

func TestAMuxStillRefusesARouteWithoutAHandler(t *testing.T) {
	mux := http.NewServeMux()
	testkit.Equal(t, messageOf(func() { mux.Handle("/a", vittashttp.Chain(nil)) }), "http: nil handler")
	testkit.Equal(t, messageOf(func() { mux.Handle("/a", vittashttp.Chain(http.HandlerFunc(nil))) }), "http: nil handler")
}

func TestUploadedFilesAreDeletedAfterTheRequest(t *testing.T) {
	folder := t.TempDir()
	t.Setenv("TMPDIR", folder)
	mux := muxOf("POST /upload", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Everything goes to the disk
		_ = r.ParseMultipartForm(1)
		files, _ := os.ReadDir(folder)
		fmt.Fprint(w, len(files))
	}))
	server := httptest.NewServer(vittashttp.Handler(vittashttp.Chain(mux, Logging)))
	defer server.Close()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	file, _ := form.CreateFormFile("photo", "photo.jpg")
	_, _ = file.Write(make([]byte, 11<<20))
	_ = form.Close()
	response, err := server.Client().Post(server.URL+"/upload", form.FormDataContentType(), &body)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	during, _ := io.ReadAll(response.Body)
	testkit.Equal(t, string(during), "1")
	server.Close()
	left, _ := os.ReadDir(folder)
	testkit.Equal(t, len(left), 0)
}

// Only the race detector can see this
func TestWorkThatAMiddlewareLeftBehindCanReadItsRequest(t *testing.T) {
	stop, done := make(chan struct{}), make(chan struct{})
	audit := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			go func() {
				defer close(done)
				for {
					select {
					case <-stop:
						return
					default:
						_, _, _, _ = r.Method, r.URL.Path, r.Body, r.Header
					}
				}
			}()
			next.ServeHTTP(w, r)
		})
	}
	// Both ways in which the SDK works with a copy: around the app, and after the app has put a span of its own into the context
	spanned := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx, span := otel.Tracer("shop").Start(r.Context(), "work of the app")
			defer span.End()
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
	app := audit(vittashttp.Handler(vittashttp.Chain(muxOf("/a/{id}", text("a")), spanned, Logging)))
	testkit.Equal(t, trace(t, app, "/a/1").Entry().Name, "GET /a/{id}")
	close(stop)
	<-done
}

func TestTrailersThatNobodyAnnouncedReachTheApp(t *testing.T) {
	app := httptest.NewServer(vittashttp.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		_, _ = io.WriteString(w, r.Trailer.Get("Checksum"))
	})))
	defer app.Close()
	connection, err := net.Dial("tcp", app.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	_, _ = io.WriteString(connection, "POST / HTTP/1.1\r\nHost: app\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n1\r\na\r\n0\r\nChecksum: abc\r\n\r\n")
	answer, _ := io.ReadAll(connection)
	if !strings.HasSuffix(string(answer), "\r\n\r\nabc") {
		t.Errorf("got %q", answer)
	}
}

package vittashttp_test

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"testing/iotest"
	"time"

	"go.opentelemetry.io/otel"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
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

// The SDK works with a copy of the request after the app has put a span of its own into the context
func withSpan(r *http.Request) (inside *http.Request, end func()) {
	ctx, span := otel.Tracer("shop").Start(r.Context(), "work of the app")
	return r.WithContext(ctx), func() { span.End() }
}

type uncomparable []byte

func (uncomparable) Read([]byte) (int, error) { return 0, io.EOF }
func (uncomparable) Close() error             { return nil }

// As a handler does that passes on what another service answers
func failedCopy(w http.ResponseWriter, _ *http.Request) {
	if _, err := io.Copy(w, iotest.ErrReader(io.ErrUnexpectedEOF)); err != nil {
		http.Error(w, "the other service is away", http.StatusBadGateway)
	}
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
		"an address and a body that a function behind changed": {func(chain chain) http.Handler {
			behind := func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					r.Host, r.RemoteAddr, r.RequestURI, r.ContentLength = "shop.example", "203.0.113.7", "/before", 4
					r.Header, r.Form = http.Header{"X-User": {"7"}}, url.Values{"page": {"3"}}
					r.Body = io.NopCloser(strings.NewReader("body"))
					next.ServeHTTP(w, r)
				})
			}
			outside := func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					r, end := withSpan(r)
					defer end()
					next.ServeHTTP(w, r)
					body, _ := io.ReadAll(r.Body)
					fmt.Fprint(w, r.Host, r.RemoteAddr, r.RequestURI, r.ContentLength, r.Header, r.Form, string(body))
				})
			}
			return chain(muxOf("/", text("a")), outside, behind)
		}, "/?page=2"},
		"values of the path from another router": {func(chain chain) http.Handler {
			names := []string{"id", "user-id", "path", "*"}
			// As the newest chi does
			router := func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					r.Pattern = "/{id:[0-9]{1,3}}/{user-id}/{path...}/*"
					for _, name := range names {
						r.SetPathValue(name, "value of "+name)
					}
					next.ServeHTTP(w, r)
				})
			}
			outside := func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					r, end := withSpan(r)
					defer end()
					next.ServeHTTP(w, r)
					for _, name := range names {
						fmt.Fprint(w, r.PathValue(name))
					}
				})
			}
			return chain(text("a"), outside, router)
		}, "/"},
		"a body that Go can't compare": {func(chain chain) http.Handler {
			return chain(muxOf("/", text("a")), func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					r, end := withSpan(r)
					defer end()
					r.Body = uncomparable{}
					next.ServeHTTP(w, r)
				})
			}, Logging)
		}, "/"},
		"a copy that fails before its first byte": {func(chain) http.Handler {
			return muxOf("/", http.HandlerFunc(failedCopy))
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
	broken := func(http.Handler) http.Handler { return nil }
	testkit.Equal(t, messageOf(func() { mux.Handle("/a", vittashttp.Chain(text("a"), broken)) }), "http: nil handler")
	// Only the middleware knows whether it needs what is behind it
	testkit.Equal(t, messageOf(func() { mux.Handle("/a", vittashttp.Chain(http.HandlerFunc(nil), Logging)) }), "<nil>")
}

func TestARequestWithoutAnAddressIsAnsweredToo(t *testing.T) {
	recorder := httptest.NewRecorder()
	vittashttp.Handler(text("a")).ServeHTTP(recorder, &http.Request{Method: http.MethodGet})
	testkit.Equal(t, recorder.Body.String(), "a")
}

// Sends the text as it is, and gives the first line of the answer and its body
func sendRaw(t *testing.T, app http.Handler, text string) string {
	t.Helper()
	server := httptest.NewServer(app)
	defer server.Close()
	connection, err := net.Dial("tcp", server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	_, _ = io.WriteString(connection, text)
	answer, err := http.ReadResponse(bufio.NewReader(connection), nil)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(answer.Body)
	return answer.Status + " " + string(body)
}

func TestTrailersThatNobodyAnnouncedReachTheApp(t *testing.T) {
	app := muxOf("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		fmt.Fprint(w, string(body), r.Trailer)
	}))
	const request = "POST / HTTP/1.1\r\nHost: shop\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\nX-Sum: 1\r\n\r\n"
	want := sendRaw(t, app, request)
	testkit.Equal(t, want, "200 OK hellomap[X-Sum:[1]]")
	testkit.Equal(t, sendRaw(t, vittashttp.Handler(vittashttp.Chain(app, Logging)), request), want)
}

// What `h2c.NewHandler` does when it is inside the SDK. The connection can stay open for days.
func TestAConnectionWithHTTP2IsNotARequest(t *testing.T) {
	var isMeasured bool
	app := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		isMeasured = len(vittas.Headers(r.Context())) > 0
	})
	testkit.Equal(t, sendRaw(t, vittashttp.Handler(app), "PRI * HTTP/2.0\r\n\r\n"), sendRaw(t, app, "PRI * HTTP/2.0\r\n\r\n"))
	testkit.Equal(t, isMeasured, false)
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

// Only the race detector can see this
func TestAHandlerThatGoesOnAfterATimeoutOfTheAppCanUseItsRequest(t *testing.T) {
	var running sync.WaitGroup
	impatient := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			done := make(chan struct{})
			running.Go(func() {
				defer close(done)
				next.ServeHTTP(httptest.NewRecorder(), r)
			})
			select {
			case <-done:
			case <-time.After(time.Millisecond):
				w.WriteHeader(http.StatusServiceUnavailable)
			}
		})
	}
	spanned := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r, end := withSpan(r)
			defer end()
			next.ServeHTTP(w, r)
		})
	}
	parse := func(_ http.ResponseWriter, r *http.Request) {
		time.Sleep(time.Millisecond)
		_ = r.ParseForm()
	}
	server := httptest.NewServer(vittashttp.Handler(vittashttp.Chain(muxOf("/", http.HandlerFunc(parse)), spanned, impatient)))
	defer server.Close()
	var callers sync.WaitGroup
	for range 8 {
		callers.Go(func() {
			for range 25 {
				testkit.AnswerOf(server.URL, "GET", "/?page=2", "")
			}
		})
	}
	callers.Wait()
	running.Wait()
}

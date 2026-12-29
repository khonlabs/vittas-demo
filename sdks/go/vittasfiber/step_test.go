package vittasfiber_test

import (
	"net/http"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/adaptor"
	"github.com/gofiber/fiber/v3/middleware/session"
	"github.com/valyala/fasthttp"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasfiber"
)

func TestAnAppThatIsMountedTwiceIsMeasuredOnceInEach(t *testing.T) {
	shared := fiber.New()
	shared.Get("/health", Tenant)
	for range 2 {
		app := vittasfiber.New(fiber.Config{})
		app.Use("/shared", shared)
		testkit.Equal(t, collector.Send(t, http.MethodGet, listen(app)+"/shared/health", "").Trace.Outline(), strings.TrimSpace(`
request GET /shared/health
  handler vittasfiber_test.Tenant`))
	}
}

func TestAMeasuredAppCanServeItselfAndBeMounted(t *testing.T) {
	inner := vittasfiber.New(fiber.Config{})
	inner.Get("/health", Tenant)
	testkit.Equal(t, collector.Send(t, http.MethodGet, listen(inner)+"/health", "").Trace.Outline(), strings.TrimSpace(`
request GET /health
  handler vittasfiber_test.Tenant`))
	outer := vittasfiber.New(fiber.Config{})
	outer.Use("/inner", inner)
	testkit.Equal(t, collector.Send(t, http.MethodGet, listen(outer)+"/inner/health", "").Trace.Outline(), strings.TrimSpace(`
request GET /inner/health
  handler vittasfiber_test.Tenant`))
}

func TestMiddlewareOfFiberIsKnownByItsPackage(t *testing.T) {
	sessions, _ := session.NewWithStore()
	app := vittasfiber.New(fiber.Config{})
	app.Use(sessions, adaptor.HTTPMiddleware(func(next http.Handler) http.Handler { return next }))
	app.Get("/", adaptor.HTTPHandler(http.NotFoundHandler()))
	testkit.Equal(t, collector.Send(t, http.MethodGet, listen(app)+"/", "").Trace.Outline(), strings.TrimSpace(`
request GET /
  middleware session
  handler GET /`))
}

func TestAHandlerOfAnotherLibraryIsKnownByItsRoute(t *testing.T) {
	app := vittasfiber.New(fiber.Config{})
	app.Get("/std", func(http.ResponseWriter, *http.Request) {})
	app.Get("/fast", fasthttp.RequestHandler(func(*fasthttp.RequestCtx) {}))
	app.Get("/express", func(_ fiber.Req, response fiber.Res) error { return response.SendString("") })
	server := listen(app)
	for _, path := range []string{"/std", "/fast", "/express"} {
		testkit.Equal(t, collector.Send(t, http.MethodGet, server+path, "").Trace.Outline(), "request GET "+path+"\n  handler GET "+path)
	}
}

// The OpenAPI middleware finds documentation and logins this way
func TestTheRoutesStillTellWhichFunctionsTheyHave(t *testing.T) {
	app := vittasfiber.New(fiber.Config{})
	app.All("/orders", RequireUser("admin"), Tenant)
	collector.Send(t, http.MethodGet, listen(app)+"/orders", "")
	for _, routes := range app.Stack() {
		for _, route := range routes {
			told, ok := any(route).(interface{ InnerHandlers() []fiber.Handler })
			if !ok {
				t.Skip("Fiber has this since 3.8")
			}
			if route.Path != "/orders" {
				continue
			}
			last := runtime.FuncForPC(reflect.ValueOf(told.InnerHandlers()[1]).Pointer()).Name()
			testkit.Equal(t, strings.HasSuffix(last, ".Tenant"), true)
		}
	}
}

// Most useful with the race detector
func TestAnAppCanServeByItselfAndInsideOfOthersAtTheSameTime(t *testing.T) {
	shared := vittasfiber.New(fiber.Config{})
	shared.Use(Tenant)
	shared.Get("/health", func(c fiber.Ctx) error { return c.SendString("well") })
	outer := vittasfiber.New(fiber.Config{})
	outer.Use("/shared", shared)
	other := vittasfiber.New(fiber.Config{})
	other.Use("/shared", shared)
	for _, app := range []*fiber.App{shared, outer, other} {
		// Puts the routes together, which Fiber can only do for one app after another
		app.Handler()
	}
	paths := []string{listen(outer) + "/shared/health", listen(other) + "/shared/health", listen(shared) + "/health"}
	var clients sync.WaitGroup
	for _, path := range slices.Repeat(paths, 5) {
		clients.Go(func() {
			if answer := testkit.AnswerOf(path, http.MethodGet, "", ""); !strings.Contains(answer, "well") {
				t.Errorf("%s answered %s", path, answer)
			}
		})
	}
	clients.Wait()
}

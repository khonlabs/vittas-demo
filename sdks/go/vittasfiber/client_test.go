package vittasfiber_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/proxy"
	"github.com/valyala/fasthttp"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasfiber"
)

func countOf(trace testkit.Trace, layer string) (count int) {
	for _, span := range trace {
		if span.Layer() == layer {
			count++
		}
	}
	return count
}

func TestAClientLeavesTheRequestOfTheAppAsItWas(t *testing.T) {
	payments := vittasfiber.TraceClient(vittasfiber.TraceClient(&fasthttp.Client{}))
	app := vittasfiber.New(fiber.Config{})
	app.Get("/call", func(c fiber.Ctx) error {
		request, response := fasthttp.AcquireRequest(), fasthttp.AcquireResponse()
		defer fasthttp.ReleaseRequest(request)
		defer fasthttp.ReleaseResponse(response)
		request.SetRequestURI(address + "/")
		if err := payments.Do(request, response); err != nil {
			return err
		}
		return c.SendString(string(request.Header.Peek("Traceparent")))
	})
	answer := collector.Send(t, http.MethodGet, listen(app)+"/call", "")
	testkit.Equal(t, answer.Body, "")
	testkit.Equal(t, answer.Status, http.StatusOK)
	// The request arrived as a part of the trace, and was measured once although the client was given twice
	testkit.Equal(t, countOf(answer.Trace, "external"), 1)
	testkit.Equal(t, countOf(answer.Trace, "request"), 2)
}

func TestAProxyLeavesTheRequestThatTheAppReceivedAsItWas(t *testing.T) {
	forward := vittasfiber.TraceClient(&fasthttp.Client{})
	proxy.WithSecurityPolicy(proxy.SecurityPolicy{AllowPrivateIPs: true})
	app := vittasfiber.New(fiber.Config{})
	app.Get("/proxy", func(c fiber.Ctx) error {
		before := strings.Clone(c.Get("Traceparent"))
		if err := proxy.Do(c, address+"/", forward); err != nil {
			return err
		}
		if c.Get("Traceparent") != before {
			return c.SendString("the header has changed")
		}
		return nil
	})
	testkit.Equal(t, collector.Send(t, http.MethodGet, listen(app)+"/proxy", "").Body, "Hello")
}

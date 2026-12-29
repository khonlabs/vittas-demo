package vittasfiber

import (
	"context"
	"net/url"
	"sync"

	"github.com/gofiber/fiber/v3/client"
	"github.com/valyala/fasthttp"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// TraceClient measures the requests that a client of fasthttp sends, and gives the client back. Call it before its first request.
// Calling it again changes nothing.
// The default client of Fiber, which `client.Get` and the others like it use, needs no such call.
//
//	payments := client.New()
//	vittasfiber.TraceClient(payments.FasthttpClient())
func TraceClient(client *fasthttp.Client) *fasthttp.Client {
	if client == nil {
		return nil
	}
	configure := client.ConfigureClient
	client.ConfigureClient = func(host *fasthttp.HostClient) error {
		if configure != nil {
			if err := configure(host); err != nil {
				return err
			}
		}
		next := host.Transport
		if next == nil {
			next = fasthttp.DefaultTransport
		}
		if _, isKnown := next.(transport); !isKnown {
			host.Transport = transport{next}
		}
		return nil
	}
	return client
}

var traceDefaultClient = sync.OnceFunc(func() { TraceClient(client.C().FasthttpClient()) })

type transport struct{ next fasthttp.RoundTripper }

func (t transport) RoundTrip(host *fasthttp.HostClient, request *fasthttp.Request, response *fasthttp.Response) (retry bool, err error) {
	if !core.Started() {
		return t.next.RoundTrip(host, request, response)
	}
	address, invalid := url.Parse(string(request.URI().FullURI()))
	if invalid != nil {
		return t.next.RoundTrip(host, request, response)
	}
	sent := &borrowedHeaders{headers: headers{&request.Header}}
	defer sent.giveBack()
	err = core.MeasureOutgoing(core.Outgoing{Context: context.Background(), Method: string(request.Header.Method()), URL: address,
		Headers: sent, Native: "fasthttp client"}, func() (int, error) {
		retry, err = t.next.RoundTrip(host, request, response)
		return response.StatusCode(), err
	})
	return retry, err
}

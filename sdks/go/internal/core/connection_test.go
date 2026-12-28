package core

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"go.opentelemetry.io/otel/sdk/resource"
)

// Some proxies answer 404 while the receiver behind them restarts
func TestDataIsSentAgainAfterA404(t *testing.T) {
	var requests int
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests++
		if requests == 1 {
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer receiver.Close()
	to := &destination{connection: newConnection(receiver.URL), resource: resource.Empty(),
		env: environment{"OTEL_EXPORTER_OTLP_ENDPOINT": receiver.URL}}
	sending, provider, _, err := to.sendTraces()
	if err != nil {
		t.Fatal(err)
	}
	_, span := provider.Tracer("test").Start(context.Background(), "work")
	span.End()
	if err := sending.flush(context.Background()); err != nil {
		t.Fatal(err)
	}
	if requests != 2 || to.connection.isFailing(forTraces) {
		t.Errorf("%d requests were sent, and sending fails: %v", requests, to.connection.isFailing(forTraces))
	}
}

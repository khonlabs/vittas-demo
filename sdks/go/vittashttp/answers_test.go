package vittashttp_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittashttp"
)

func TestAnswersThatStayOpenSayWhenTheyBegan(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/{name}", testkit.OpenAnswers)
	server := httptest.NewServer(vittashttp.Handler(mux))
	t.Cleanup(server.Close)
	collector.CheckOpenAnswers(t, server.URL, false)
	collector.CheckLeavingCallers(t, server.URL)
}

func TestWorkThatRequestsLeaveBehindIsNoDataRace(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/mail/{name}", testkit.GoOn)
	server := httptest.NewServer(vittashttp.Handler(mux))
	t.Cleanup(server.Close)
	collector.CheckAtTheSameTime(t, server.URL)
}

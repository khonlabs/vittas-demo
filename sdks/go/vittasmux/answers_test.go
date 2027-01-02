package vittasmux_test

import (
	"net/http/httptest"
	"testing"

	"github.com/gorilla/mux"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasmux"
)

func TestAnswersThatStayOpenSayWhenTheyBegan(t *testing.T) {
	router := mux.NewRouter()
	router.HandleFunc("/{name}", testkit.OpenAnswers)
	server := httptest.NewServer(vittasmux.Handler(router))
	t.Cleanup(server.Close)
	collector.CheckOpenAnswers(t, server.URL, false)
	collector.CheckLeavingCallers(t, server.URL)
}

func TestWorkThatRequestsLeaveBehindIsNoDataRace(t *testing.T) {
	router := mux.NewRouter()
	router.HandleFunc("/mail/{name}", testkit.GoOn)
	server := httptest.NewServer(vittasmux.Handler(router))
	t.Cleanup(server.Close)
	collector.CheckAtTheSameTime(t, server.URL)
}

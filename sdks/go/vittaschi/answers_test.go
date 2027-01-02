package vittaschi_test

import (
	"net/http/httptest"
	"testing"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittaschi"
)

func TestAnswersThatStayOpenSayWhenTheyBegan(t *testing.T) {
	router := vittaschi.NewRouter()
	router.HandleFunc("/{name}", testkit.OpenAnswers)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	collector.CheckOpenAnswers(t, server.URL, false)
	collector.CheckLeavingCallers(t, server.URL)
}

func TestWorkThatRequestsLeaveBehindIsNoDataRace(t *testing.T) {
	router := vittaschi.NewRouter()
	router.HandleFunc("/mail/{name}", testkit.GoOn)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	collector.CheckAtTheSameTime(t, server.URL)
}

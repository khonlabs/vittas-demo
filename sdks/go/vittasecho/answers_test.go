package vittasecho_test

import (
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v5"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasecho"
)

func TestAnswersThatStayOpenSayWhenTheyBegan(t *testing.T) {
	app := vittasecho.New()
	app.Any("/:name", func(c *echo.Context) error {
		testkit.OpenAnswers(c.Response(), c.Request())
		return nil
	})
	server := httptest.NewServer(app)
	t.Cleanup(server.Close)
	collector.CheckOpenAnswers(t, server.URL, false)
	collector.CheckLeavingCallers(t, server.URL)
}

func TestWorkThatRequestsLeaveBehindIsNoDataRace(t *testing.T) {
	app := vittasecho.New()
	app.GET("/mail/:name", func(c *echo.Context) error {
		testkit.GoOn(c.Response(), c.Request())
		return nil
	})
	server := httptest.NewServer(app)
	t.Cleanup(server.Close)
	collector.CheckAtTheSameTime(t, server.URL)
}

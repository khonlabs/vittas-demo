package vittasgin_test

import (
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasgin"
)

func TestAnswersThatStayOpenSayWhenTheyBegan(t *testing.T) {
	engine := gin.New()
	vittasgin.Use(engine)
	engine.Any("/:name", func(c *gin.Context) { testkit.OpenAnswers(c.Writer, c.Request) })
	server := httptest.NewServer(engine)
	t.Cleanup(server.Close)
	collector.CheckOpenAnswers(t, server.URL, false)
	collector.CheckLeavingCallers(t, server.URL)
}

func TestWorkThatRequestsLeaveBehindIsNoDataRace(t *testing.T) {
	engine := gin.New()
	vittasgin.Use(engine)
	engine.GET("/mail/:name", func(c *gin.Context) { testkit.GoOn(c.Writer, c.Request) })
	server := httptest.NewServer(engine)
	t.Cleanup(server.Close)
	collector.CheckAtTheSameTime(t, server.URL)
}

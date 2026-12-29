package core

import (
	"net/http"
	"path/filepath"
	"testing"
)

type shop struct{ orders []string }

func (s *shop) count() int { return len(s.orders) }

func (s *shop) list(w http.ResponseWriter, r *http.Request) {
	for _, order := range s.orders {
		_, _ = w.Write([]byte(order + r.URL.Path))
	}
}

func TestAMethodAsAValueIsFoundWhereItIsWritten(t *testing.T) {
	s := &shop{}
	for name, value := range map[string]any{"core.shop.count": s.count, "core.shop.list": s.list, "http.Client.Do": http.DefaultClient.Do} {
		function := Describe(value)
		if file := filepath.Base(function.File); function.Name != name || function.Line == 0 || file != "function_test.go" && file != "client.go" {
			t.Errorf("%s is %s at %s:%d", name, function.Name, function.File, function.Line)
		}
	}
}

func TestAMiddlewareHasTheNameOfItsPackageWhenItsFunctionSaysNothing(t *testing.T) {
	for full, name := range map[string]string{
		"example.com/shop/session.New.func1":                     "session",
		"example.com/shop/session.NewWithStore.func2":            "session",
		"example.com/shop/session.Middleware.func1":              "session",
		"example.com/shop/session.NewMiddlewareWithConfig.func1": "session",
		"example.com/shop/session.MiddlewareWithConfig.func1.1":  "session",
		"example.com/shop/session.NewStore.func1":                "NewStore",
		"example.com/shop/session.RateLimitMiddleware.func1":     "RateLimitMiddleware",
		"example.com/shop/session.Without.func1":                 "Without",
		"main.Middleware.func1":                                  "Middleware",
	} {
		function := &Function{File: "/app/session/session.go"}
		if function.read(full); function.Name != name {
			t.Errorf("%s is %q", full, function.Name)
		}
	}
}

package vittasgin

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin/binding"
	"github.com/gin-gonic/gin/codec/json"
	"github.com/gin-gonic/gin/render"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// What reads a request and writes an answer is in variables of Gin that an app may replace. `c.BindJSON` and `c.ShouldBindJSON`
// both use `binding.JSON`. Most of them get no context, so their steps belong to the request on their goroutine.
var traceValues = sync.OnceFunc(func() {
	traceBinding(&binding.Form, "form", "ShouldBind")
	traceBinding(&binding.FormPost, "form", "ShouldBind")
	traceBinding(&binding.FormMultipart, "form", "ShouldBind")
	traceBinding(&binding.Query, "query", "ShouldBindQuery")
	traceBinding(&binding.Header, "headers", "ShouldBindHeader")
	traceBody(&binding.JSON, "ShouldBindJSON")
	traceBody(&binding.XML, "ShouldBindXML")
	traceBody(&binding.YAML, "ShouldBindYAML")
	traceBody(&binding.TOML, "ShouldBindTOML")
	traceBody(&binding.ProtoBuf, "ShouldBind")
	binding.Uri = uriBinding{binding.Uri}
	json.API = codec{json.API}
})

func traceBinding(variable *binding.Binding, part, native string) {
	*variable = requestBinding{*variable, part, native}
}

func traceBody(variable *binding.BindingBody, native string) {
	*variable = bodyBinding{*variable, native}
}

type requestBinding struct {
	binding.Binding
	part, native string
}

func (b requestBinding) Bind(request *http.Request, target any) error {
	return core.Measure(context.Background(), core.Binding(target, b.part, b.native), func() error {
		return b.Binding.Bind(request, target)
	})
}

type bodyBinding struct {
	binding.BindingBody
	native string
}

func (b bodyBinding) Bind(request *http.Request, target any) error {
	return core.Measure(context.Background(), core.Binding(target, "body", b.native), func() error {
		return b.BindingBody.Bind(request, target)
	})
}

func (b bodyBinding) BindBody(body []byte, target any) error {
	return core.Measure(context.Background(), core.Binding(target, "body", b.native), func() error {
		return b.BindingBody.BindBody(body, target)
	})
}

type uriBinding struct{ binding.BindingUri }

//nolint:revive,staticcheck // The interface of Gin has this name
func (b uriBinding) BindUri(values map[string][]string, target any) error {
	return core.Measure(context.Background(), core.Binding(target, "params", "ShouldBindUri"), func() error {
		return b.BindingUri.BindUri(values, target)
	})
}

type codec struct{ json.Core }

func (c codec) Marshal(value any) (text []byte, err error) {
	err = core.Measure(context.Background(), core.Writing("write response", "c.JSON"), func() error {
		text, err = c.Core.Marshal(value)
		return err
	})
	return text, err
}

// Views shows how long the templates of an app take. Call it after they are loaded:
//
//	r.LoadHTMLGlob("views/*")
//	r.HTMLRender = vittasgin.Views(r.HTMLRender)
func Views(renderer render.HTMLRender) render.HTMLRender { return views{renderer} }

type views struct{ render.HTMLRender }

// In debug mode, this is what reads the templates
func (v views) Instance(name string, data any) render.Render {
	startedAt := time.Now()
	return view{v.HTMLRender.Instance(name, data), name, startedAt}
}

// Under another name, because the method of a `render.Render` has the name of its type
type instance = render.Render

type view struct {
	instance
	name      string
	startedAt time.Time
}

func (v view) Render(writer http.ResponseWriter) error {
	options := core.Writing("render "+v.name, "c.HTML")
	options.StartedAt = v.startedAt
	return core.Measure(context.Background(), options, func() error { return v.instance.Render(writer) })
}

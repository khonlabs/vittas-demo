package vittasfiber

import (
	"io"
	"reflect"
	"sync"
	"unsafe"

	"github.com/valyala/fasthttp"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// Fiber sends a stream after the last function of the app has returned, so only the body itself knows how far it is.
type watchedBody struct {
	io.Reader
	request *core.HTTPRequest
	// The server sends the headers before it asks for the first part. Otherwise they wait for that part.
	isFlushed bool
	size      int64
	isBroken  bool
	once      sync.Once
	end       func(size int64, isBroken bool)
}

func (b *watchedBody) Read(part []byte) (size int, err error) {
	if b.isFlushed {
		b.request.SendsHeaders()
	}
	returned := false
	defer func() { b.isBroken = b.isBroken || !returned || err != nil && err != io.EOF }()
	size, err = b.Reader.Read(part)
	returned = true
	if size > 0 {
		b.request.SendsPart()
		b.size += int64(size)
	}
	return size, err
}

func (b *watchedBody) Close() error {
	defer b.over()
	if body, canClose := b.Reader.(io.Closer); canClose {
		return body.Close()
	}
	return nil
}

// CloseWithError comes after Close, with the reason if the caller has left.
func (b *watchedBody) CloseWithError(reason error) error {
	defer b.over()
	if body, canClose := b.Reader.(fasthttp.ReadCloserWithError); canClose {
		return body.CloseWithError(reason)
	}
	return nil
}

func (b *watchedBody) over() { b.once.Do(func() { b.end(b.size, b.isBroken) }) }

// Setting another body closes the one before, so the SDK puts its own right where the server looks for it
var bodyField, hasBodyField = findBodyField()

func findBodyField() (offset uintptr, isKnown bool) {
	field, found := reflect.TypeFor[fasthttp.Response]().FieldByName("bodyStream")
	return field.Offset, found && len(field.Index) == 1 && field.Type == reflect.TypeFor[io.Reader]()
}

// Says whether the body will call `end`. That is only the case for a stream that goes on until someone ends it.
func watchBody(response *fasthttp.Response, request *core.HTTPRequest, end func(size int64, isBroken bool)) bool {
	body := response.BodyStream()
	// The server knows how long this one is
	_, isLimited := body.(*io.LimitedReader)
	if body == nil || isLimited || response.Header.ContentLength() >= 0 || !hasBodyField ||
		!core.IsOpenEnded(string(response.Header.ContentType())) {
		return false
	}
	*(*io.Reader)(unsafe.Add(unsafe.Pointer(response), bodyField)) =
		&watchedBody{Reader: body, request: request, isFlushed: response.ImmediateHeaderFlush, end: end}
	return true
}

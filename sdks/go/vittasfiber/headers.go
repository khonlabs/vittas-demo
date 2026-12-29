package vittasfiber

type header interface {
	Peek(name string) []byte
	Set(name, value string)
	Del(name string)
}

// How OpenTelemetry reads and writes the headers of a request
type headers struct{ header }

func (h headers) Get(name string) string { return string(h.Peek(name)) }

// Keys is only for formats that have no fixed names
func (h headers) Keys() []string { return nil }

// Headers that go back to what they were. A request belongs to the app, which may send it again,
// and the one that the proxy of Fiber sends is the request that the app received.
type borrowedHeaders struct {
	headers
	before []field
}

type field struct{ name, value string }

func (h *borrowedHeaders) Set(name, value string) {
	h.before = append(h.before, field{name, h.Get(name)})
	h.headers.Set(name, value)
}

func (h *borrowedHeaders) giveBack() {
	for _, field := range h.before {
		if field.value == "" {
			h.Del(field.name)
		} else {
			h.headers.Set(field.name, field.value)
		}
	}
}

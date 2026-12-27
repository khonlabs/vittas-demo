package core

import (
	"path"
	"reflect"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"unicode"
)

// Function is a function of the app, as people know it.
type Function struct {
	// Name is such as `orders.Handler.Get`. Empty for a function that has none of its own.
	Name string
	File string
	Line int
	// The full name, as in a stack
	path     string
	isMethod bool
}

var functions sync.Map

// Describe finds the name of a function, or of the type of a handler that is not a function.
func Describe(value any) *Function {
	reflected := reflect.ValueOf(value)
	if reflected.Kind() != reflect.Func {
		return &Function{Name: strings.TrimLeft(reflected.Type().String(), "*")}
	}
	return functionAt(reflected.Pointer())
}

// The function that is running, so many calls up from here
func caller(skip int) *Function {
	var address [1]uintptr
	runtime.Callers(skip+1, address[:])
	if known, ok := functions.Load(address[0]); ok {
		return known.(*Function)
	}
	frame, _ := runtime.CallersFrames(address[:]).Next()
	function := &Function{File: frame.File, Line: frame.Line, path: frame.Function}
	function.Name, function.isMethod = shortName(frame.Function)
	functions.Store(address[0], function)
	return function
}

func functionAt(address uintptr) *Function {
	if known, ok := functions.Load(address); ok {
		return known.(*Function)
	}
	function := &Function{}
	if found := runtime.FuncForPC(address); found != nil {
		function.path = found.Name()
		function.File, function.Line = found.FileLine(found.Entry())
		function.Name, function.isMethod = shortName(function.path)
	}
	functions.Store(address, function)
	return function
}

var (
	typeArguments = regexp.MustCompile(`\[[^\[\]]*\]`)
	// What the compiler adds for a function without a name, and for a method that is used as a value
	generated = regexp.MustCompile(`^(?:func|gowrap|deferwrap)?\d+$|^func\d+(?:-range\d+)?$`)
)

// Turns `example.com/shop/orders.(*Handler).Get-fm` into `orders.Handler.Get`, the way people write it in code
func shortName(full string) (name string, isMethod bool) {
	for typeArguments.MatchString(full) {
		full = typeArguments.ReplaceAllString(full, "")
	}
	_, last := path.Split(strings.TrimSuffix(full, "-fm"))
	parts := strings.Split(last, ".")
	isClosure := false
	for len(parts) > 1 && generated.MatchString(parts[len(parts)-1]) {
		parts = parts[:len(parts)-1]
		isClosure = true
	}
	if len(parts) == 1 {
		return "", false
	}
	receiver := len(parts) > 2 && strings.HasPrefix(parts[len(parts)-2], "(")
	for index, part := range parts {
		parts[index] = strings.TrimLeft(strings.TrimSuffix(part, ")"), "(*")
	}
	own := parts[len(parts)-1]
	switch {
	case isClosure && isSetup(own):
		return "", false
	case isClosure && receiver:
		return parts[len(parts)-2] + "." + own, true
	case isClosure:
		// The package is not certain, because the compiler can move the function that made this one into another package
		return own, false
	case parts[0] == "main":
		return strings.Join(parts[1:], "."), len(parts) > 2
	}
	return strings.Join(parts, "."), len(parts) > 2
}

var (
	setupVerbs = words("main init setup register configure run start serve build mount bootstrap install add attach initialize initialise test")
	setupNouns = words("routes route router routers server app engine mux api application handlers endpoints")
)

func words(text string) map[string]bool {
	set := map[string]bool{}
	for _, word := range strings.Fields(text) {
		set[word] = true
	}
	return set
}

// `func(c *gin.Context) { ... }` inside of `setupRouter` is not called `setupRouter`,
// but the function that `RequireRole("admin")` returned is called `RequireRole`.
func isSetup(name string) bool {
	split := splitWords(name)
	return setupVerbs[split[0]] || setupNouns[split[len(split)-1]]
}

// Turns `newAPIRouter` into `new`, `api` and `router`
func splitWords(name string) []string {
	letters := []rune(name)
	var words []string
	start := 0
	for index := 1; index < len(letters); index++ {
		isEnd := unicode.IsUpper(letters[index]) &&
			(!unicode.IsUpper(letters[index-1]) || index+1 < len(letters) && unicode.IsLower(letters[index+1]))
		if isEnd {
			words = append(words, strings.ToLower(string(letters[start:index])))
			start = index
		}
	}
	return append(words, strings.ToLower(string(letters[start:])))
}

var conventions = []struct {
	pattern *regexp.Regexp
	layer   Layer
}{
	{regexp.MustCompile(`(?i)auth|guard|permission|jwt|csrf|acl|rbac`), Guard},
	{regexp.MustCompile(`^(?i:require|ensure|verify|check|is|has|can|only|protect|restrict)[A-Z_]`), Guard},
	{regexp.MustCompile(`(?i)valid|schema|parse|sanitiz`), Pipe},
}

// LayerOf guesses what a function between the request and its handler is for. Go has the same kind of function for everything,
// so the name decides. A wrong guess can be corrected with the `Layers` option.
func LayerOf(name string) Layer {
	if runtime := running.Load(); runtime != nil {
		if declared, ok := runtime.layers[name]; ok {
			return declared
		}
	}
	own := name[strings.LastIndex(name, ".")+1:]
	for _, convention := range conventions {
		if convention.pattern.MatchString(own) {
			return convention.layer
		}
	}
	return Middleware
}

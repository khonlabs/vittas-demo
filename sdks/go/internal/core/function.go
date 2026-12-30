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
	// Package is the whole path of its package, when that is certain.
	Package string
	File    string
	Line    int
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
	function := &Function{File: frame.File, Line: frame.Line}
	function.read(frame.Function)
	functions.Store(address[0], function)
	return function
}

func functionAt(address uintptr) *Function {
	if known, ok := functions.Load(address); ok {
		return known.(*Function)
	}
	function := &Function{}
	if found := runtime.FuncForPC(address); found != nil {
		function.File, function.Line = found.FileLine(found.Entry())
		function.read(found.Name())
		if method, isValue := strings.CutSuffix(found.Name(), methodValue); isValue {
			function.findMethod(found.Entry(), method)
		}
	}
	functions.Store(address, function)
	return function
}

// What the compiler adds to the name of a method that is used as a value, such as `h.Create`
const methodValue = "-fm"

// More than any package has. Without a limit, a method that is not there would be looked for in the whole app.
const maxNeighbors = 20_000

// A method that is used as a value is a function that the compiler wrote, which has no file. It calls the real one.
// Go has no way to look up a function by its name, but the compiler puts those of a package next to each other.
func (f *Function) findMethod(wrapper uintptr, name string) {
	for address := wrapper; ; address++ {
		// A short method can be copied into the one that calls it
		found := runtime.FuncForPC(address)
		if found == nil || found.Entry() != wrapper {
			break
		}
		if found.Name() == name {
			f.path = name
			f.File, f.Line = found.FileLine(address)
			return
		}
	}
	entry := wrapper
	for range maxNeighbors {
		before := runtime.FuncForPC(entry - 1)
		if before == nil || before.Entry() >= entry {
			return
		}
		entry = before.Entry()
		if found := runtime.FuncForPC(entry); found != nil && found.Name() == name {
			f.path = name
			f.File, f.Line = found.FileLine(entry)
			return
		}
	}
}

var (
	typeArguments = regexp.MustCompile(`\[[^\[\]]*\]`)
	// What the compiler adds for a function without a name, and for a method that is used as a value
	generated = regexp.MustCompile(`^(?:func|gowrap|deferwrap)?\d+$|^func\d+(?:-range\d+)?$`)
	// `RateLimitWithConfig(...)` and `RateLimit()` often return the same function
	variant = regexp.MustCompile(`With(?:Config|Options|Writer|Formatter)$`)
	// Only the package says what it does, as in `cors.New`, `session.NewWithStore`, `session.Middleware` or `echoprometheus.NewMiddleware`
	unnamed      = regexp.MustCompile(`^(?:New)?(?:Middleware)?(?:With[A-Z]\w*)?$`)
	majorVersion = regexp.MustCompile(`/v\d+$`)
)

// Turns `example.com/shop/orders.(*Handler).Get-fm` into `orders.Handler.Get`, the way people write it in code
func (f *Function) read(full string) {
	f.path = full
	for typeArguments.MatchString(full) {
		full = typeArguments.ReplaceAllString(full, "")
	}
	folder, last := path.Split(strings.TrimSuffix(full, methodValue))
	parts := strings.Split(last, ".")
	isClosure := false
	for len(parts) > 1 && generated.MatchString(parts[len(parts)-1]) {
		parts = parts[:len(parts)-1]
		isClosure = true
	}
	if len(parts) == 1 {
		return
	}
	hasReceiver := len(parts) > 2 && strings.HasPrefix(parts[len(parts)-2], "(")
	for index, part := range parts {
		parts[index] = strings.TrimLeft(strings.TrimSuffix(part, ")"), "(*")
	}
	own := parts[len(parts)-1]
	switch {
	case isClosure && isSetup(own):
	case isClosure:
		// Its package is not certain, because the compiler can move the function that made this one into another package
		f.Name = f.madeBy(parts)
		if hasReceiver {
			f.Name, f.isMethod = parts[len(parts)-2]+"."+own, true
		}
	default:
		f.Package, f.isMethod = folder+parts[0], len(parts) > 2
		if parts[0] == "main" {
			parts = parts[1:]
		} else {
			parts[0] = lastOf(f.Package)
		}
		f.Name = strings.Join(parts, ".")
	}
}

// The name of a function that another one returned, such as `RateLimit` for what `middleware.RateLimit()` gives
func (f *Function) madeBy(parts []string) string {
	own := variant.ReplaceAllString(parts[len(parts)-1], "")
	// Echo makes the middleware `CORS` with `middleware.CORSConfig.ToMiddleware`
	if own == "ToMiddleware" && len(parts) > 2 {
		own = strings.TrimSuffix(parts[len(parts)-2], "Config")
	}
	if own == "" || unnamed.MatchString(own) && parts[0] != "main" {
		own = folderOf(f.File)
	}
	return own
}

// The folder of a file, such as `cors`. The first folder of a module has its version, as in `jwt@v1.2.0` or `jwt/v3@v3.2.0`.
func folderOf(file string) string {
	above, folder := path.Split(path.Dir(file))
	folder, _, _ = strings.Cut(folder, "@")
	return lastOf(above + folder)
}

// The name in a path, such as `chi` in `github.com/go-chi/chi/v5`
func lastOf(packagePath string) string {
	return path.Base(majorVersion.ReplaceAllString(packagePath, ""))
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
	if strings.HasPrefix(name, "csrf.") {
		// `csrf.Protect` says what it is with the name of its package
		return Guard
	}
	own := name[strings.LastIndex(name, ".")+1:]
	for _, convention := range conventions {
		if convention.pattern.MatchString(own) {
			return convention.layer
		}
	}
	return Middleware
}

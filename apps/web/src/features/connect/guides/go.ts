import { GO_MODULE, type GoAdapter, goPackage, SDK_VERSION } from '@vittas/semantics'
import type { GuideStep, Snippet } from './step'

const mainFile = (packages: string[], code: string): Snippet => ({
  title: 'main.go',
  code: `import (
${packages.map((name) => `\t"${name}"`).join('\n')}
)

func main() {
${code}

	// Your middleware and routes come after it
}`,
})

const SERVICES =
  'To see the time spent in a method of a service, start it with defer vittas.Trace(&ctx, &err)().'

const CODE: Record<GoAdapter, GuideStep> = {
  gin: {
    title: 'Add this right after you make the engine',
    note: `For Gin 1.11 and later. ${SERVICES}`,
    snippets: [
      mainFile(
        ['github.com/gin-gonic/gin', goPackage('gin')],
        `	r := gin.Default()
	vittasgin.Use(r)`,
      ),
    ],
  },
  echo: {
    title: 'Make your app with the SDK',
    note: `For Echo 5.2 and later. ${SERVICES}`,
    snippets: [mainFile([goPackage('echo')], '	e := vittasecho.New() // instead of echo.New()')],
  },
  fiber: {
    title: 'Make your app with the SDK',
    note: `For Fiber 3.6 and later. ${SERVICES}`,
    snippets: [
      mainFile(
        ['github.com/gofiber/fiber/v3', goPackage('fiber')],
        '	app := vittasfiber.New(fiber.Config{}) // instead of fiber.New()',
      ),
    ],
  },
  chi: {
    title: 'Make every router with the SDK',
    note: `For chi 5.2 and later. ${SERVICES}`,
    snippets: [mainFile([goPackage('chi')], '	r := vittaschi.NewRouter() // instead of chi.NewRouter()')],
  },
  mux: {
    title: 'Give your router to the server through the SDK',
    note: `For Gorilla Mux 1.8. ${SERVICES}`,
    snippets: [
      {
        title: 'main.go',
        code: `import (
	"net/http"

	"github.com/gorilla/mux"
	"${goPackage('mux')}"
)

func main() {
	r := mux.NewRouter()

	// Your middleware and routes

	http.ListenAndServe(":3000", vittasmux.Handler(r))
}`,
      },
    ],
  },
  http: {
    title: 'Put the SDK around your mux',
    note: `Middleware goes into vittashttp.Chain(mux, Logging, RequireUser), so each one is a step. ${SERVICES}`,
    snippets: [
      {
        title: 'main.go',
        code: `import (
	"net/http"
	"${goPackage('http')}"
)

func main() {
	mux := http.NewServeMux()
	// Your routes

	http.ListenAndServe(":3000", vittashttp.Handler(mux)) // instead of mux
}`,
      },
    ],
  },
}

const connecting = (name: string, code: string): Snippet[] => [
  { title: 'Where you connect', code: `import "${GO_MODULE}/${name}"\n\n${code}` },
]

/** Unlike in JavaScript, nothing can reach a driver that the app does not hand over. */
const DATABASES: GuideStep = {
  title: 'Measure your databases',
  note: 'Run go mod tidy afterwards. GORM, sqlx and Ent use the one for database/sql.',
  snippets: {
    pgx: connecting('vittaspgx', 'pool, err := vittaspgx.New(ctx, url) // instead of pgxpool.New'),
    'database/sql': connecting(
      'vittassql',
      'db, err := vittassql.Open("postgres", url) // instead of sql.Open',
    ),
    'go-redis': connecting('vittasredis', 'client := vittasredis.Trace(redis.NewClient(options))'),
  },
}

/**
 * Vittas comes before the public proxy. Once Go knows a version of the SDK, it takes the word of the first proxy
 * that a package is not in it, and the public one has none of them.
 */
export const goGuide = (adapter: GoAdapter, endpoint: string): GuideStep[] => [
  {
    title: 'Install the SDK',
    note: 'Vittas has the packages itself, and the first two lines tell Go where. In a Dockerfile, set the same two with ENV.',
    snippets: [
      {
        title: 'Terminal',
        code: `go env -w "GOPROXY=${endpoint}/sdk/go|https://proxy.golang.org,direct"
go env -w GONOSUMDB=${GO_MODULE.split('/').slice(0, 3).join('/')}
go get ${goPackage(adapter)}@v${SDK_VERSION}`,
      },
    ],
  },
  CODE[adapter],
  DATABASES,
]

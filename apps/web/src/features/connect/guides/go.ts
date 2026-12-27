import { GO_MODULE, type GoAdapter, goPackage, SDK_VERSION } from '@vitthas/semantics'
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
  'To see the time spent in a method of a service, start it with defer vitthas.Trace(&ctx, &err)().'

const CODE: Record<GoAdapter, GuideStep> = {
  gin: {
    title: 'Add this right after you make the engine',
    note: `For Gin 1.11 and later. ${SERVICES}`,
    snippets: [
      mainFile(
        ['github.com/gin-gonic/gin', goPackage('gin')],
        `	r := gin.Default()
	vitthasgin.Use(r)`,
      ),
    ],
  },
  echo: {
    title: 'Make your app with the SDK',
    note: `For Echo 5.2 and later. ${SERVICES}`,
    snippets: [mainFile([goPackage('echo')], '	e := vitthasecho.New() // instead of echo.New()')],
  },
  fiber: {
    title: 'Make your app with the SDK',
    note: `For Fiber 3.6 and later. ${SERVICES}`,
    snippets: [
      mainFile(
        ['github.com/gofiber/fiber/v3', goPackage('fiber')],
        '	app := vitthasfiber.New(fiber.Config{}) // instead of fiber.New()',
      ),
    ],
  },
  chi: {
    title: 'Make every router with the SDK',
    note: `For chi 5.2 and later. ${SERVICES}`,
    snippets: [mainFile([goPackage('chi')], '	r := vitthaschi.NewRouter() // instead of chi.NewRouter()')],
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
    pgx: connecting('vitthaspgx', 'pool, err := vitthaspgx.New(ctx, url) // instead of pgxpool.New'),
    'database/sql': connecting(
      'vitthassql',
      'db, err := vitthassql.Open("postgres", url) // instead of sql.Open',
    ),
    'go-redis': connecting('vitthasredis', 'client := vitthasredis.Trace(redis.NewClient(options))'),
  },
}

/**
 * Vitthas comes before the public proxy. Once Go knows a version of the SDK, it takes the word of the first proxy
 * that a package is not in it, and the public one has none of them.
 */
export const goGuide = (adapter: GoAdapter, endpoint: string): GuideStep[] => [
  {
    title: 'Install the SDK',
    note: 'Vitthas has the packages itself, and the first two lines tell Go where. In a Dockerfile, set the same two with ENV.',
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

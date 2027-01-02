# Vittas for Go

Sends every step of a Go app to Vittas: middleware, guards, body parsing, handlers, services, database queries and outgoing requests. Also sends its logs and metrics. Needs Go 1.26 or later.

| Your app uses | Package |
| --- | --- |
| [Gin](https://gin-gonic.com) 1.11 or later | [`vittasgin`](vittasgin/README.md) |
| [chi](https://go-chi.io) 5.2 or later | [`vittaschi`](vittaschi/README.md) |
| [Gorilla Mux](https://github.com/gorilla/mux) 1.8 | [`vittasmux`](vittasmux/README.md) |
| [Echo](https://echo.labstack.com) 5.2 or later | [`vittasecho`](vittasecho/README.md) |
| [Fiber](https://gofiber.io) 3.6 or later | [`vittasfiber`](vittasfiber/README.md) |
| [`net/http`](https://pkg.go.dev/net/http) without a framework | [`vittashttp`](vittashttp/README.md) |
| [pgx](https://github.com/jackc/pgx) 5.8 or later | [`vittaspgx`](vittaspgx/README.md) |
| `database/sql`, and what is built on it, such as GORM, sqlx and Ent | [`vittassql`](#databases) |
| [go-redis](https://github.com/redis/go-redis) 9.10 or later | [`vittasredis`](vittasredis/README.md) |
| [gqlgen](https://gqlgen.com) 0.17.86 or later | [`vittasgqlgen`](vittasgqlgen/README.md) |

This page has what is the same for all of them. The package for your web framework starts the SDK, and everything else is in the package `vittas`.

```go
import "github.com/khonlabs/vittas-poc/sdks/go/vittas"
```

The SDK reads the address and API key from the variables of the Connect page, or from the `.env` in the folder where your app runs. When something is missing, it says so once in your terminal, and your app runs as usual.

## Install

Your Vittas server has the packages itself, so tell Go where they are:

```sh
go env -w "GOPROXY=http://localhost:4318/sdk/go|https://proxy.golang.org,direct"
go env -w GONOSUMDB=github.com/khonlabs/vittas-poc
go get github.com/khonlabs/vittas-poc/sdks/go/vittashttp@v0.14.0
```

Put the package for your framework in place of `vittashttp`.

In a Dockerfile, set the same two with `ENV` before `go mod download`. The Connect page fills in the right address.

## Names in a trace

Functions show up with the names they have in your code, such as `orders.Handler.Get`. A name such as `CheckSession` or `RequireAdmin` says that it is a guard. When the guess is wrong, say it yourself:

```go
vittasgin.Use(engine, vittas.Options{Layers: map[string]vittas.Layer{"tenant.Load": vittas.Guard}})
```

Functions without a name are only sent when they take 1 ms or longer.

## See the service layer

```go
func (s *Service) Find(ctx context.Context, id int) (order *Order, err error) {
	defer vittas.Trace(&ctx, &err)()
	return s.orders.Load(ctx, id)
}
```

The step has the name of the method, `orders.Service.Find`. It takes the place of `ctx`, so what the method calls shows up inside. A function without a named error gives `nil`: `defer vittas.Trace(&ctx, nil)()`.

## Errors

An error that a handler returns, a panic, and an error that a step ends with are recorded where they happened. In Go, an error does not know where it was made. The stack starts at the function that returned it, unless the error has a stack of its own, as those of `github.com/pkg/errors` do.

A handler that writes the error page itself hides the reason, so say it:

```go
vittas.RecordError(r.Context(), err)
http.Error(w, "Could not load the order", http.StatusInternalServerError)
```

An answer with a 4xx status means that your app works correctly, so its errors do not count as failures.

## Background work

```go
// Goes on after the answer, and shows up in the trace of the request
vittas.Go(ctx, "send receipt", func(ctx context.Context) { sendReceipt(ctx, order) })

// Every run is a trace of its own
schedule := cron.New()
schedule.AddFunc("0 * * * *", func() {
	vittas.RunJob(context.Background(), vittas.Job{Name: "hourly report"}, sendReport)
})
```

A message of a queue continues the trace of the request that sent it, when it carries the headers. With [Asynq](https://github.com/hibiken/asynq):

```go
client.Enqueue(asynq.NewTaskWithHeaders("receipts", payload, vittas.Headers(ctx)))

mux.Use(func(next asynq.Handler) asynq.Handler {
	return asynq.HandlerFunc(func(ctx context.Context, task *asynq.Task) error {
		job := vittas.Job{Name: task.Type(), Headers: task.Headers()}
		return vittas.RunJob(ctx, job, func(ctx context.Context) error { return next.ProcessTask(ctx, task) })
	})
})
```

Kafka, NATS and RabbitMQ have headers too. A message that waited longer than a minute gets its own trace. Use `RunJob` for the messages of a WebSocket as well. Otherwise all of them are in the trace of the request that opened it, which lasts for as long as the connection.

An app without a web framework, such as a worker, starts the SDK itself:

```go
func main() {
	vittas.Start()
	defer vittas.Flush()
```

## Rejected requests

When [validator](https://github.com/go-playground/validator) rejects a request, the step says which fields were wrong and which rules they broke, such as `Email: email`. What the caller sent never leaves the app.

## Databases

```go
import "github.com/khonlabs/vittas-poc/sdks/go/vittassql"

db, err := vittassql.Open("postgres", os.Getenv("DATABASE_URL")) // instead of sql.Open
```

It gives a normal `*sql.DB`, so give it to what you use on top: `sqlx.NewDb(db, "postgres")`, `postgres.New(postgres.Config{Conn: db})` for GORM, or `entsql.OpenDB(dialect.Postgres, db)` for Ent.

The time that a query waits for a free connection of `*sql.DB` belongs to the function that asked, because `database/sql` tells nobody about it. The metric "Waiting for a connection" shows it for the whole app. [`vittaspgx`](vittaspgx/README.md) has a step for it.

`sql.Conn.Raw` gives the connection that measures. Code that needs the one of the driver calls `Unwrap()` on it.

## Outgoing requests

Requests of the default client of `net/http` are measured by themselves. Another client needs one line:

```go
client := &http.Client{Transport: vittas.Transport(nil), Timeout: 5 * time.Second}
```

They carry the trace on, so another app with Vittas or OpenTelemetry continues it. When a caller says that it does not record a trace, the services behind your app hear that too. Vittas still gets all of it.

The SDK gives the default client its transport when your app starts. Call `Handler` or `vittas.Start` before you use that client, and not while another goroutine does.

## Logs

What your app writes with `log`, `log/slog` and the logger of your framework shows up in Vittas, at the step of the request that wrote it. Your terminal looks the same as before. A `slog` handler that is not the default one needs `vittas.LogHandler`, and loggers that write JSON need `vittas.LogWriter`:

```go
logger := slog.New(vittas.LogHandler(slog.NewJSONHandler(os.Stdout, nil)))
logger := zerolog.New(vittas.LogWriter(os.Stdout))
logrus.SetOutput(vittas.LogWriter(os.Stderr)) // with logrus.JSONFormatter
logger := zap.New(zapcore.NewCore(encoder, zapcore.AddSync(vittas.LogWriter(os.Stdout)), zap.InfoLevel))
```

To send no logs, use `vittas.Options{WithoutLogs: true}` or set `OTEL_LOGS_EXPORTER=none`.

## Metrics

The memory, processor use, goroutines and garbage collection of your app and how busy its database pools are, are sent every 30 seconds. Add your own numbers to them:

```go
var (
	ordersCreated = vittas.Counter("orders.created", metric.WithDescription("Orders that were paid"))
	emailDuration = vittas.Histogram("email.duration", metric.WithUnit("ms"))
)

vittas.Gauge("queue.length", func() float64 { return float64(queue.Len()) })

ordersCreated.Add(ctx, 1, metric.WithAttributes(attribute.String("plan", "pro")))
emailDuration.Record(ctx, 84)
```

`metric` and `attribute` are packages of `go.opentelemetry.io/otel`. What you send with a number, such as `plan`, splits it into one line for each value. Use only what has a few possible values, never the ID of a user or an order.

To send no metrics, use `vittas.Options{WithoutMetrics: true}` or set `OTEL_METRICS_EXPORTER=none`.

## The version of your app

Vittas compares requests before and after each deploy, so it has to know when the code is new. The SDK finds out by itself: the version is the commit that Coolify, Railway, Render or Heroku deployed, or the one that your app was built from. Without a commit it is an ID made from the executable, such as `build a1b2c3d`.

This works in a container or with `APP_ENV=production`, so what you change on your own machine is not a deploy. To name a version yourself, set `OTEL_RESOURCE_ATTRIBUTES=service.version=...` with every deploy.

## When Vittas is away or slow

Your app does not notice. What it measured waits in memory, up to 16 MB each of traces, logs and metrics, and is sent when Vittas is back. The SDK says in your terminal when it cannot send for longer than a moment, when it works again, and how much was lost if there was more than it keeps.

## When your app stops or crashes

Data is sent every second. End `main` with `defer vittas.Flush()`, so that the last second is not lost when your app stops. It takes at most two seconds, and says in your terminal how much did not arrive in that time. The SDK leaves signals such as `SIGTERM` to your app.

`log.Fatal`, and lines at the level `fatal` of zap, zerolog and logrus with `vittas.LogWriter`, are sent before the process ends. Nothing runs when your app calls `os.Exit` itself, so call `vittas.Flush()` before that.

Go gives nobody a chance to act when a goroutine panics and nothing catches it. The SDK keeps what Go prints in a file and sends it when the app starts again, so this needs a disk that is still there after a restart. Kubernetes gives a container that starts again a new disk. There, mount an `emptyDir` at `/tmp`. A panic inside of `vittas.Go` and `vittas.RunJob` is sent before the process ends.

Go has only one place for such a file. When your app calls `debug.SetCrashOutput` as well, the later call wins and the other one gets nothing.

## What Go cannot do

- A function has to say itself that it wants to be measured, because Go has no way to wrap the methods of a type while the app runs. So the service layer needs `vittas.Trace`
- Work that gets no `ctx` is matched to its request by its goroutine, until the request ends. Work that goes on after the answer needs `ctx` or `vittas.Go`. This works up to Go 1.27, and not in an app that sets its own labels with `runtime/pprof`. Pass `ctx` on, and it always works
- An app that sets up OpenTelemetry itself goes on as before, and sends what it always did. The SDK measures for Vittas beside it, so spans that you make with your own setup are not in Vittas. Give your provider to `otel.SetTracerProvider`, because the SDK cannot see it otherwise. When your setup reads its address from `OTEL_EXPORTER_OTLP_ENDPOINT`, leave that as it is, and give the SDK its own with `vittas.Options{Endpoint: ..., APIKey: ...}`. Otherwise your setup sends to Vittas too, and every request is there twice. The one difference: an outgoing request that only the SDK measures carries its trace to the next service, and the setup of that service continues it, under a parent that your own backend never got. When your setup measures the client as well, the trace of your setup is the one that goes on. In an app without a setup of its own, what your libraries measure with OpenTelemetry goes to Vittas, from the first request on
- The SDK does not measure the server of gRPC. Use `vittas.RunJob` in an interceptor

## Data it never collects

Bodies, headers, query strings, values in SQL and Redis keys never leave the app, unless your app writes them to its log. Databases repeat values in their errors, such as an email that is already taken, and so does Go when it cannot read a number or JSON. Those become `?`. In a path, whatever looks like an ID, a key or an email address becomes `:id`. Other words in it are sent, such as a username.

A log is sent the way your app wrote it. Lines about an error are the exception. They often repeat the text of the error, so values that a database put there are taken out in the same way. Values that are named like a password, token, cookie or key are replaced with `[Redacted]`, but the SDK cannot recognize other private data. An email address in an error, or in a line at level `error` and above, is always a `?`, also one that you wrote yourself, such as `Contact ?`, because the SDK cannot tell it from one of a customer. Hide it with `ReplaceAttr` in the `slog.HandlerOptions` of your logger, and Vittas doesn't get it either. A handler that you wrote yourself hides nothing from Vittas, which reads the line before that handler does.

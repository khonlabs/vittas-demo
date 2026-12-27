# Vitthas for pgx

Measures the queries that a Go app sends with [pgx](https://github.com/jackc/pgx) 5.8 or later, and how busy its pool is.

```go
import "github.com/khonlabs/vitthas-demo/sdks/go/vitthaspgx"

pool, err := vitthaspgx.New(ctx, os.Getenv("DATABASE_URL"))
```

`vitthaspgx.New` takes the place of `pgxpool.New`, and `vitthaspgx.NewWithConfig` that of `pgxpool.NewWithConfig`. A tracer that your config has keeps working. For a connection without a pool:

```go
config, err := pgx.ParseConfig(os.Getenv("DATABASE_URL"))
config.Tracer = vitthaspgx.Tracer{}
conn, err := pgx.ConnectConfig(ctx, config)
```

A query shows its SQL without the values in it. Opening a connection, preparing a query and waiting for a free connection are steps too when they take 1 ms or longer.

For pgx behind `database/sql`, use [`vitthassql`](../README.md#databases). Everything else is in [the main README](../README.md).

// Package vitthaspgx measures the queries that an app sends with pgx, and how busy its pool is.
//
// For pgx behind `database/sql`, use the package `vitthassql` instead.
package vitthaspgx

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/multitracer"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/khonlabs/vitthas-demo/sdks/go/internal/core"
)

// New takes the place of `pgxpool.New`.
//
//	pool, err := vitthaspgx.New(ctx, os.Getenv("DATABASE_URL"))
func New(ctx context.Context, connString string) (*pgxpool.Pool, error) {
	config, err := pgxpool.ParseConfig(connString)
	if err != nil {
		return nil, err
	}
	return NewWithConfig(ctx, config)
}

// NewWithConfig takes the place of `pgxpool.NewWithConfig`. A tracer that the config has keeps working.
func NewWithConfig(ctx context.Context, config *pgxpool.Config) (*pgxpool.Pool, error) {
	config = config.Copy()
	var tracer pgx.QueryTracer = Tracer{}
	if own := config.ConnConfig.Tracer; own != nil {
		tracer = multitracer.New(tracer, own)
	}
	config.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, err
	}
	core.WatchPool(describe(config.ConnConfig).PoolName(), pool, func(pool *pgxpool.Pool) core.PoolUse {
		stats := pool.Stat()
		return core.PoolUse{Used: int(stats.AcquiredConns()), Waited: stats.EmptyAcquireWaitTime()}
	})
	return pool, nil
}

func describe(config *pgx.ConnConfig) core.Database {
	return core.Database{Native: "pgx", System: "postgresql", Name: config.Database, Host: config.Host, Port: int(config.Port)}
}

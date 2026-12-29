// Package vittasredis measures the commands that an app sends with go-redis, and how busy its pool is.
package vittasredis

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// Trace measures every command of a client, and gives the client back.
//
//	rdb := vittasredis.Trace(redis.NewClient(&redis.Options{Addr: "localhost:6379"}))
func Trace[Client redis.UniversalClient](client Client) Client {
	database := core.Database{Native: "go-redis", System: "redis"}
	switch client := any(client).(type) {
	case *redis.Client:
		options := client.Options()
		host, port, _ := net.SplitHostPort(options.Addr)
		database.Name, database.Host = strconv.Itoa(options.DB), host
		database.Port, _ = strconv.Atoi(port)
		core.WatchPool(database.PoolName(), client, func(client *redis.Client) core.PoolUse { return useOf(client.PoolStats()) })
	case *redis.ClusterClient:
		core.WatchPool("redis cluster", client, func(client *redis.ClusterClient) core.PoolUse { return useOf(client.PoolStats()) })
	case *redis.Ring:
		core.WatchPool("redis ring", client, func(client *redis.Ring) core.PoolUse { return useOf(client.PoolStats()) })
	}
	client.AddHook(hook{database})
	return client
}

func useOf(stats *redis.PoolStats) core.PoolUse {
	return core.PoolUse{Used: int(stats.TotalConns - stats.IdleConns), Waited: time.Duration(stats.WaitDurationNs)}
}

type hook struct{ database core.Database }

func (h hook) DialHook(next redis.DialHook) redis.DialHook {
	return func(ctx context.Context, network, address string) (connection net.Conn, err error) {
		err = core.Measure(ctx, h.database.Lazy("connect"), func() error {
			connection, err = next(ctx, network, address)
			return err
		})
		return connection, err
	}
}

func (h hook) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, command redis.Cmder) error {
		// Only its name, because a key often has the id of a user in it
		options := h.database.Step(strings.ToUpper(command.FullName()))
		return h.measure(ctx, options, command, func(ctx context.Context) error { return next(ctx, command) })
	}
}

func (h hook) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return func(ctx context.Context, commands []redis.Cmder) error {
		if len(commands) == 0 {
			return next(ctx, commands)
		}
		options := h.database.Step(fmt.Sprintf("PIPELINE %d", len(commands)))
		return h.measure(ctx, options, commands[0], func(ctx context.Context) error { return next(ctx, commands) })
	}
}

func (h hook) measure(ctx context.Context, options core.StepOptions, first redis.Cmder, work func(context.Context) error) error {
	switch first.Name() {
	// What go-redis says to the database when it has opened a connection
	case "hello", "client", "auth", "select", "readonly":
		_, step := core.StartStep(ctx, h.database.Lazy("greet the database"))
		defer step.End(nil)
		// It asks for things that an older Redis refuses, and does without them. A mistake that matters, such as
		// a wrong password, comes back as the error of the command that needed the connection.
		return work(ctx)
	}
	ctx, step := core.StartStep(ctx, options)
	defer step.End(nil)
	err := work(ctx)
	// How go-redis says that there is no such key, which is no failure
	if !errors.Is(err, redis.Nil) {
		step.End(err)
	}
	return err
}

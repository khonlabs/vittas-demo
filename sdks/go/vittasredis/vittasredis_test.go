package vittasredis_test

import (
	"cmp"
	"context"
	"os"
	"strings"
	"testing"

	"github.com/redis/go-redis/v9"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
	"github.com/khonlabs/vittas-poc/sdks/go/vittas"
	"github.com/khonlabs/vittas-poc/sdks/go/vittasredis"
)

var (
	collector *testkit.Collector
	client    *redis.Client
)

func TestMain(m *testing.M) {
	collector = testkit.StartCollector()
	vittas.Start()
	// The Redis of `bun run infra`
	client = vittasredis.Trace(redis.NewClient(&redis.Options{Addr: cmp.Or(os.Getenv("REDIS_ADDRESS"), "127.0.0.1:6379")}))
	os.Exit(m.Run())
}

// Does the work in a job, and gives its trace
func trace(t *testing.T, work func(ctx context.Context) error) testkit.Trace {
	t.Helper()
	id := testkit.NewTraceID()
	_ = vittas.RunJob(context.Background(), vittas.Job{Name: "job", Headers: map[string]string{"traceparent": "00-" + id + "-00000000000000aa-01"}}, work)
	return collector.Trace(t, id)
}

func TestEveryCommandIsAStepWithoutItsKey(t *testing.T) {
	steps := trace(t, func(ctx context.Context) error {
		if err := client.Set(ctx, "session:ada@example.com", "secret", 0).Err(); err != nil {
			return err
		}
		defer client.Del(ctx, "session:ada@example.com")
		if err := client.Get(ctx, "session:ada@example.com").Err(); err != nil {
			return err
		}
		_, err := client.Pipelined(ctx, func(pipe redis.Pipeliner) error {
			pipe.Exists(ctx, "session:ada@example.com")
			pipe.TTL(ctx, "session:ada@example.com")
			return nil
		})
		return err
	})
	lines := strings.Split(steps.Outline(), "\n")
	testkit.Equal(t, strings.Join(withoutConnecting(lines), "\n"), strings.TrimSpace(`
job job
  db SET
  db GET
  db PIPELINE 2
  db DEL`))
	command := steps.Find(t, "GET")
	for name, value := range map[string]string{"db.system.name": "redis", "db.namespace": "0", "server.address": "127.0.0.1", "server.port": "6379", "fw.native": "go-redis"} {
		testkit.Equal(t, command.Attributes[name], value)
	}
	for _, step := range steps {
		for _, value := range step.Attributes {
			testkit.Equal(t, strings.Contains(value, "ada@example.com"), false)
		}
	}
	collector.Metrics(t, "db.client.connection.count")
}

// The first command opens a connection, which is only a step when it takes long
func withoutConnecting(lines []string) (others []string) {
	for _, line := range lines {
		if !strings.HasSuffix(line, "connect") && !strings.HasSuffix(line, "greet the database") {
			others = append(others, line)
		}
	}
	return others
}

func TestAKeyThatDoesNotExistIsNoFailure(t *testing.T) {
	steps := trace(t, func(ctx context.Context) error {
		if err := client.Get(ctx, "nothing").Err(); err != redis.Nil {
			t.Errorf("got %v instead of redis.Nil", err)
		}
		return client.Do(ctx, "no-such-command").Err()
	})
	testkit.Equal(t, steps.Find(t, "GET").Failed, false)
	testkit.Equal(t, steps.Find(t, "NO-SUCH-COMMAND").Failed, true)
}

// Newer versions of go-redis ask every new connection for `CLIENT MAINT_NOTIFICATIONS`, and go on when the server does not know that
func TestWhatTheServerDoesNotKnowAboutAConnectionIsNoFailure(t *testing.T) {
	ask := func(ctx context.Context, connection *redis.Conn) error {
		if connection.Do(ctx, "client", "no-such-thing").Err() == nil {
			t.Error("the server knows it")
		}
		return nil
	}
	for name, options := range map[string]*redis.Options{
		"the connection works":          {OnConnect: ask},
		"the connection cannot be used": {Password: "wrong", MaxRetries: -1},
	} {
		t.Run(name, func(t *testing.T) {
			options.Addr = client.Options().Addr
			fresh := vittasredis.Trace(redis.NewClient(options))
			defer fresh.Close()
			var problem error
			steps := trace(t, func(ctx context.Context) error {
				problem = fresh.Ping(ctx).Err()
				return nil
			})
			for _, step := range steps {
				if isExpected := problem != nil && step.Name == "PING"; step.Failed != isExpected {
					t.Errorf("%s failed: %v, although the command gave %v", step.Name, step.Failed, problem)
				}
			}
		})
	}
}

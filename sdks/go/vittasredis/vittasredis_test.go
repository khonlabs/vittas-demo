package vittasredis_test

import (
	"bufio"
	"cmp"
	"context"
	"net"
	"os"
	"strconv"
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

func TestAGreetingThatAnOlderRedisRefusesIsNoFailure(t *testing.T) {
	address := olderRedis(t)
	steps := trace(t, func(ctx context.Context) error {
		older := vittasredis.Trace(redis.NewClient(&redis.Options{Addr: address}))
		defer older.Close()
		return older.Ping(ctx).Err()
	})
	testkit.Equal(t, steps.Find(t, "PING").Failed, false)
	for _, step := range steps {
		testkit.Equal(t, step.Failed, false)
	}
}

// Only knows PING, so it refuses everything that go-redis says first
func olderRedis(t *testing.T) (address string) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer connection.Close()
				lines := bufio.NewScanner(connection)
				for lines.Scan() {
					// Every command is a list, which starts with how many texts it has
					texts, isCommand := strings.CutPrefix(lines.Text(), "*")
					if !isCommand {
						continue
					}
					count, _ := strconv.Atoi(texts)
					answer := "-ERR unknown command\r\n"
					for range count {
						lines.Scan()
						lines.Scan()
						if strings.EqualFold(lines.Text(), "ping") {
							answer = "+PONG\r\n"
						}
					}
					_, _ = connection.Write([]byte(answer))
				}
			}()
		}
	}()
	return listener.Addr().String()
}

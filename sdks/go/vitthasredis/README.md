# Vitthas for go-redis

Measures the commands that a Go app sends with [go-redis](https://github.com/redis/go-redis) 9.10 or later, and how busy its pool is.

```go
import "github.com/khonlabs/vitthas-demo/sdks/go/vitthasredis"

rdb := vitthasredis.Trace(redis.NewClient(&redis.Options{Addr: "localhost:6379"}))
```

It also takes a `*redis.ClusterClient` and a `*redis.Ring`. A step only has the name of the command, such as `GET`, because keys often have the ID of a user in them. `redis.Nil` is no failure.

Everything else is in [the main README](../README.md).

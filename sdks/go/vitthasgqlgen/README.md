# Vitthas for gqlgen

Measures the resolvers of a GraphQL server that [gqlgen](https://gqlgen.com) 0.17.86 or later made. Use it together with the package for your web framework.

```go
import "github.com/khonlabs/vitthas-demo/sdks/go/vitthasgqlgen"

server := handler.New(graph.NewExecutableSchema(config))
server.Use(vitthasgqlgen.Tracer{})
```

Every operation becomes its own route, such as `QUERY Feed`, with a step for each resolver of a query or mutation, and for resolvers inside of them that take time. An error of a resolver counts as a failure, although the answer has status 200. An error that `gqlerror.Errorf` made is for the caller to read, so it does not.

Operations that come over a WebSocket are traces of their own.

A directive is a part of the resolver that it is on. Everything else is in [the main README](../README.md).

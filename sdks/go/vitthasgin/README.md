# Vitthas for Gin

Sends every step of a [Gin](https://gin-gonic.com) 1.11 or later app to Vitthas: middleware, guards, binding, handlers, services, database queries and outgoing requests. Also sends its logs and metrics.

```go
import (
	"github.com/gin-gonic/gin"
	"github.com/khonlabs/vitthas-demo/sdks/go/vitthasgin"
)

func main() {
	r := gin.Default()
	vitthasgin.Use(r)

	r.GET("/", func(c *gin.Context) { c.String(200, "Hello") })
	r.Run(":3000")
}
```

Call `vitthasgin.Use` right after you make the engine. Routes that were added before it are not measured, and it says so in your terminal.

Names of functions, services, background work, logs, metrics and everything else that is the same for all frameworks are in [the main README](../README.md).

## See the service layer

A `*gin.Context` is a context, so you can give it to your services: `orders.Find(c, id)`.

## Limits

- `c.HandlerNames()` lists the functions of the SDK around yours. `c.HandlerName()` still gives the name of your handler

package vittasgin

import (
	"errors"

	"github.com/gin-gonic/gin"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/core"
)

// What was given to `c.Error` since the last time this was asked. The app can empty the list at any moment,
// so the last known error says where the new ones start, and not how many there were.
func newErrors(c *gin.Context, request *core.HTTPRequest) error {
	if len(c.Errors) == 0 {
		return nil
	}
	known := request.SwapLastError(c.Errors.Last())
	start := len(c.Errors)
	for start > 0 && error(c.Errors[start-1]) != known {
		start--
	}
	switch added := c.Errors[start:]; len(added) {
	case 0:
		return nil
	case 1:
		return added[0].Err
	default:
		all := make([]error, len(added))
		for index, each := range added {
			all[index] = each.Err
		}
		return errors.Join(all...)
	}
}

package core

import (
	"fmt"
	"runtime/debug"
	"sync"
	"time"
)

// Warn tells the developer about something that they have to act on. It is about Vittas, not about the app.
// When nobody reads the terminal of the app any more, writing to it can wait without end, and the app must not.
func Warn(format string, values ...any) {
	written := make(chan struct{})
	go func() {
		defer close(written)
		writeToTerminal([]byte(fmt.Sprintf("[vittas] "+format+"\n", values...)))
	}()
	select {
	case <-written:
	case <-time.After(maxWarning):
	}
}

const maxWarning = 100 * time.Millisecond

var warnOnce sync.Once

// Goes first in a function that only measures, after `defer`. The app has to go on as if the SDK were not there,
// so a mistake here costs one measurement and never reaches the app.
func safely() {
	if mistake := recover(); mistake != nil {
		warnOnce.Do(func() {
			Warn("Could not measure a step. Your app keeps working as usual. Please report this: %v\n%s", mistake, debug.Stack())
		})
	}
}

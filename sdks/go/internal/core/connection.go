package core

import (
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	// Within the seconds that a restart of Vittas takes. Nobody has to know about those, nor about a connection that broke once.
	minorFailures = 2
	// How often an app that measures more than it can send says how much it lost
	lossInterval = time.Minute
)

type problem struct {
	message string
	// What was answered, or 0
	status int
	// The other kinds of data cannot get through either, so there is no point in saying it three times
	everything bool
	// The same data may get through later
	passing bool
}

// Vittas answers, and does not want this data, such as a body that is too large. The next batch can be fine, and then another
// one is refused again.
func (p problem) isRefusal() bool { return !p.everything && !p.passing }

// Sending to one receiver. Reports when it starts to fail and when it works again, not on every batch,
// which would bury the app's own log.
type connection struct {
	target string

	mutex sync.Mutex
	// What people were told about
	problems map[signal]problem
	failures map[signal]int
	// The statuses of refusals that people were told about. They are told once, or an app would repeat them as long as it runs.
	refusals map[int]bool
	isSilent bool
	left     map[signal]int

	losses    losses
	unwritten sync.Once
}

func newConnection(target string) *connection {
	return &connection{target: target, problems: map[signal]problem{}, failures: map[signal]int{}, refusals: map[int]bool{},
		losses: losses{target: target, counts: map[signal]int{}}}
}

func (c *connection) explain(signal signal, status int) problem {
	switch {
	case status == 0:
		return problem{everything: true, passing: true, message: fmt.Sprintf(
			"Cannot send data to %s. Check that Vittas is running and the address is right. Your app keeps working as usual.", c.target)}
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return problem{everything: true,
			message: "The API key is wrong or has been revoked. Find the key on your project's Connect page."}
	case status == http.StatusTooManyRequests || status > http.StatusInternalServerError:
		return problem{everything: true, passing: true, message: fmt.Sprintf(
			"Vittas at %s is busy or restarting. The data is kept and sent again until it gets through. Your app keeps working as usual.", c.target)}
	default:
		return problem{
			// Some proxies, such as Traefik, answer this while the service behind them restarts. 500 is a mistake of Vittas,
			// which it would make again with the same data.
			passing: status == http.StatusNotFound,
			message: fmt.Sprintf("%s answered HTTP %d instead of accepting %s", c.target, status, signal)}
	}
}

// The last try did not get through, so the app should not wait for the next one when it ends
func (c *connection) isAway(signal signal) bool {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	return c.isSilent || c.isKnown(signal)
}

func (c *connection) isKnown(signal signal) bool {
	if _, known := c.problems[signal]; known {
		return true
	}
	for _, problem := range c.problems {
		if problem.everything {
			return true
		}
	}
	return false
}

// The same answer for another kind of data has the same cause
func (c *connection) isTold(status int) bool {
	for _, problem := range c.problems {
		if problem.status == status {
			return true
		}
	}
	return false
}

// Takes the status that the receiver answered, or 0, and says whether the same data is worth sending again
func (c *connection) answered(signal signal, status int) (again bool) {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	c.isSilent = status == 0
	if status >= 200 && status < 300 {
		c.worked(signal)
		return false
	}
	problem := c.explain(signal, status)
	problem.status = status
	if problem.isRefusal() {
		delete(c.failures, signal)
		if !c.refusals[status] {
			c.refusals[status] = true
			Warn("%s", problem.message)
		}
		return false
	}
	c.failures[signal]++
	if !problem.passing || c.failures[signal] > minorFailures {
		wasKnown := c.isKnown(signal) || c.isTold(status)
		c.problems[signal] = problem
		if !wasKnown {
			Warn("%s", problem.message)
		}
	}
	return problem.passing
}

func (c *connection) worked(signal signal) {
	wasKnown := c.isKnown(signal)
	delete(c.failures, signal)
	for failing, problem := range c.problems {
		if failing == signal || problem.everything {
			delete(c.problems, failing)
		}
	}
	if wasKnown && len(c.problems) == 0 {
		Warn("Sending data works again")
	}
}

// Counts what had to be dropped, and says it from time to time. An app that loses data should not lose time as well,
// so nothing is printed while the lock is held.
type losses struct {
	target string

	mutex  sync.Mutex
	counts map[signal]int
	report *time.Timer
}

func (l *losses) add(signal signal, count int) {
	l.mutex.Lock()
	defer l.mutex.Unlock()
	l.counts[signal] += count
	if l.report == nil {
		l.report = time.AfterFunc(lossInterval, l.say)
	}
}

// Tells people right away what they would hear about later
func (l *losses) say() {
	l.mutex.Lock()
	lost := listOf(l.counts)
	clear(l.counts)
	if l.report != nil {
		l.report.Stop()
		l.report = nil
	}
	l.mutex.Unlock()
	if lost != "" {
		Warn("Lost %s, because more data was waiting for %s than your app should keep in memory", lost, l.target)
	}
}

// An app often sends everything twice as it ends, once in a hook of its framework and once in its own code.
// Metrics alone are nothing new, because each time reads them again.
func (c *connection) sayLeft(left map[signal]int) {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	list := listOf(left)
	isNew := c.left == nil || c.left[forTraces] != left[forTraces] || c.left[forLogs] != left[forLogs]
	if c.left = left; list == "" {
		c.left = nil
	} else if isNew {
		Warn("%s have not reached %s yet, and are lost if your app ends now", list, c.target)
	}
}

func listOf(counts map[signal]int) string {
	var parts []string
	for _, signal := range []signal{forTraces, forLogs, forMetrics} {
		if count := counts[signal]; count > 0 {
			parts = append(parts, fmt.Sprintf("%d %s", count, units[signal]))
		}
	}
	return strings.Join(parts, " and ")
}

var units = map[signal]string{forTraces: "steps", forLogs: "log lines", forMetrics: "metrics"}

// The same mistake would come back with every batch
func (c *connection) unwritable(signal signal, err error) {
	c.unwritten.Do(func() {
		Warn("Something in your %s cannot be sent, and is left out. Please report this: %v", signal, err)
	})
}

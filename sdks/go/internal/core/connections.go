package core

import (
	"net"
	"slices"
	"sync"
	"syscall"
	"time"
	"weak"
)

// How often the SDK looks whether a connection is still open, which is how exact its end is
const lookEvery = time.Second

// Connections that go on after their handler has returned, such as WebSockets that other goroutines read and write.
//
// Nothing tells when one of them is closed. The app has to get the very connection of the server, because some apps ask for its
// type, so the SDK can't put one of its own around it.
var connections struct {
	sync.Mutex
	open []openConnection
}

type openConnection struct {
	isClosed func() bool
	done     func()
}

// Calls `done` once the connection is closed, which can be right away. What `done` holds must not hold the connection.
func whenClosed(connection net.Conn, done func()) {
	isClosed := endOf(connection)
	if isClosed == nil || isClosed() {
		done()
		return
	}
	connections.Lock()
	defer connections.Unlock()
	if len(connections.open) == 0 {
		go watchConnections()
	}
	connections.open = append(connections.open, openConnection{isClosed, done})
}

// Runs only while there is something to watch
func watchConnections() {
	for {
		time.Sleep(lookEvery)
		ended, isLast := closedConnections()
		for _, connection := range ended {
			connection.done()
		}
		if isLast {
			return
		}
	}
}

func closedConnections() (ended []openConnection, isLast bool) {
	connections.Lock()
	defer connections.Unlock()
	connections.open = slices.DeleteFunc(connections.open, func(connection openConnection) bool {
		if connection.isClosed() {
			ended = append(ended, connection)
			return true
		}
		return false
	})
	return ended, len(connections.open) == 0
}

// Gives what says whether the connection of the system below this one is closed. There is none for one that the app or a test
// made itself.
func endOf(connection net.Conn) (isClosed func() bool) {
	// Such as a `*tls.Conn`
	for {
		encrypted, isEncrypted := connection.(interface{ NetConn() net.Conn })
		if !isEncrypted {
			break
		}
		connection = encrypted.NetConn()
	}
	switch own := connection.(type) {
	case *net.TCPConn:
		return closedOrForgotten(own)
	case *net.UnixConn:
		return closedOrForgotten(own)
	}
	return nil
}

// Go closes a connection that the app has forgotten, but only when nobody else holds it either. Many apps count on that
// without knowing it.
func closedOrForgotten[C any, P interface {
	*C
	syscall.Conn
}](connection P) (isClosed func() bool) {
	watched := weak.Make((*C)(connection))
	return func() bool {
		open := watched.Value()
		if open == nil {
			return true
		}
		raw, err := P(open).SyscallConn()
		// Go refuses to give one that the app has closed. Nothing is done with it here.
		return err != nil || raw.Control(func(uintptr) {}) != nil
	}
}

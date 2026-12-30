//go:build unix

package core

import (
	"bytes"
	"os"
	"strconv"
	"syscall"
	"time"
)

// Memory of the process that is not swapped out. Only Linux says so without a call to C.
func residentMemory() float64 {
	if file, err := os.ReadFile("/proc/self/statm"); err == nil {
		if fields := bytes.Fields(file); len(fields) > 1 {
			if pages, err := strconv.ParseFloat(string(fields[1]), 64); err == nil {
				return pages * float64(os.Getpagesize())
			}
		}
	}
	return goMemory()
}

func processorTime() time.Duration {
	var usage syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &usage); err != nil {
		return 0
	}
	return time.Duration(usage.Utime.Nano() + usage.Stime.Nano())
}

// Go ends an app that writes to a terminal which is gone, unless the write goes past the package `os`.
// The app itself may never write there.
func writeToTerminal(text []byte) {
	terminal, err := os.Stderr.SyscallConn()
	if err != nil {
		return
	}
	_ = terminal.Write(func(file uintptr) (done bool) {
		_, err := syscall.Write(int(file), text)
		return err != syscall.EAGAIN
	})
}

// Everyone on the machine can put a file into the folder for temporary ones
func isOurs(file os.FileInfo) bool {
	about, isKnown := file.Sys().(*syscall.Stat_t)
	return isKnown && int(about.Uid) == os.Geteuid()
}

func isRunning(process int) bool {
	found, err := os.FindProcess(process)
	return err == nil && found.Signal(syscall.Signal(0)) == nil
}

//go:build !unix

package core

import (
	"os"
	"runtime/metrics"
	"time"
)

func residentMemory() float64 { return goMemory() }

// What the Go runtime counts, which is close enough on a machine for development
func processorTime() time.Duration {
	sample := []metrics.Sample{{Name: "/cpu/classes/total:cpu-seconds"}, {Name: "/cpu/classes/idle:cpu-seconds"}}
	metrics.Read(sample)
	return time.Duration((sample[0].Value.Float64() - sample[1].Value.Float64()) * float64(time.Second))
}

func writeToTerminal(text []byte) { _, _ = os.Stderr.Write(text) }

func isOurs(os.FileInfo) bool { return true }

func isRunning(process int) bool {
	_, err := os.FindProcess(process)
	return err == nil
}

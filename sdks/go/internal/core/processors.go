package core

import (
	"io/fs"
	"math"
	"os"
	"path"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// The share of the processors that the app can use, since the last time it was asked
func processorShare() func() float64 {
	used, at := processorTime(), time.Now()
	return func() float64 {
		nowUsed, now := processorTime(), time.Now()
		share := (nowUsed - used).Seconds() / now.Sub(at).Seconds() / float64(usableProcessors(runtime.NumCPU(), os.DirFS("/")))
		used, at = nowUsed, now
		return min(share, 1)
	}
}

// A container with one processor is at its limit when it uses all of that one, on a machine of any size.
// `GOMAXPROCS` knows the limit too, but is at least 2, and an app can set it. Part of a processor counts as a whole one, as in .NET and Java.
func usableProcessors(ofMachine int, system fs.FS) int {
	return max(min(ofMachine, int(math.Ceil(min(processorLimit(system), float64(ofMachine))))), 1)
}

// Linux limits groups of processes inside of each other, and the lowest limit counts
func processorLimit(system fs.FS) float64 {
	limit := math.Inf(1)
	groups, _ := fs.ReadFile(system, "proc/self/cgroup")
	for line := range strings.Lines(string(groups)) {
		// Such as `0::/system.slice/shop.service`, or `4:cpu,cpuacct:/docker/e50c` in the first version
		parts := strings.SplitN(strings.TrimSpace(line), ":", 3)
		if len(parts) < 3 {
			continue
		}
		folder, read := "sys/fs/cgroup", limitOfGroup
		if parts[0] != "0" {
			if !strings.Contains(","+parts[1]+",", ",cpu,") {
				continue
			}
			folder, read = "sys/fs/cgroup/cpu", limitOfOldGroup
		}
		// A container sees its own group as the highest one, and may still have the name that the machine gave it
		for group := path.Clean("/" + parts[2]); ; group = path.Dir(group) {
			limit = min(limit, read(system, path.Join(folder, group)))
			if group == "/" {
				break
			}
		}
	}
	return limit
}

// The time in which the processors may work for the group, and how often it gets that, as in `50000 100000`
func limitOfGroup(system fs.FS, folder string) float64 {
	text, _ := fs.ReadFile(system, path.Join(folder, "cpu.max"))
	time, period, _ := strings.Cut(strings.TrimSpace(string(text)), " ")
	return processorsFor(time, period)
}

func limitOfOldGroup(system fs.FS, folder string) float64 {
	time, _ := fs.ReadFile(system, path.Join(folder, "cpu.cfs_quota_us"))
	period, _ := fs.ReadFile(system, path.Join(folder, "cpu.cfs_period_us"))
	return processorsFor(strings.TrimSpace(string(time)), strings.TrimSpace(string(period)))
}

// Without a limit, the time is `max`, or -1 in the first version
func processorsFor(time, period string) float64 {
	allowed, err := strconv.ParseFloat(time, 64)
	each, wrong := strconv.ParseFloat(period, 64)
	if err != nil || wrong != nil || allowed <= 0 || each <= 0 {
		return math.Inf(1)
	}
	return allowed / each
}

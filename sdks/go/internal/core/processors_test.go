package core

import (
	"testing"
	"testing/fstest"
)

func TestTheProcessorsOfAnAppAreThoseThatItsContainerMayUse(t *testing.T) {
	for what, example := range map[string]struct {
		files map[string]string
		want  int
	}{
		"no limit":                 {map[string]string{"proc/self/cgroup": "0::/\n", "sys/fs/cgroup/cpu.max": "max 100000\n"}, 8},
		"not Linux":                {nil, 8},
		"a container with 2":       {map[string]string{"proc/self/cgroup": "0::/\n", "sys/fs/cgroup/cpu.max": "200000 100000\n"}, 2},
		"a container with half of": {map[string]string{"proc/self/cgroup": "0::/\n", "sys/fs/cgroup/cpu.max": "50000 100000\n"}, 1},
		"more than the machine":    {map[string]string{"proc/self/cgroup": "0::/\n", "sys/fs/cgroup/cpu.max": "1600000 100000\n"}, 8},
		"a service in a slice": {map[string]string{
			"proc/self/cgroup": "0::/shop.slice/orders.service\n",
			"sys/fs/cgroup/shop.slice/orders.service/cpu.max": "max 100000\n",
			"sys/fs/cgroup/shop.slice/cpu.max":                "300000 100000\n",
		}, 3},
		"the first version": {map[string]string{
			"proc/self/cgroup":                    "4:memory:/docker/e50c\n1:cpu,cpuacct:/docker/e50c\n0::/docker/e50c\n",
			"sys/fs/cgroup/cpu/cpu.cfs_quota_us":  "100000\n",
			"sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000\n",
		}, 1},
		"the first version without a limit": {map[string]string{
			"proc/self/cgroup":                    "1:cpu:/\n",
			"sys/fs/cgroup/cpu/cpu.cfs_quota_us":  "-1\n",
			"sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000\n",
		}, 8},
	} {
		system := fstest.MapFS{}
		for name, text := range example.files {
			system[name] = &fstest.MapFile{Data: []byte(text)}
		}
		if found := usableProcessors(8, system); found != example.want {
			t.Errorf("%s: %d processors, not %d", what, found, example.want)
		}
	}
}

//go:build unix

package vittas_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/khonlabs/vittas-poc/sdks/go/internal/testkit"
)

func TestATerminalThatIsGoneDoesNotEndTheApp(t *testing.T) {
	for _, isFull := range []bool{false, true} {
		read, write, err := os.Pipe()
		if err != nil {
			t.Fatal(err)
		}
		defer read.Close()
		defer write.Close()
		if isFull {
			_ = write.SetWriteDeadline(time.Now().Add(200 * time.Millisecond))
			_, _ = write.Write(make([]byte, 1<<20))
		} else {
			_ = read.Close()
		}
		surviving(t, "has nobody who reads its terminal", func(command *exec.Cmd) {
			command.Stderr = write
			command.Env = append(command.Env, "OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:1")
		})
	}
}

func TestWhatOthersPutIntoTheTemporaryFolderIsLeftAlone(t *testing.T) {
	folder := t.TempDir()
	start := func() {
		surviving(t, "has an error inside of itself", func(command *exec.Cmd) { command.Env = append(command.Env, "TMPDIR="+folder) })
	}
	start()
	files, _ := filepath.Glob(filepath.Join(folder, "vittas-*"))
	testkit.Equal(t, len(files), 1)
	name := files[0][:strings.LastIndex(files[0], "-")]
	if err := syscall.Mkfifo(name+"-999999998", 0o666); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/dev/zero", name+"-999999999"); err != nil {
		t.Fatal(err)
	}
	start()
}

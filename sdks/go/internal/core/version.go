package core

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"regexp"
	"runtime/debug"
	"strings"
)

// Where a host tells the app which commit it runs
var commitVariables = []string{
	"SOURCE_COMMIT", // Coolify
	"RAILWAY_GIT_COMMIT_SHA",
	"RENDER_GIT_COMMIT",
	"HEROKU_BUILD_COMMIT",
	"HEROKU_SLUG_COMMIT",
}

// A host may also say something like `HEAD`, which is the same after every deploy
var commit = regexp.MustCompile(`(?i)^[\da-f]{7,64}$`)

// As long as GitHub and `git log --oneline` show it
const short = 7

// What this deploy runs: the commit, or an ID made from the executable when there is no commit to find
func deployedVersion(env environment, environment string) string {
	for _, name := range commitVariables {
		if value := env[name]; commit.MatchString(value) {
			return value[:short]
		}
	}
	// Every change on a developer's machine would look like a deploy
	if !isDeployed(environment) {
		return ""
	}
	if built := builtFrom(); built != "" {
		return built[:short]
	}
	if hash := executableHash(); hash != "" {
		return "build " + hash[:short]
	}
	return ""
}

func isDeployed(environment string) bool {
	switch strings.ToLower(environment) {
	case "production", "prod":
		return true
	case "development", "dev", "local", "test":
		return false
	}
	return exists("/.dockerenv") || exists("/run/.containerenv")
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// `go build` writes the commit into the executable when the folder is a git checkout.
// With changes that are not committed yet, the commit does not say what runs.
func builtFrom() string {
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return ""
	}
	var revision string
	for _, setting := range info.Settings {
		switch {
		case setting.Key == "vcs.modified" && setting.Value == "true":
			return ""
		case setting.Key == "vcs.revision" && commit.MatchString(setting.Value):
			revision = setting.Value
		}
	}
	return revision
}

// The same code gives the same executable, on every machine
func executableHash() string {
	path, err := os.Executable()
	if err != nil {
		return ""
	}
	file, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return ""
	}
	return hex.EncodeToString(hash.Sum(nil))
}

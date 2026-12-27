// Package clean takes values out of text before it leaves the app, and keeps the shape of the text.
package clean

import (
	"regexp"
)

// Hidden stands in place of a value that nobody else may read.
const Hidden = "[Redacted]"

// Names of things that nobody else may read, whatever comes before or after them, such as DB_PASSWORD or x-api-key
const secret = `(?:pass(?:word|wd|phrase)|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential)`

var (
	secretName = regexp.MustCompile(`(?i)` + secret)
	// `password: 'x'`, `"apiKey":"x"`, `token=x` and `Authorization: Bearer x`
	secretInText = regexp.MustCompile(
		`(?i)\b([\w-]*` + secret + `[\w-]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:Bearer|Basic)\s+\S+|[^\s,;&)}\]]+)`)
	// `tokens: 512` counts something
	count = regexp.MustCompile(`(?i)tokens["']?\s*[:=]\s*\d+$`)
	// The password in an address, such as `postgres://user:password@db`
	passwordInURL = regexp.MustCompile(`(\w+://[^\s:/@]*:)[^\s/@]+@`)
)

// Secrets hides what is named like a secret in text that people wrote to a log for themselves. It cannot know about the rest.
func Secrets(text string) string {
	text = passwordInURL.ReplaceAllString(text, "${1}"+Hidden+"@")
	return secretInText.ReplaceAllStringFunc(text, func(found string) string {
		if count.MatchString(found) {
			return found
		}
		return secretInText.ReplaceAllString(found, "${1}"+Hidden)
	})
}

// IsSecret says whether a value with this name must not be sent.
func IsSecret(name string) bool { return secretName.MatchString(name) }

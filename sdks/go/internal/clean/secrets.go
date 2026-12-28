// Package clean takes values out of text before it leaves the app, and keeps the shape of the text.
package clean

import (
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

// Hidden stands in place of a value that nobody else may read.
const Hidden = "[Redacted]"

// What the names of things that nobody else may read have in them, such as DB_PASSWORD or x-api-key
var secretWords = []string{
	"password", "passwd", "passphrase", "pwd", "secret", "token", "authorization", "cookie", "credential",
	"apikey", "api-key", "api_key", "privatekey", "private-key", "private_key",
}

var (
	// The name of a secret and what is between it and its value, as in `password: `, `"apiKey":`, `\"apiKey\":`, `token=` and `'token' => `
	secretInText = regexp.MustCompile(
		`(?i)(` + strings.Join(secretWords, "|") + `)([\w-]*)\\*["']?\s*(=>|[:=])\s*`)
	// `x` and `Bearer x`
	plainValue = regexp.MustCompile(`^(?i:(?:Bearer|Basic)\s+)?[^\s,;&)}\]]*`)
	// Who asks, as in `postgres://user:password@db` and `https://token@github.com`. The password can have an @ as well.
	userInURL = regexp.MustCompile(`://([^\s:/@"'<>]*:)?[^\s/"'<>]*@`)
)

// Secrets hides what is named like a secret in text that people wrote to a log for themselves. It cannot know about the rest.
// The text gets no longer than the limit.
func Secrets(text string, limit int) string {
	// Reading all of a very long text would hold up the app. Twice the limit, so that no secret is cut in half.
	return cut(hideSecrets(cut(text, 2*limit)), limit)
}

// A copy, because a part of a text keeps all of it in memory
func cut(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	for limit > 0 && !utf8.RuneStart(text[limit]) {
		limit--
	}
	return strings.Clone(text[:limit])
}

func hideSecrets(text string) string {
	text = userInURL.ReplaceAllString(text, "://${1}"+Hidden+"@")
	// Most texts have none of the words, and looking for those is many times faster than the pattern
	if !IsSecret(text) {
		return text
	}
	var hidden strings.Builder
	at := 0
	for _, found := range secretInText.FindAllStringSubmatchIndex(text, -1) {
		// It is a part of the value before it
		if found[0] < at {
			continue
		}
		start, word, name, sign := found[1], text[found[2]:found[3]], text[found[2]:found[5]], text[found[6]:found[7]]
		isHeader := sign == ":" && (strings.EqualFold(word, "authorization") || strings.EqualFold(word, "cookie"))
		value := text[start : start+lengthOfValue(text[start:], isHeader)]
		hidden.WriteString(text[at:start])
		at = start + len(value)
		// `max_tokens: 512` counts something
		isCount := strings.EqualFold(name, "tokens") && strings.Trim(value, "0123456789") == ""
		if value != "" && !isCount {
			value = Hidden
		}
		hidden.WriteString(value)
	}
	hidden.WriteString(text[at:])
	return hidden.String()
}

// IsSecret says whether a value with this name must not be sent.
func IsSecret(name string) bool {
	name = strings.ToLower(name)
	return slices.ContainsFunc(secretWords, func(word string) bool { return strings.Contains(name, word) })
}

// How much of the text belongs to the value that it starts with. A value without an end was cut, so it goes on to the end of the text.
func lengthOfValue(text string, isHeader bool) int {
	escapes := len(text) - len(strings.TrimLeft(text, `\`))
	switch {
	case text == "":
		return 0
	case escapes < len(text) && isQuote(text[escapes]):
		return escapes + lengthOfQuoted(text[escapes:], escapes)
	case text[0] == '[', text[0] == '{':
		return lengthOfBrackets(text)
	case isHeader:
		// These have spaces in them, as in `Cookie: theme=dark; sid=1`
		line, _, _ := strings.Cut(text, "\n")
		return len(line)
	default:
		return len(plainValue.FindString(text))
	}
}

func isQuote(letter byte) bool { return letter == '"' || letter == '\'' }

// JSON inside of other text has backslashes in front of its quotes, as in `\"x\"`. A quote with more of them is a part of the value.
func lengthOfQuoted(text string, escapes int) int {
	backslashes := 0
	for at := 1; at < len(text); at++ {
		switch text[at] {
		case '\\':
			backslashes++
			continue
		case text[0]:
			if backslashes == escapes || escapes == 0 && backslashes%2 == 0 {
				return at + 1
			}
		}
		backslashes = 0
	}
	return len(text)
}

func lengthOfBrackets(text string) int {
	depth, backslashes := 0, 0
	for at := 0; at < len(text); at++ {
		switch letter := text[at]; {
		case letter == '\\':
			backslashes++
			continue
		case isQuote(letter):
			at += lengthOfQuoted(text[at:], backslashes) - 1
		case letter == '[', letter == '{':
			depth++
		case letter == ']', letter == '}':
			depth--
			if depth == 0 {
				return at + 1
			}
		}
		backslashes = 0
	}
	return len(text)
}

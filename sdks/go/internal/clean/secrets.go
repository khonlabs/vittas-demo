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
	"accesskey", "access-key", "access_key", "accountkey", "account-key", "account_key",
}

var (
	// The name of a secret and what is between it and its value, as in `password: `, `"apiKey":`, `\"apiKey\":`, `token=`,
	// `'token' => ` and `[token] => `
	secretInText = regexp.MustCompile(
		`(?i)(` + strings.Join(secretWords, "|") + `)([\w-]*)\\*["']?\]?\s*(=>|[:=])\s*`)
	// `x` and `Bearer x`
	plainValue = regexp.MustCompile(`^(?i:(?:Bearer|Basic)\s+)?[^\s,;&)}\]]*`)
	// Who asks, as in `postgres://user:password@db` and `https://token@github.com`. The password can have an @ or a /
	// as well, and a number in front of a / is a port.
	userInURL = regexp.MustCompile(`://(?:([^\s:/@"'<>]*:)?[^\s/"'<>]*|([^\s:/@"'<>]*:)\d*[^\s\d/"'<>][^\s"'<>]{0,200})@`)
	// A signed or an encrypted token says who someone is, whatever it is called. The first part is always JSON.
	webToken = regexp.MustCompile(`(^|[^\w-])eyJ[\w-]{12,}\.[\w-]*\.[\w-]*(?:\.[\w-]+){0,2}`)
	// In a connection string, the text in front of the name of a value, and what comes after the value
	partOfConnectionString = regexp.MustCompile(`^(?:[^;\n":]|:[^ ;\n"])*`)
	afterValue             = regexp.MustCompile(`;\s?[\w ]*$`)
	nextName               = regexp.MustCompile(`^;\s?\w[\w ]{0,40}=`)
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
	text = hideNamed(userInURL.ReplaceAllString(text, "://${1}${2}"+Hidden+"@"))
	if strings.Contains(text, "eyJ") {
		text = webToken.ReplaceAllString(text, "${1}"+Hidden)
	}
	return text
}

func hideNamed(text string) string {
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
		if gap := text[found[7]:start]; strings.Contains(gap, "\n") && !strings.ContainsAny(text[start:min(start+1, len(text))], "[{\"'\\") {
			// In YAML, a name with nothing behind it has other names in the lines below
			continue
		}
		length, isFound := 0, false
		if sign == "=" {
			length, isFound = lengthInConnectionString(text[:found[2]], text[start:])
		}
		if !isFound {
			length = lengthOfValue(text[start:], isHeader)
		}
		value := text[start : start+length]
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

// In a connection string such as `Server=db;Password=a b, c;Database=shop`, a value goes on to the next semicolon, and the
// last one to the end of the line. What has a colon and a space in it is a sentence.
func lengthInConnectionString(before, text string) (int, bool) {
	if first := strings.TrimLeft(text, `\`); first != "" && isQuote(first[0]) {
		return 0, false
	}
	// Only what is near, or a long text would be read again for each name in it
	end := partOfConnectionString.FindStringIndex(text[:min(len(text), 300)])[1]
	if nextName.MatchString(text[end:min(len(text), end+50)]) {
		return end, true
	}
	if !afterValue.MatchString(before[max(0, len(before)-40):]) {
		return 0, false
	}
	end = partOfConnectionString.FindStringIndex(text)[1]
	return end, end == len(text) || text[end] != ':'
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

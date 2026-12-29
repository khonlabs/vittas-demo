package clean

import (
	"net/url"
	"regexp"
	"strings"
)

// MaxMessage is how long a line of a log and the text of an error can be. Longer ones are a payload that someone printed whole.
const MaxMessage = 8_192

var urlInText = regexp.MustCompile(`\bhttps?://[^\s"'<>]+`)

// Message hides what must not leave the app in the text of an error: values that a database repeats, the ids and queries
// of addresses, which the errors of `net/http` have in them, and secrets.
func Message(text string) string {
	text = withoutRow(cut(text, 2*MaxMessage))
	text = urlInText.ReplaceAllStringFunc(text, func(found string) string {
		trimmed := strings.TrimRight(found, ".,:;)")
		address, err := url.Parse(trimmed)
		if err != nil {
			return Hidden
		}
		return URL(address).URL + found[len(trimmed):]
	})
	return Secrets(text, MaxMessage)
}

// Where a database starts to show the row or its statement, or a library what it sent, as in `Detail: Key (email)=(ada@example.com) already exists.`
var rowInText = regexp.MustCompile(`(?i)\n[ \t]*\[?(?:detail|where|params|parameters):` +
	// H2 and ClickHouse
	`|; SQL statement:\n|[:.] In scope |: while executing '?function `)

// How databases say that they do not accept a value. The value goes to the last quote, because it can have quotes itself,
// and to the end of the text when that was cut.
var refusals = []struct {
	pattern *regexp.Regexp
	shape   string
}{
	// What Go says about text that is no number or time, also with quotes in it
	{regexp.MustCompile(`(\b(?:parsing(?: time)?|extra text:|invalid duration|unknown unit|in duration) )"(?:[^"\\]|\\.)*(?:"|$)`), `$1"?"`},
	{regexp.MustCompile(`(\bcannot parse )"(?:[^"\\]|\\.)*"( as ")`), `$1"?"$2`},
	{regexp.MustCompile(`((?:^|: )parse )"(?:[^"\\]|\\.)*"(: )`), `$1"?"$2`},
	{regexp.MustCompile(`(\bunknown (?:field|object member name) )"(?:[^"\\]|\\.)*(?:"|$)`), `$1"?"`},
	{regexp.MustCompile(`(\bParse(?:Addr|AddrPort|Prefix)\()"(?:[^"\\]|\\.)*"(\))`), `$1"?"$2`},
	{regexp.MustCompile(`(?s)(\bunknown time zone ).*`), `$1?`},
	// github.com/shopspring/decimal and github.com/google/uuid
	{regexp.MustCompile(`(?s)(\bcan't convert ).*( to decimal\b)`), `$1?$2`},
	{regexp.MustCompile(`(\binvalid urn prefix: )"(?:[^"\\]|\\.)*(?:"|$)`), `$1"?"`},
	{regexp.MustCompile(`(cannot unmarshal number )\S+`), `$1?`},
	// What `database/sql` says about a value of a row, and Go about other text
	{regexp.MustCompile(`(converting driver\.Value type \S+ )\("(?:[^"\\]|\\.)*(?:"\)|$)`), `$1("?")`},
	{regexp.MustCompile(`(trying to unmarshal )"(?:[^"\\]|\\.)*(?:"|$)`), `$1"?"`},
	{regexp.MustCompile(`(\bParse(?:Addr|AddrPort|Prefix))\("(?:[^"\\]|\\.)*(?:"\)|$)`), `$1("?")`},
	{regexp.MustCompile(`(\(at )"(?:[^"\\]|\\.)*(?:"\)|$)`), `$1"?")`},
	{regexp.MustCompile(`(invalid CIDR address: )\S+`), `$1?`},
	// Sonic, jsoniter and goccy/go-yaml show a piece of the body
	{regexp.MustCompile(`(?s)( ?"?at index \d+: [^\n\\]*)(?:\\n\\n|\n\n).*`), `$1`},
	{regexp.MustCompile(`(?s)(error found in #\d+ byte of ).*`), `$1?`},
	{regexp.MustCompile(`(?s)\n>? *\d+ \| .*`), ``},
	// PostgreSQL
	{regexp.MustCompile(`(?s)(invalid input (?:syntax|value) for [^:"]*: )"(?:.*"|.*)`), `$1"?"`},
	{regexp.MustCompile(`(?s)(malformed \w+ literal: |in tsquery: |out of range: )"(?:.*"|.*)`), `$1"?"`},
	{regexp.MustCompile(`"[^"]*"( is out of range for type)`), `"?"$1`},
	// MySQL and MariaDB
	{regexp.MustCompile(`(?s)(Duplicate entry )'(?:.*'( for key)|.*)`), `$1'?'$2`},
	{regexp.MustCompile(`(?s)([Ii]ncorrect \w+ value: )'(?:.*'( for )|.*'|.*)`), `$1'?'$2`},
	{regexp.MustCompile(`(?s)(syntax to use near )'(?:.*'( at line )|.*)`), `$1'?'$2`},
	// SQL Server
	{regexp.MustCompile(`(?s)(duplicate key value is )\((?:.*\)|.*)`), `$1(?)`},
	{regexp.MustCompile(`(?s)(converting the \w+ value )'(?:.*'( to data type)|.*)`), `$1'?'$2`},
	// MongoDB
	{regexp.MustCompile(`(?s)(dup key: )\{(?:.*\}|.*)`), `$1{?}`},
	// H2
	{regexp.MustCompile(`(?s)((?:error converting|for column "[^\n]*?":|Cannot parse "[^"\n]*" constant) )"(?:.*"|.*)`), `$1"?"`},
	{regexp.MustCompile(`(?s)(key violation: "[^\n]*?\( /\* )(?:.*\)"|.*)`), `$1?)"`},
	// ClickHouse
	{regexp.MustCompile(`(?s)((?:Cannot (?:parse|convert) string|Unknown element) )'(?:.*' |.*)`), `$1'?' `},
	{regexp.MustCompile(`(?s)(\(parsed just )'(?:.*'\)|.*)`), `$1'?')`},
	{regexp.MustCompile(`(\bValue ).*( cannot be parsed as )`), `$1?$2`},
	{regexp.MustCompile(`(?s)(Cannot (?:parse uuid|parse date here:|read floating point value here:) )(?:.*(: Cannot parse )|.*)`), `$1?$2`},
}

func withoutRow(text string) string {
	if found := rowInText.FindStringIndex(text); found != nil {
		text = strings.TrimSpace(text[:found[0]])
	}
	for _, refusal := range refusals {
		text = refusal.pattern.ReplaceAllString(text, refusal.shape)
	}
	return text
}

package clean

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
)

// MaxMessage is how long a line of a log and the text of an error can be. Longer ones are a payload that someone printed whole.
const MaxMessage = 8_192

// Such as the person who a mail server does not know. No error needs it to be understood.
var (
	emailInText = regexp.MustCompile(`[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+`)
	// What has a version behind the @ is a package, such as `github.com/acme/shop@v1.10.0`
	version = regexp.MustCompile(`@v?\d+\.\d`)
)

var urlInText = regexp.MustCompile(`\bhttps?://[^\s"'<>]+`)

// Message hides what must not leave the app in the text of an error: values that a database repeats, the ids and queries
// of addresses, which the errors of `net/http` have in them, secrets and emails.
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
	// Secrets come first, because the end of `user:password@db.example.com` looks like an email
	text = Secrets(text, 2*MaxMessage)
	if strings.Contains(text, "@") {
		text = emailInText.ReplaceAllStringFunc(text, func(found string) string {
			if version.MatchString(found) {
				return found
			}
			return "?"
		})
	}
	return cut(text, MaxMessage)
}

// Where a database starts to show the row or its statement, or a library what it sent, as in `Detail: Key (email)=(ada@example.com) already exists.`
var rowInText = regexp.MustCompile(`(?i)\n[ \t]*\[?(?:detail|where|params|parameters):` +
	// H2 and ClickHouse
	`|; SQL statement:\n|[:.] In scope |: while executing '?function `)

// How databases say that they do not accept a value. The value goes to the last quote, because it can have quotes itself,
// and to the end of the text when that was cut.
//
// Looking for all of them takes much longer than everything else that is done with an error, so `hints` come first.
// The text has one of them, without capital letters, wherever the pattern fits.
var refusals = []struct {
	hints   []string
	pattern *regexp.Regexp
	shape   string
}{
	// What Go says about text that is no number or time, also with quotes in it
	{[]string{"parsing", "extra text:", "invalid duration", "unknown unit", "in duration"}, regexp.MustCompile(`(\b(?:parsing(?: time)?|extra text:|invalid duration|unknown unit|in duration) )"(?:[^"\\]|\\.)*(?:"|$)`), `$1"?"`},
	{[]string{"cannot parse \""}, regexp.MustCompile(`(\bcannot parse )"(?:[^"\\]|\\.)*"( as ")`), `$1"?"$2`},
	{[]string{"parse \""}, regexp.MustCompile(`((?:^|: )parse )"(?:[^"\\]|\\.)*"(: )`), `$1"?"$2`},
	{[]string{"unknown field", "unknown object member"}, regexp.MustCompile(`(\bunknown (?:field|object member name) )"(?:[^"\\]|\\.)*(?:"|$)`), `$1"?"`},
	{[]string{"parseaddr", "parseprefix"}, regexp.MustCompile(`(\bParse(?:Addr|AddrPort|Prefix)\()"(?:[^"\\]|\\.)*"(\))`), `$1"?"$2`},
	{[]string{"unknown time zone"}, regexp.MustCompile(`(?s)(\bunknown time zone ).*`), `$1?`},
	// github.com/shopspring/decimal and github.com/google/uuid
	{[]string{"can't convert"}, regexp.MustCompile(`(?s)(\bcan't convert ).*( to decimal\b)`), `$1?$2`},
	{[]string{"invalid urn prefix"}, regexp.MustCompile(`(\binvalid urn prefix: )"(?:[^"\\]|\\.)*(?:"|$)`), `$1"?"`},
	{[]string{"cannot unmarshal number"}, regexp.MustCompile(`(cannot unmarshal number )\S+`), `$1?`},
	// What `database/sql` says about a value of a row, and Go about other text
	{[]string{"converting driver.value"}, regexp.MustCompile(`(converting driver\.Value type \S+ )\("(?:[^"\\]|\\.)*(?:"\)|$)`), `$1("?")`},
	{[]string{"trying to unmarshal"}, regexp.MustCompile(`(trying to unmarshal )"(?:[^"\\]|\\.)*(?:"|$)`), `$1"?"`},
	{[]string{"parseaddr", "parseprefix"}, regexp.MustCompile(`(\bParse(?:Addr|AddrPort|Prefix))\("(?:[^"\\]|\\.)*(?:"\)|$)`), `$1("?")`},
	{[]string{"(at \""}, regexp.MustCompile(`(\(at )"(?:[^"\\]|\\.)*(?:"\)|$)`), `$1"?")`},
	{[]string{"invalid cidr"}, regexp.MustCompile(`(invalid CIDR address: )\S+`), `$1?`},
	// Sonic, jsoniter and goccy/go-yaml show a piece of the body
	{[]string{"at index "}, regexp.MustCompile(`(?s)( ?"?at index \d+: [^\n\\]*)(?:\\n\\n|\n\n).*`), `$1`},
	{[]string{"error found in #"}, regexp.MustCompile(`(?s)(error found in #\d+ byte of ).*`), `$1?`},
	{[]string{" | "}, regexp.MustCompile(`(?s)\n>? *\d+ \| .*`), ``},
	// PostgreSQL
	{[]string{"invalid input "}, regexp.MustCompile(`(?s)(invalid input (?:syntax|value) for [^:"]*: )"(?:.*"|.*)`), `$1"?"`},
	{[]string{")=("}, regexp.MustCompile(`(?s)(\bKey \([^\n]*?\)=)\((?:.*\)|.*)`), `$1(?)`},
	{[]string{"malformed ", "in tsquery: ", "out of range: "}, regexp.MustCompile(`(?s)(malformed \w+ literal: |in tsquery: |out of range: )"(?:.*"|.*)`), `$1"?"`},
	{[]string{"is out of range for type"}, regexp.MustCompile(`"[^"]*"( is out of range for type)`), `"?"$1`},
	// MySQL and MariaDB
	{[]string{"duplicate entry "}, regexp.MustCompile(`(?s)(Duplicate entry )'(?:.*'( for key)|.*)`), `$1'?'$2`},
	{[]string{"incorrect "}, regexp.MustCompile(`(?s)([Ii]ncorrect \w+ value: )'(?:.*'( for )|.*'|.*)`), `$1'?'$2`},
	{[]string{"syntax to use near "}, regexp.MustCompile(`(?s)(syntax to use near )'(?:.*'( at line )|.*)`), `$1'?'$2`},
	// SQL Server
	{[]string{"duplicate key value is "}, regexp.MustCompile(`(?s)(duplicate key value is )\((?:.*\)|.*)`), `$1(?)`},
	{[]string{"converting the "}, regexp.MustCompile(`(?s)(converting the \w+ value )'(?:.*'( to data type)|.*)`), `$1'?'$2`},
	// MongoDB
	{[]string{"dup key: "}, regexp.MustCompile(`(?s)(dup key: )\{(?:.*\}|.*)`), `$1{?}`},
	// H2
	{[]string{"error converting", "for column \"", "cannot parse \""}, regexp.MustCompile(`(?s)((?:error converting|for column "[^\n]*?":|Cannot parse "[^"\n]*" constant) )"(?:.*"|.*)`), `$1"?"`},
	{[]string{"key violation: "}, regexp.MustCompile(`(?s)(key violation: "[^\n]*?\( /\* )(?:.*\)"|.*)`), `$1?)"`},
	// ClickHouse
	{[]string{"cannot parse string", "cannot convert string", "unknown element"}, regexp.MustCompile(`(?s)((?:Cannot (?:parse|convert) string|Unknown element) )'(?:.*' |.*)`), `$1'?' `},
	{[]string{"(parsed just "}, regexp.MustCompile(`(?s)(\(parsed just )'(?:.*'\)|.*)`), `$1'?')`},
	{[]string{"cannot be parsed as"}, regexp.MustCompile(`(\bValue ).*( cannot be parsed as )`), `$1?$2`},
	{[]string{"cannot parse uuid", "cannot parse date here", "cannot read floating point value here"}, regexp.MustCompile(`(?s)(Cannot (?:parse uuid|parse date here:|read floating point value here:) )(?:.*(: Cannot parse )|.*)`), `$1?$2`},
}

var rowHints = []string{"\n", "; sql statement:", " in scope ", ": while executing "}

func hasAny(text string, hints []string) bool {
	return slices.ContainsFunc(hints, func(hint string) bool { return strings.Contains(text, hint) })
}

func withoutRow(text string) string {
	small := strings.ToLower(text)
	if hasAny(small, rowHints) {
		if found := rowInText.FindStringIndex(text); found != nil {
			text = strings.TrimSpace(text[:found[0]])
		}
	}
	for _, refusal := range refusals {
		if hasAny(small, refusal.hints) {
			text = refusal.pattern.ReplaceAllString(text, refusal.shape)
		}
	}
	return text
}

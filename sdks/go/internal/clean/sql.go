package clean

import (
	"regexp"
	"strings"
)

// Longer text is an insert of many rows, or has a file in it. The rest would only cost time, and is not kept anyway.
const maxSQL = 16_384

// SQL replaces every value in a query with `?`, leaving only its shape.
// Comments are removed because apps often put data in them.
func SQL(query, system string) string {
	if len(query) > maxSQL {
		query = query[:maxSQL]
	}
	reader := sqlReader{text: query, isMySQL: system == "mysql"}
	return reader.read()
}

// Reads once from left to right, so quotes inside text are not misread
type sqlReader struct {
	text    string
	isMySQL bool
	at      int
	shape   strings.Builder
	// The last thing written was a space, or nothing was written yet
	spaced bool
}

func (r *sqlReader) read() string {
	r.spaced = true
	for r.at < len(r.text) {
		start := r.at
		switch {
		case r.skipSpace(), r.skipComment():
			r.space()
		case r.skipValue():
			r.write("?")
		case r.skipName():
			r.write(r.text[start:r.at])
		default:
			r.at++
			r.write(r.text[start:r.at])
		}
	}
	return strings.TrimSuffix(r.shape.String(), " ")
}

func (r *sqlReader) write(text string) {
	r.shape.WriteString(text)
	r.spaced = false
}

func (r *sqlReader) space() {
	if !r.spaced {
		r.shape.WriteByte(' ')
	}
	r.spaced = true
}

func (r *sqlReader) rest() string { return r.text[r.at:] }

func (r *sqlReader) skipSpace() bool {
	trimmed := strings.TrimLeft(r.rest(), " \t\r\n\f\v")
	found := len(trimmed) < len(r.rest())
	r.at = len(r.text) - len(trimmed)
	return found
}

func (r *sqlReader) skipComment() bool {
	rest := r.rest()
	switch {
	case strings.HasPrefix(rest, "--"), r.isMySQL && rest[0] == '#':
		r.skipPast("\n")
	case strings.HasPrefix(rest, "/*"):
		r.at += 2
		r.skipPast("*/")
	default:
		return false
	}
	return true
}

// Goes to the end when there is no such text, because the query was cut or mistyped
func (r *sqlReader) skipPast(end string) {
	if index := strings.Index(r.rest(), end); index >= 0 {
		r.at += index + len(end)
	} else {
		r.at = len(r.text)
	}
}

var (
	number     = regexp.MustCompile(`(?i)^(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)`)
	dollarTag  = regexp.MustCompile(`^\$\w*\$`)
	name       = regexp.MustCompile(`^(?:[\w\x80-\x{10FFFF}]+|[$?:@]\w+)`)
	escapeText = regexp.MustCompile(`(?i)^e'`)
)

func (r *sqlReader) skipValue() bool {
	rest := r.rest()
	switch first := rest[0]; {
	case first == '\'':
		r.skipQuoted('\'', r.isMySQL)
	case first == '"' && r.isMySQL:
		r.skipQuoted('"', true)
	case !r.isMySQL && escapeText.MatchString(rest):
		r.at++
		r.skipQuoted('\'', true)
	case first >= '0' && first <= '9':
		r.at += len(number.FindString(rest))
	case first == '$' && !r.isMySQL:
		tag := dollarTag.FindString(rest)
		if tag == "" {
			return false
		}
		r.at += len(tag)
		r.skipPast(tag)
	default:
		return false
	}
	return true
}

// A quote inside the text is written twice, which reads the same as two texts next to each other
func (r *sqlReader) skipQuoted(quote byte, escapes bool) {
	for r.at++; r.at < len(r.text); r.at++ {
		switch r.text[r.at] {
		case '\\':
			if escapes {
				r.at++
			}
		case quote:
			if r.at+1 == len(r.text) || r.text[r.at+1] != quote {
				r.at++
				return
			}
			r.at++
		}
	}
	r.at = len(r.text)
}

// Names of columns and positions of parameters, such as `total2`, `"e-mail"` and `$1`
func (r *sqlReader) skipName() bool {
	rest := r.rest()
	if first := rest[0]; first == '"' || first == '`' {
		r.at++
		r.skipPast(string(first))
		return true
	}
	found := name.FindString(rest)
	r.at += len(found)
	return found != ""
}

var (
	operation = regexp.MustCompile(`^\W*(\w+)`)
	// `EXTRACT(HOUR FROM created_at)` uses the word FROM with a column name
	fromInFunction = regexp.MustCompile(`(?i)\b(?:extract|substring|trim|overlay)\s*\([^()]*\)`)
	table          = regexp.MustCompile("(?i)\\b(?:from|into|update|join|table)\\s+(?:only\\s+|if\\s+(?:not\\s+)?exists\\s+)?([\\w.\"`]+)")
	nameQuotes     = strings.NewReplacer(`"`, "", "`", "")
)

// SQLSummary gives the short name of a query, such as `SELECT orders`.
func SQLSummary(query string) string {
	var words []string
	if found := operation.FindStringSubmatch(query); found != nil {
		words = append(words, strings.ToUpper(found[1]))
	}
	if found := table.FindStringSubmatch(fromInFunction.ReplaceAllString(query, "")); found != nil {
		path := strings.Split(nameQuotes.Replace(found[1]), ".")
		words = append(words, path[len(path)-1])
	}
	return strings.Join(words, " ")
}

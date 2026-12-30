package clean

import (
	"regexp"
	"strings"
	"sync"
)

const (
	// Longer text is an insert of many rows, or has a file in it. The rest would only cost time, and is not kept anyway.
	maxSQL = 16_384
	// Many more than an app has, unless it writes values into its queries
	maxQueries = 1_000
)

// Query is what is left of a query without the values and comments in it, because apps often put data into both.
type Query struct {
	// Text has a `?` in place of each value, as in `SELECT total FROM orders WHERE id = ?`
	Text string
	// Summary is its short name, such as `SELECT orders`
	Summary string
}

type original struct{ text, system string }

// Reading a query takes longer than some queries do, and most of them come again and again
var known = struct {
	sync.RWMutex
	queries map[original]Query
}{queries: map[original]Query{}}

// SQL keeps only the shape of a query.
func SQL(text, system string) Query {
	if len(text) > maxSQL {
		// Hardly ever the same twice, and too large to remember
		return readSQL(text[:maxSQL], system)
	}
	known.RLock()
	query, isKnown := known.queries[original{text, system}]
	known.RUnlock()
	if isKnown {
		return query
	}
	query = readSQL(text, system)
	known.Lock()
	defer known.Unlock()
	if len(known.queries) == maxQueries {
		clear(known.queries)
	}
	// The app can use the memory of its text for something else later
	known.queries[original{strings.Clone(text), system}] = query
	return query
}

func readSQL(text, system string) Query {
	isMySQL := system == "mysql" || system == "mariadb"
	reader := sqlReader{text: text, system: system, isMySQL: isMySQL, escapes: isMySQL || system == "clickhouse"}
	shape := reader.read()
	return Query{Text: shape, Summary: summarize(shape)}
}

// Reads once from left to right, so quotes inside text are not misread
type sqlReader struct {
	text    string
	system  string
	isMySQL bool
	// A backslash in front of a quote makes it a part of the text
	escapes bool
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
		r.skipBlockComment()
	default:
		return false
	}
	return true
}

// PostgreSQL, SQL Server and ClickHouse allow a comment inside of another one
func (r *sqlReader) skipBlockComment() {
	nests := r.system == "postgresql" || r.system == "microsoft.sql_server" || r.system == "clickhouse"
	r.at += 2
	for depth := 1; depth > 0 && r.at < len(r.text); {
		switch rest := r.rest(); {
		case strings.HasPrefix(rest, "*/"):
			r.at += 2
			depth--
		case nests && strings.HasPrefix(rest, "/*"):
			r.at += 2
			depth++
		default:
			r.at++
		}
	}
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
	number     = regexp.MustCompile(`(?i)^(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\w*`)
	dollarTag  = regexp.MustCompile(`^\$[\w\x80-\x{10FFFF}]*\$`)
	name       = regexp.MustCompile(`^(?:[\w\x80-\x{10FFFF}]+|[$?:@]\w+)`)
	escapeText = regexp.MustCompile(`(?i)^e'`)
	oracleText = regexp.MustCompile(`(?i)^n?q'[^\s']`)
)

func (r *sqlReader) skipValue() bool {
	rest := r.rest()
	switch first := rest[0]; {
	case first == '\'':
		r.skipQuoted('\'', r.escapes)
	case first == '"' && r.isMySQL:
		r.skipQuoted('"', true)
	case !r.isMySQL && escapeText.MatchString(rest):
		r.at++
		r.skipQuoted('\'', true)
	case r.system == "oracle.db" && oracleText.MatchString(rest):
		// The character after the quote says how the text ends, as in `q'[it's]'`
		end := oracleText.FindString(rest)
		r.at += len(end)
		last := end[len(end)-1:]
		if index := strings.Index("([{<", last); index >= 0 {
			last = ")]}>"[index : index+1]
		}
		r.skipPast(last + "'")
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
	if rest[0] == '[' && r.system == "microsoft.sql_server" {
		// A name can have a quote in it
		r.at++
		r.skipPast("]")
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

func summarize(query string) string {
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

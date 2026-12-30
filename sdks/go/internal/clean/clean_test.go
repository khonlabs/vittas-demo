package clean

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// The texts that the SDK of every language cleans in the same way
func TestEverySDKHidesTheSame(t *testing.T) {
	text, err := os.ReadFile("../../../cleaning.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Text, Errors, Paths [][2]string
		Repeated            []string
	}
	if err := json.Unmarshal(text, &cases); err != nil {
		t.Fatal(err)
	}
	for _, each := range []struct {
		name  string
		pairs [][2]string
		clean func(string) string
	}{
		{"Secrets", cases.Text, func(text string) string { return Secrets(text, MaxMessage) }},
		{"Message", cases.Errors, Message},
		{"Path", cases.Paths, Path},
	} {
		if len(each.pairs) == 0 {
			t.Errorf("there are no cases for %s", each.name)
		}
		for _, pair := range each.pairs {
			if got := each.clean(pair[0]); got != pair[1] {
				t.Errorf("%s(%q) = %q, want %q", each.name, pair[0], got, pair[1])
			}
		}
	}
	for _, part := range cases.Repeated {
		text := strings.Repeat(part, 1_000_000/len(part))
		startedAt := time.Now()
		Message(text)
		if took := time.Since(startedAt); took > 200*time.Millisecond {
			t.Errorf("%q many times took %s", part, took)
		}
	}
}

func TestAValueThatWasCutIsHiddenToTheEnd(t *testing.T) {
	long := strings.Repeat("Ada Lovelace, ", 2_000)
	for _, start := range []string{
		`password="`, `tokens: ['a', "`, "Cookie: theme=", `invalid input syntax for type integer: "`, "Duplicate entry '",
	} {
		if got := Message(start + long + `"]' for key`); strings.Contains(got, "Ada") {
			t.Errorf("Message(%q...) = %.80q", start, got)
		}
	}
}

func TestAPartOfALongTextKeepsWholeLetters(t *testing.T) {
	got := Secrets(strings.Repeat("ก", MaxMessage), MaxMessage)
	if len(got) < MaxMessage-3 || len(got) > MaxMessage || !utf8.ValidString(got) {
		t.Errorf("%d bytes are left, and they are text: %v", len(got), utf8.ValidString(got))
	}
}

func TestQueriesKeepOnlyTheirShape(t *testing.T) {
	for _, test := range []struct{ name, system, sql, want string }{
		{
			"values of every kind", "postgresql",
			`SELECT "e-mail", total FROM orders WHERE name = 'O''Brien' AND total > 12.50 AND id = 0xFF`,
			`SELECT "e-mail", total FROM orders WHERE name = ? AND total > ? AND id = ?`,
		},
		{
			"parameters and digits in names stay", "postgresql",
			"SELECT col1 FROM table2 WHERE a = $1 AND b = $2",
			"SELECT col1 FROM table2 WHERE a = $1 AND b = $2",
		},
		{
			"parameters of SQLite and SQL Server stay", "sqlite",
			"SELECT a FROM t WHERE a = ?1 AND b = :name AND c = @p1",
			"SELECT a FROM t WHERE a = ?1 AND b = :name AND c = @p1",
		},
		{
			"dollar quotes and escapes", "postgresql",
			`SELECT $body$it's secret$body$, E'a\'secret', $$secret$$`,
			"SELECT ?, ?, ?",
		},
		{
			"double quotes and backslashes in MySQL", "mysql",
			"SELECT `id` FROM t WHERE a = \"secret\" AND b = 'it\\'s secret'",
			"SELECT `id` FROM t WHERE a = ? AND b = ?",
		},
		{
			"comments and text without an end", "postgresql",
			"SELECT 1 /* user=somchai */ -- secret\n FROM t WHERE a = 'secret",
			"SELECT ? FROM t WHERE a = ?",
		},
		{
			"backslashes in ClickHouse, where double quotes are for names", "clickhouse",
			`SELECT "id" FROM t WHERE a = 'it\'s secret' AND b = 'secret'`,
			`SELECT "id" FROM t WHERE a = ? AND b = ?`,
		},
		{"text that was cut after a backslash", "mysql", `SELECT 1 FROM t WHERE a = 'secret\`, "SELECT ? FROM t WHERE a = ?"},
		{"escaped text that was cut after a backslash", "postgresql", `SELECT 1 FROM t WHERE a = E'secret\`, "SELECT ? FROM t WHERE a = ?"},
		{"a comment inside of a comment", "postgresql", "SELECT /* a /* b */ secret */ 1", "SELECT ?"},
		{"a comment ends at once in MySQL", "mysql", "SELECT /* a /* b */ total FROM t", "SELECT total FROM t"},
		{"numbers in all their forms", "postgresql", "SELECT 1_000_777, 0b1011, 0o17, 1e5", "SELECT ?, ?, ?, ?"},
		{"tags that are not in English", "postgresql", "SELECT $é$secret$é$", "SELECT ?"},
		{"the quotes of Oracle", "oracle.db", "SELECT q'[it's secret]', nq'!it's secret!' FROM t", "SELECT ?, ? FROM t"},
		{"a quote in a name of SQL Server", "microsoft.sql_server", "SELECT [it's] FROM t WHERE a = 'secret'", "SELECT [it's] FROM t WHERE a = ?"},
		{"comments of MySQL", "mysql", "SELECT 1 # user=somchai\n FROM t", "SELECT ? FROM t"},
		{"JSON operators", "postgresql", "SELECT data #> $1 FROM t", "SELECT data #> $1 FROM t"},
		{"names that are not in English", "postgresql", "SELECT ชื่อ1 FROM t", "SELECT ชื่อ1 FROM t"},
	} {
		if got := SQL(test.sql, test.system).Text; got != test.want {
			t.Errorf("%s: SQL(%q) = %q, want %q", test.name, test.sql, got, test.want)
		}
	}
}

func TestVeryLongTextsDoNotHoldUpTheApp(t *testing.T) {
	isFast := func(part string, clean func(string)) {
		text := strings.Repeat(part, 1_000_000)
		startedAt := time.Now()
		clean(text)
		if took := time.Since(startedAt); took > time.Second {
			t.Errorf("%q took %s", part, took)
		}
	}
	isFast("('x''y', 1), ", func(text string) { SQL("INSERT INTO t VALUES "+text, "postgresql") })
	for _, part := range []string{
		"password=x ", "token: [", `token=\"`, `token=[\`, "a-", "://a:", "\n", `value "`, "Value ", `for column "`, "Duplicate entry '",
	} {
		isFast(part, func(text string) { Message(text) })
	}
}

func TestAnAppThatWritesValuesIntoItsQueriesDoesNotFillTheMemory(t *testing.T) {
	for id := range 10 * maxQueries {
		if got := SQL(fmt.Sprintf("SELECT %d", id), "postgresql").Text; got != "SELECT ?" {
			t.Fatal(got)
		}
	}
	if count := len(known.queries); count > maxQueries {
		t.Errorf("%d queries are kept", count)
	}
}

func TestQueriesHaveAShortName(t *testing.T) {
	for sql, summary := range map[string]string{
		`select * from public."orders" where id = ?`:       "SELECT orders",
		"INSERT INTO orders (id) VALUES (?)":               "INSERT orders",
		"UPDATE ONLY orders SET a = ?":                     "UPDATE orders",
		"CREATE TABLE IF NOT EXISTS orders (id int)":       "CREATE orders",
		"SELECT EXTRACT(HOUR FROM created_at) FROM orders": "SELECT orders",
		"BEGIN": "BEGIN",
		"":      "",
	} {
		if got := SQL(sql, "postgresql").Summary; got != summary {
			t.Errorf("the summary of %q is %q, want %q", sql, got, summary)
		}
	}
}

func TestAddressesLoseTheirIdsAndTheirQuery(t *testing.T) {
	for address, want := range map[string]string{
		"https://api.bank.com/charges/tok_9f8e7d6c5b4a?key=secret": "https://api.bank.com/charges/:id",
		"https://user:secret@api.bank.com/v1/orders/42":            "https://api.bank.com/v1/orders/:id",
		"http://localhost:8080":                                    "http://localhost:8080",
	} {
		parsed, _ := url.Parse(address)
		if got := URL(parsed).URL; got != want {
			t.Errorf("URL(%q) = %q, want %q", address, got, want)
		}
	}
}

func TestMessagesOfErrorsLoseWhatIsInTheirAddresses(t *testing.T) {
	message := `Get "https://api.bank.com/charges/42?key=secret": dial tcp: password=hunter2`
	want := `Get "https://api.bank.com/charges/:id": dial tcp: password=[Redacted]`
	if got := Message(message); got != want {
		t.Errorf("Message() = %q, want %q", got, want)
	}
}

func TestWhatTheCallerSentIsNotInErrorsOfParsing(t *testing.T) {
	for text, want := range map[string]string{
		`strconv.ParseInt: parsing "a\"da": invalid syntax`:                               `strconv.ParseInt: parsing "?": invalid syntax`,
		`parsing time "ada@example.com" as "2006-01-02": cannot parse "ada" as "2006"`:    `parsing time "?" as "2006-01-02": cannot parse "?" as "2006"`,
		`time: unknown unit "ada" in duration "5ada"`:                                     `time: unknown unit "?" in duration "?"`,
		`json: cannot unmarshal number 4111 into Go struct field .at of type int8`:        `json: cannot unmarshal number ? into Go struct field .at of type int8`,
		`json: unknown field "ada"`:                                                       `json: unknown field "?"`,
		`ParseAddr("ada"): unable to parse IP`:                                            `ParseAddr("?"): unable to parse IP`,
		`unknown time zone Ada/Lovelace`:                                                  `unknown time zone ?`,
		`price: can't convert ada to decimal: exponent is not numeric`:                    `price: can't convert ? to decimal: exponent is not numeric`,
		`invalid urn prefix: "ada-lovel"`:                                                 `invalid urn prefix: "?"`,
		"Syntax error at index 9: invalid char\n\n\t{\"a\":\"ada\"\n\t....^":              "Syntax error at index 9: invalid char",
		`bind: "Syntax error at index 9: invalid char\n\n\t{\"a\":\"ada\"\n\t....^"`:      `bind: "Syntax error at index 9: invalid char`,
		`ReadInt: expect a number, error found in #7 byte of ...|{"a":"ada"|..., bigger`:  `ReadInt: expect a number, error found in #7 byte of ?`,
		"[2:5] cannot unmarshal string into Go value\n   1 | id: 7\n>  2 | at: ada\n   ^": "[2:5] cannot unmarshal string into Go value",
		`parse "http://a b/?key=1": invalid character " " in host name`:                   `parse "?": invalid character " " in host name`,
		`cannot parse "config.yaml": it is empty`:                                         `cannot parse "config.yaml": it is empty`,
		`sql: Scan error on column index 0, name "email": converting driver.Value type string ("a\"da@example.com") to a int64: invalid syntax`: `sql: Scan error on column index 0, name "email": converting driver.Value type string ("?") to a int64: invalid syntax`,
		`json: invalid use of ,string struct tag, trying to unmarshal "secret" into int`:                                                        `json: invalid use of ,string struct tag, trying to unmarshal "?" into int`,
		`ParseAddr("10.1.2.secret"): unexpected character (at "secret")`:                                                                        `ParseAddr("?"): unexpected character (at "?")`,
		`invalid CIDR address: 10.2.3.4/secret`:                                                                                                 `invalid CIDR address: ?`,
	} {
		if got := Message(text); got != want {
			t.Errorf("got\n%s\n\nwant\n%s", got, want)
		}
	}
}

package clean

import (
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestSecretsInTextAreHidden(t *testing.T) {
	for text, hidden := range map[string]string{
		"login with password=hunter2 failed":               "login with password=[Redacted] failed",
		`{"apiKey":"sk_live_1","plan":"pro"}`:              `{"apiKey":[Redacted],"plan":"pro"}`,
		"{ dbPassword: 'a b c', port: 5432 }":              "{ dbPassword: [Redacted], port: 5432 }",
		"Authorization: Bearer eyJhbGciOi.x.y sent":        "Authorization: [Redacted] sent",
		"GET /cb?token=abc&state=1":                        "GET /cb?token=[Redacted]&state=1",
		"connecting to postgres://app:s3cret@db:5432/shop": "connecting to postgres://app:[Redacted]@db:5432/shop",
		"order 42 was paid":                                "order 42 was paid",
		"the token has expired":                            "the token has expired",
		"used 512 tokens, tokens: 512":                     "used 512 tokens, tokens: 512",
		"listening on http://localhost:3000/orders":        "listening on http://localhost:3000/orders",
	} {
		if got := Secrets(text); got != hidden {
			t.Errorf("Secrets(%q) = %q, want %q", text, got, hidden)
		}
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
		{"comments of MySQL", "mysql", "SELECT 1 # user=somchai\n FROM t", "SELECT ? FROM t"},
		{"JSON operators", "postgresql", "SELECT data #> $1 FROM t", "SELECT data #> $1 FROM t"},
		{"names that are not in English", "postgresql", "SELECT ชื่อ1 FROM t", "SELECT ชื่อ1 FROM t"},
	} {
		if got := SQL(test.sql, test.system); got != test.want {
			t.Errorf("%s: SQL(%q) = %q, want %q", test.name, test.sql, got, test.want)
		}
	}
}

func TestAVeryLongQueryDoesNotHoldUpTheApp(t *testing.T) {
	startedAt := time.Now()
	SQL("INSERT INTO t VALUES "+strings.Repeat("('x''y', 1), ", 50_000), "postgresql")
	if took := time.Since(startedAt); took > time.Second {
		t.Errorf("took %s", took)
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
		if got := SQLSummary(sql); got != summary {
			t.Errorf("SQLSummary(%q) = %q, want %q", sql, got, summary)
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

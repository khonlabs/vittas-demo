using System.Diagnostics;
using System.Text.Json;
using KhonLabs.VittasSdk.Clean;

namespace Tests;

/// <summary>What must never leave the app. The first cases are the same in every SDK of Vittas.</summary>
public sealed class CleaningTests
{
    private static readonly Dictionary<string, JsonElement> Shared = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "cleaning.json"))
    )!;

    public static IEnumerable<ITheoryDataRow> Of(string kind) =>
        Shared[kind].Deserialize<string[][]>()!.Select(each => new TheoryDataRow<string, string>(each[0], each[1]));

    public static IEnumerable<ITheoryDataRow> Repeated => Shared["repeated"].Deserialize<string[]>()!.Select(part => new TheoryDataRow<string>(part));

    [Theory]
    [MemberData(nameof(Of), "text")]
    public void Secrets_in_text_are_hidden(string text, string hidden) => Assert.Equal(hidden, Secrets.Hide(text, 1_000));

    [Theory]
    [MemberData(nameof(Of), "errors")]
    public void Errors_lose_values_and_emails(string message, string cleaned) => Assert.Equal(cleaned, Message.Clean(message));

    [Theory]
    [MemberData(nameof(Of), "paths")]
    public void Paths_lose_their_ids(string path, string shape) => Assert.Equal(shape, Address.ShapeOf(path));

    /// <summary>Real exceptions of .NET, so a new version that says it in other words is noticed.</summary>
    public static TheoryData<string> Mistakes =>
        [
            "int", "enum", "date", "guid", "dictionary", "twice", "range", "json type", "json letter", "json path", "base64", "timespan", "decimal", "bool",
        ];

    [Theory]
    [MemberData(nameof(Mistakes))]
    public void Exceptions_of_dotnet_lose_the_value_that_they_are_about(string mistake)
    {
        const string Value = "ada@example.com";
        var once = new Dictionary<string, int> { [Value] = 1 };
        Action work = mistake switch
        {
            "int" => () => int.Parse(Value),
            "decimal" => () => decimal.Parse(Value),
            "bool" => () => bool.Parse(Value),
            "enum" => () => Enum.Parse<DayOfWeek>(Value),
            "date" => () => DateTime.Parse(Value),
            "timespan" => () => TimeSpan.Parse(Value),
            "guid" => () => Guid.Parse(Value),
            "dictionary" => () => _ = new Dictionary<string, int>()[Value],
            "twice" => () => once.Add(Value, 2),
            "range" => () => ArgumentOutOfRangeException.ThrowIfEqual(Value, Value),
            "json type" => () => JsonSerializer.Deserialize<int[]>($"[\"{Value}\"]"),
            "json letter" => () => JsonSerializer.Deserialize<int>("ada@example.com"),
            "json path" => () => JsonSerializer.Deserialize<Dictionary<string, int>>($"{{\"{Value}\": \"x\"}}"),
            _ => () => Convert.FromBase64String(Value),
        };
        var thrown = Record.Exception(work)!;

        Assert.NotNull(thrown);
        Assert.DoesNotContain("ada", Message.Clean(thrown.Message));
        Assert.True(Message.Clean(thrown.Message).Length > 15);
    }

    [Theory]
    [InlineData("login failed at https://api.bank.com/charges/42?key=secret", "login failed at https://api.bank.com/charges/:id")]
    [InlineData("wrong password=hunter2", "wrong password=[Redacted]")]
    [InlineData("Order 42 was not found", "Order 42 was not found")]
    [InlineData("A timeout occurred after 1497ms selecting a server using CompositeServerSelector{ x }. Client view is { ClusterId : \"1\" }.", "A timeout occurred after 1497ms selecting a server")]
    [InlineData("Timeout performing GET (5000ms), next: GET user:ada, inst: 0, qu: 0", "Timeout performing GET (5000ms)")]
    [InlineData("Timeout awaiting response (outbound=0KiB, inbound=0KiB, 5015ms elapsed, timeout is 5000ms), command=GET, next: GET user:ada", "Timeout awaiting response (outbound=0KiB, inbound=0KiB, 5015ms elapsed, timeout is 5000ms)")]
    [InlineData("No connection is active/available to service this operation: GET user:ada; UnableToConnect on redis:6379/Interactive", "No connection is active/available to service this operation")]
    [InlineData("UnableToConnect (0-read, 0-sent) on 127.0.0.1:6999/Interactive, Initializing/NotStarted, last: NONE", "UnableToConnect on 127.0.0.1:6999")]
    [InlineData("Failed to bind parameter \"int id\" from \"ada\".", "Failed to bind parameter \"int id\" from \"?\".")]
    [InlineData("Duplicate entry 'ada@example", "Duplicate entry '?'")]
    [InlineData("Cannot send to ada.lovelace+shop@mail.example.com now", "Cannot send to ? now")]
    [InlineData("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dBjftJeZ4CVPmB92K27uhbUJU1p1r was refused", "token [Redacted] was refused")]
    [InlineData("cannot open Server=db;User ID=sa;Password=hun ter2;Database=shop", "cannot open Server=db;User ID=sa;Password=[Redacted];Database=shop")]
    [InlineData("AccountName=shop;AccountKey=c2VjcmV0;EndpointSuffix=core.windows.net", "AccountName=shop;AccountKey=[Redacted];EndpointSuffix=core.windows.net")]
    [InlineData("The access key is missing", "The access key is missing")]
    [InlineData("No service for type 'Shop.Orders.OrderService' has been registered", "No service for type 'Shop.Orders.OrderService' has been registered")]
    [InlineData("eyJson.Parser.Reader failed", "eyJson.Parser.Reader failed")]
    [InlineData("Cannot find @types/node@22.1.0 or left-pad@1.3.0-rc.1", "Cannot find @types/node@22.1.0 or left-pad@1.3.0-rc.1")]
    [InlineData("The decorator @app.route needs a path", "The decorator @app.route needs a path")]
    [InlineData("no route to deploy@db-1", "no route to deploy@db-1")]
    [InlineData("wrote to ada@mail.example.com.", "wrote to ?.")]
    [InlineData("ada@example.com, bob@example.co.uk", "?, ?")]
    public void Messages_keep_what_explains_them(string message, string cleaned) => Assert.Equal(cleaned, Message.Clean(message));

    [Theory]
    [InlineData("postgresql", "SELECT \"e-mail\", total FROM orders WHERE name = 'O''Brien' AND total > 12.50 AND id = 0xFF", "SELECT \"e-mail\", total FROM orders WHERE name = ? AND total > ? AND id = ?")]
    [InlineData("postgresql", "SELECT col1 FROM table2 WHERE a = $1 AND b = $2", "SELECT col1 FROM table2 WHERE a = $1 AND b = $2")]
    [InlineData("sqlite", "SELECT a FROM t WHERE a = ?1 AND b = :name AND c = @p1", "SELECT a FROM t WHERE a = ?1 AND b = :name AND c = @p1")]
    [InlineData("postgresql", "SELECT $body$it's secret$body$, E'a\\'secret', $$secret$$", "SELECT ?, ?, ?")]
    [InlineData("mysql", "SELECT `id` FROM t WHERE a = \"secret\" AND b = 'it\\'s secret'", "SELECT `id` FROM t WHERE a = ? AND b = ?")]
    [InlineData("postgresql", "SELECT 1 /* user=somchai */ -- secret\n FROM t WHERE a = 'secret", "SELECT ? FROM t WHERE a = ?")]
    [InlineData("postgresql", "SELECT 1_000_4242, 0b1010, 1.5e-3", "SELECT ?, ?, ?")]
    [InlineData("postgresql", "SELECT a /* by /* the */ jane */ FROM t", "SELECT a FROM t")]
    [InlineData("mysql", "SELECT 1 FROM t WHERE a = 'secret\\", "SELECT ? FROM t WHERE a = ?")]
    [InlineData("postgresql", "SELECT 1 FROM t WHERE a = E'secret\\", "SELECT ? FROM t WHERE a = ?")]
    [InlineData("mysql", "SELECT 1 # user=somchai\n FROM t", "SELECT ? FROM t")]
    [InlineData("postgresql", "SELECT data #> $1 FROM t", "SELECT data #> $1 FROM t")]
    [InlineData("postgresql", "SELECT ชื่อ1 FROM t", "SELECT ชื่อ1 FROM t")]
    [InlineData("microsoft.sql_server", "SELECT a FROM t WHERE price > $12.50 AND $action = 1", "SELECT a FROM t WHERE price > ? AND $action = ?")]
    [InlineData("microsoft.sql_server", "SELECT [Order 1].[Name] FROM [Order 1] WHERE a = N'secret' AND b = @p0", "SELECT [Order 1].[Name] FROM [Order 1] WHERE a = ? AND b = @p0")]
    public void Queries_keep_only_their_shape(string system, string query, string shape) => Assert.Equal(shape, Sql.Clean(query, system));

    [Theory]
    [InlineData("select * from public.\"orders\" where id = ?", "SELECT orders")]
    [InlineData("INSERT INTO orders (id) VALUES (?)", "INSERT orders")]
    [InlineData("UPDATE ONLY orders SET a = ?", "UPDATE orders")]
    [InlineData("CREATE TABLE IF NOT EXISTS orders (id int)", "CREATE orders")]
    [InlineData("SELECT EXTRACT(HOUR FROM created_at) FROM orders", "SELECT orders")]
    [InlineData("SELECT TOP(?) [o].[Id] FROM [dbo].[Orders] AS [o]", "SELECT Orders")]
    [InlineData("SET IMPLICIT_TRANSACTIONS OFF; SET NOCOUNT ON; INSERT INTO [Orders] ([Total]) VALUES (@p0);", "INSERT Orders")]
    [InlineData("CALL dbo.place_order", "CALL place_order")]
    [InlineData("BEGIN", "BEGIN")]
    [InlineData("", "")]
    public void Queries_have_a_short_name(string query, string summary) => Assert.Equal(summary, Sql.SummaryOf(query));

    [Theory]
    [InlineData("https://api.bank.com/charges/tok_9f8e7d6c5b4a?key=secret", "https://api.bank.com/charges/:id")]
    [InlineData("https://user:secret@api.bank.com/v1/orders/42", "https://api.bank.com/v1/orders/:id")]
    [InlineData("http://localhost:8080", "http://localhost:8080/")]
    public void Addresses_lose_their_ids_and_their_query(string address, string cleaned) => Assert.Equal(cleaned, Address.Of(new Uri(address)).Url);

    [Fact]
    public void A_secret_is_hidden_also_where_the_text_was_cut()
    {
        Assert.Equal(new string('a', 8_192), Secrets.Hide(new string('a', 16_300) + " password='hun ter2" + new string('2', 1_000), 8_192));
        Assert.Equal("password=[Redacted]", Secrets.Hide("password='hun ter2", 100));
    }

    [Theory]
    [MemberData(nameof(Repeated))]
    [InlineData("a-"), InlineData("token"), InlineData("token="), InlineData("token: ["), InlineData("token: {'a'"), InlineData("password='")]
    [InlineData("a:"), InlineData("://"), InlineData("x://a:b"), InlineData("x://a@"), InlineData("'"), InlineData(" ")]
    [InlineData("Duplicate entry '"), InlineData("Incorrect "), InlineData("value: '"), InlineData("invalid input value for "), InlineData("out of range: \"")]
    [InlineData("\""), InlineData("token=\\\""), InlineData("token=[\\"), InlineData("\\"), InlineData("Value "), InlineData("for column \"")]
    [InlineData("key violation: \""), InlineData("dup key: {"), InlineData("syntax to use near '"), InlineData("duplicate key value is (")]
    [InlineData("\n"), InlineData("\n params"), InlineData("/"), InlineData("http://a/"), InlineData("Path: $"), InlineData("String '"), InlineData(" was "), InlineData("'x' is invalid ")]
    [InlineData("a@b."), InlineData("eyJ"), InlineData("eyJa.eyJb"), InlineData("password=a b;"), InlineData("[token, "), InlineData("Key: '"), InlineData(" is not a valid value for ")]
    [InlineData("Error converting value: Path "), InlineData("Path '"), InlineData("key values '{"), InlineData("Timeout performing "), InlineData("A timeout occurred after "), InlineData("x (-read, ")]
    public void Text_that_someone_else_wrote_does_not_hold_up_the_app(string part)
    {
        var text = string.Concat(Enumerable.Repeat(part, 1_000_000 / part.Length));
        Message.Clean(part);
        var since = Stopwatch.StartNew();
        Message.Clean(text);
        Address.ShapeOf(text);
        Assert.True(since.ElapsedMilliseconds < 400, $"took {since.ElapsedMilliseconds} ms");
    }

    [Fact]
    public void A_very_long_query_does_not_hold_up_the_app()
    {
        string[] queries =
        [
            "INSERT INTO t VALUES " + string.Concat(Enumerable.Repeat("('x''y', 1), ", 50_000)),
            "SELECT " + string.Concat(Enumerable.Repeat("/*", 8_000)),
            "SELECT " + string.Concat(Enumerable.Repeat("$a$ ", 4_000)),
            "SELECT '" + string.Concat(Enumerable.Repeat("''", 8_000)) + new string('\\', 300),
        ];
        var since = Stopwatch.StartNew();
        Assert.All(queries, query => Sql.SummaryOf(Sql.Clean(query, "postgresql")));
        Assert.True(since.ElapsedMilliseconds < 1_000, $"took {since.ElapsedMilliseconds} ms");
    }

    [Fact]
    public void Random_text_never_shows_a_marked_value_of_a_query()
    {
        var random = new Random(7);
        string[] parts = ["'", "''", "\"", "\\", "$a$", "$$", "--", "\n", "/*", "*/", "#", " ", "E'", "N'", "`", "[", "]", "x", "1", "?", "@p", ":n", "ก"];
        for (var round = 0; round < 20_000; round++)
        {
            // Whatever comes first is balanced, so the value that follows is one in every dialect
            var name = $"SECRET{round}";
            var after = string.Concat(Enumerable.Range(0, random.Next(12)).Select(_ => parts[random.Next(parts.Length)]));
            foreach (var system in (string[])["postgresql", "mysql", "sqlite", "microsoft.sql_server", "clickhouse"])
            {
                Assert.DoesNotContain(name, Sql.Clean($"SELECT a FROM t WHERE b = 'x{name}' {after}", system));
            }
        }
    }
}

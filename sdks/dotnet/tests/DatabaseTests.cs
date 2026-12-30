using System.Data.Common;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using MongoDB.Bson;
using MongoDB.Driver;
using MySqlConnector;
using Npgsql;
using StackExchange.Redis;
using Tests.Harness;

namespace Tests;

/// <summary>Queries of the libraries that apps use, against the real databases.</summary>
public sealed class DatabaseTests
{
    private const string Secret = "ada@example.com";

    public static TheoryData<string> Sql => ["postgresql", "mysql", "microsoft.sql_server"];

    private static (DbConnection Connection, int Port, string Library) Open(string system) =>
        system switch
        {
            "postgresql" => (new NpgsqlConnection(Databases.Postgres), 5432, "Npgsql"),
            "mysql" => (new MySqlConnection(Databases.MySql), 3306, "MySqlConnector"),
            _ => (new SqlConnection(Databases.SqlServer), 1433, "SqlClient"),
        };

    private static async Task<int> Run(string system, string sql, bool isAsync = true)
    {
        var (connection, _, _) = Open(system);
        await using (connection)
        {
            await connection.OpenAsync();
            await using var command = connection.CreateCommand();
            command.CommandText = sql;
            return isAsync ? await command.ExecuteNonQueryAsync() : command.ExecuteNonQuery();
        }
    }

    [Theory]
    [MemberData(nameof(Sql))]
    public async Task A_query_is_a_step_without_the_values_in_it(string system)
    {
        var (_, port, library) = Open(system);
        Databases.Need(port);
        await Run(system, "DROP TABLE IF EXISTS vt_people");
        await Run(system, "CREATE TABLE vt_people (email VARCHAR(50) PRIMARY KEY)");
        await using var app = await Measured.Run(app =>
            app.MapGet("/people", async (bool isAsync) =>
            {
                await Run(system, $"INSERT INTO vt_people (email) VALUES ('{isAsync}{Secret}')", isAsync);
                return "ok";
            })
        );
        foreach (var isAsync in (bool[])[true, false])
        {
            var (_, seen) = await app.Get($"/people?isAsync={isAsync}");

            var step = Assert.Single(seen.Spans, span => span.Layer() == "db" && ((string?)span.Get("db.query.text"))?.StartsWith("INSERT", StringComparison.Ordinal) == true);
            Assert.Equal("INSERT vt_people", step.Name);
            Assert.Equal("INSERT INTO vt_people (email) VALUES (?)", step.Get("db.query.text"));
            Assert.Equal(system, step.Get("db.system.name"));
            Assert.Equal("127.0.0.1", step.Get("server.address"));
            Assert.Equal((long)port, step.Get("server.port"));
            Assert.Equal(library, step.Get("fw.native"));
            Assert.Equal("GET /people > route handler > INSERT vt_people", seen.PathTo(step.Name));
            Assert.DoesNotContain(Secret, string.Join(' ', seen.Spans));
            Assert.False(step.Failed());
        }
    }

    [Theory]
    [InlineData("postgresql", "42P01")]
    [InlineData("mysql", "42S02")]
    [InlineData("microsoft.sql_server", "42S02")]
    public async Task A_query_that_fails_shows_the_exception_once(string system, string state)
    {
        Databases.Need(Open(system).Port);
        await using var app = await Measured.Run(app =>
            app.MapGet("/", async () => { await Run(system, "DELETE FROM vt_nowhere"); return "ok"; })
        );
        var (_, seen) = await app.Get("/");

        var (step, _) = seen.OnlyException;
        Assert.Equal("db", step.Layer());
        Assert.Equal(system == "microsoft.sql_server" ? "Microsoft.Data.SqlClient.SqlException" : state, step.Get("error.type"));
        Assert.Contains("vt_nowhere", step.Status.Message);
        Assert.True(seen["route handler"].Failed());
        Assert.True(seen.Root.Failed());
    }

    [Theory]
    [MemberData(nameof(Sql))]
    public async Task A_row_that_is_already_there_is_no_failure_when_the_app_expected_it(string system)
    {
        Databases.Need(Open(system).Port);
        await Run(system, "DROP TABLE IF EXISTS vt_taken");
        await Run(system, "CREATE TABLE vt_taken (email VARCHAR(50) PRIMARY KEY)");
        await Run(system, $"INSERT INTO vt_taken VALUES ('{Secret}')");
        await using var app = await Measured.Run(app =>
            app.MapGet("/", async () =>
            {
                try
                {
                    await Run(system, $"INSERT INTO vt_taken VALUES ('{Secret}')");
                    return Results.Ok();
                }
                catch (DbException)
                {
                    return Results.Conflict();
                }
            })
        );
        var (_, seen) = await app.Get("/");

        var step = seen["INSERT vt_taken"];
        Assert.NotNull(step.Get("error.type"));
        Assert.DoesNotContain(seen.Spans, span => span.Failed() || span.Events.Count > 0);
        Assert.DoesNotContain(Secret, string.Join(' ', seen.Spans));
    }

    [Theory]
    [InlineData("postgresql", "SELECT pg_sleep(20)")]
    [InlineData("mysql", "SELECT SLEEP(20) + 0")]
    [InlineData("microsoft.sql_server", "WAITFOR DELAY '00:00:20'")]
    public async Task A_query_that_the_app_stops_ends_its_step(string system, string sql)
    {
        Databases.Need(Open(system).Port);
        await using var app = await Measured.Run(app =>
            app.MapGet("/", async () =>
            {
                await using var connection = Open(system).Connection;
                await connection.OpenAsync();
                await using var command = connection.CreateCommand();
                command.CommandText = sql;
                // Not before the connection is open, which can take a while
                using var stop = new CancellationTokenSource(300);
                try
                {
                    await command.ExecuteNonQueryAsync(stop.Token);
                }
                catch (Exception) when (stop.IsCancellationRequested) { }
                return "stopped";
            })
        );
        var (_, seen) = await app.Get("/");

        var step = Assert.Single(seen.Spans, span => ((string?)span.Get("db.query.text"))?.StartsWith(sql[..12], StringComparison.Ordinal) == true);
        Assert.InRange((step.EndTimeUnixNano - step.StartTimeUnixNano) / 1e6, 100, 5000);
    }

    [Fact]
    public async Task A_database_that_is_away_is_named()
    {
        await using var app = await Measured.Run(app =>
        {
            app.MapGet("/postgres", async () => { await using var one = new NpgsqlConnection("Host=127.0.0.1;Port=1;Username=x;Password=hunter2"); await one.OpenAsync(); });
            app.MapGet("/sqlserver", async () => { await using var one = new SqlConnection("Server=tcp:127.0.0.1,1;User ID=x;Password=hunter2;Connect Timeout=2;ConnectRetryCount=0"); await one.OpenAsync(); });
        });
        foreach (var path in (string[])["/postgres", "/sqlserver"])
        {
            var (_, seen) = await app.Get(path);
            Assert.True(seen.Root.Failed());
            Assert.Single(seen.Spans.SelectMany(span => span.Events));
            Assert.DoesNotContain("hunter2", string.Join(' ', seen.Spans));
        }
    }

    [Theory]
    [InlineData("postgresql", "Npgsql")]
    [InlineData("sqlite", "EF Core")]
    public async Task Queries_of_EF_Core_are_measured_once(string system, string library)
    {
        if (system == "postgresql")
        {
            Databases.Need(5432);
        }
        var file = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid()}.db");
        await using var app = await Measured.Run(
            builder => builder.Services.AddDbContext<Shop>(options =>
                _ = system == "sqlite" ? options.UseSqlite($"Data Source={file}") : options.UseNpgsql(Databases.Postgres)
            ),
            app => app.MapGet("/", async (Shop shop, string name) => await shop.Items.Where(item => item.Name == name).ToListAsync())
        );
        await using (var scope = app.Services.CreateAsyncScope())
        {
            var shop = scope.ServiceProvider.GetRequiredService<Shop>();
            await shop.Database.ExecuteSqlRawAsync("""DROP TABLE IF EXISTS "Items" """);
            await shop.Database.ExecuteSqlRawAsync("""CREATE TABLE "Items" ("Id" INTEGER PRIMARY KEY, "Name" TEXT)""");
        }
        var (answer, seen) = await app.Get($"/?name={Secret}");

        Assert.Equal("[]", await answer.Content.ReadAsStringAsync());
        var step = Assert.Single(seen.Spans, span => span.Layer() == "db");
        Assert.Equal("SELECT Items", step.Name);
        Assert.Equal(system, step.Get("db.system.name"));
        Assert.Equal(library, step.Get("fw.native"));
        Assert.DoesNotContain(Secret, string.Join(' ', seen.Spans));
        Assert.DoesNotContain("SELECT", string.Join(' ', Measured.Vittas.Lines.Select(line => line.Line.Body.StringValue)));
    }

    [Fact]
    public async Task A_query_of_EF_Core_lasts_until_its_rows_were_read()
    {
        var file = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid()}.db");
        await using var app = await Measured.Run(
            builder => builder.Services.AddDbContext<Shop>(options => options.UseSqlite($"Data Source={file}")),
            app => app.MapGet("/", async (Shop shop) =>
            {
                var all = 0;
                await foreach (var item in shop.Items.FromSqlRaw("SELECT 1 AS Id, 'tea' AS Name UNION SELECT 2, 'rice'").AsAsyncEnumerable())
                {
                    await Task.Delay(20);
                    all += item.Id;
                }
                return all;
            })
        );
        var (answer, seen) = await app.Get("/");

        Assert.Equal("3", await answer.Content.ReadAsStringAsync());
        var step = Assert.Single(seen.Spans, span => span.Layer() == "db");
        Assert.InRange((step.EndTimeUnixNano - step.StartTimeUnixNano) / 1e6, 35, 5_000);
    }

    [Fact]
    public async Task A_procedure_is_called_by_its_name()
    {
        Databases.Need(1433);
        await Run("microsoft.sql_server", "CREATE OR ALTER PROCEDURE dbo.vt_place_order @name NVARCHAR(50) AS SELECT @name");
        await using var app = await Measured.Run(app => app.MapGet("/", async () =>
        {
            await using var connection = new SqlConnection(Databases.SqlServer);
            await connection.OpenAsync();
            await using var command = new SqlCommand("dbo.vt_place_order", connection) { CommandType = System.Data.CommandType.StoredProcedure };
            command.Parameters.AddWithValue("@name", Secret);
            return (string?)await command.ExecuteScalarAsync();
        }));
        var (answer, seen) = await app.Get("/");

        Assert.Equal(Secret, await answer.Content.ReadAsStringAsync());
        Assert.Equal("CALL dbo.vt_place_order", seen["CALL vt_place_order"].Get("db.query.text"));
    }

    [Fact]
    public async Task Commands_of_MongoDB_are_steps()
    {
        Databases.Need(27017);
        var people = new MongoClient(Databases.Mongo).GetDatabase("shop").GetCollection<BsonDocument>("people");
        await using var app = await Measured.Run(app =>
            app.MapGet("/", async () =>
            {
                await people.InsertOneAsync(new BsonDocument("email", Secret));
                return (await people.Find(new BsonDocument("email", Secret)).FirstOrDefaultAsync()) != null;
            })
        );
        var (_, seen) = await app.Get("/");

        var steps = seen.Spans.Where(span => span.Layer() == "db").OrderBy(span => span.StartTimeUnixNano).ToArray();
        Assert.Equal(["insert shop.people", "find shop.people"], steps.Select(step => step.Name));
        Assert.All(steps, step => Assert.Equal("mongodb", step.Get("db.system.name")));
        Assert.DoesNotContain(Secret, string.Join(' ', seen.Spans));
    }

    [Fact]
    public async Task Commands_of_Redis_are_steps_once_the_app_says_which_connection_it_uses()
    {
        Databases.Need(6379);
        await using var redis = KhonLabs.Vittas.TraceRedis(await ConnectionMultiplexer.ConnectAsync(Databases.Redis));
        // Someone measures it now, so this changes nothing
        KhonLabs.Vittas.TraceRedis(redis);
        await using var app = await Measured.Run(app =>
        {
            app.MapGet("/", async () =>
            {
                var cache = redis.GetDatabase();
                await cache.StringSetAsync("vt:ada", Secret);
                return (string?)await cache.StringGetAsync("vt:ada");
            });
            app.MapGet("/later", () => { _ = Task.Run(async () => { await Task.Delay(100); await redis.GetDatabase().StringIncrementAsync("vt:later"); }); });
            app.MapGet("/many", () => Task.WhenAll(Enumerable.Range(0, 2_500).Select(index => redis.GetDatabase().StringGetAsync($"vt:{index}"))));
        });
        var (answer, seen) = await app.Get("/");

        Assert.Equal(Secret, await answer.Content.ReadAsStringAsync());
        Assert.Equal(["SET", "GET"], seen.Spans.Where(span => span.Layer() == "db").OrderBy(span => span.StartTimeUnixNano).Select(span => span.Name));
        Assert.Equal("GET / > route handler > SET", seen.PathTo("SET"));
        Assert.Equal("redis", seen["SET"].Get("db.system.name"));
        Assert.Equal(6379L, seen["SET"].Get("server.port"));
        Assert.DoesNotContain(Secret, string.Join(' ', seen.Spans));
        Assert.DoesNotContain("vt:ada", string.Join(' ', seen.Spans));
        Assert.All(seen.Spans.Where(span => span.Layer() == "db"), span => Assert.InRange(span.EndTimeUnixNano, span.StartTimeUnixNano, seen["route handler"].EndTimeUnixNano));

        // An app can go on after it has answered
        var (_, late) = await app.Get("/later");
        var after = await Measured.Until(() => Measured.Vittas.SpansOf(late.Root.TraceId.Hex()).FirstOrDefault(span => span.Layer() == "db"));
        Assert.Equal("INCR", after.Name);

        var (_, many) = await app.Get("/many");
        var steps = many.Spans.Where(span => span.Layer() == "db").ToArray();
        Assert.InRange(steps.Length, 1, 200);
        Assert.Equal(2_500, steps.Sum(step => step.Name.StartsWith("PIPELINE ", StringComparison.Ordinal) ? int.Parse(step.Name[9..]) : 1));
    }

    [Fact]
    public async Task Queries_at_the_same_time_are_steps_of_the_same_request()
    {
        Databases.Need(5432);
        await using var app = await Measured.Run(app =>
            app.MapGet("/", () => Task.WhenAll(Enumerable.Range(0, 5).Select(_ => Run("postgresql", "SELECT pg_sleep(0.1)"))))
        );
        var (_, seen) = await app.Get("/");

        var steps = seen.Spans.Where(span => span.Layer() == "db" && span.EndTimeUnixNano - span.StartTimeUnixNano > 90_000_000).ToArray();
        Assert.Equal(5, steps.Length);
        Assert.All(steps, step => Assert.Equal(seen["route handler"].SpanId, step.ParentSpanId));
    }

    private sealed class Shop(DbContextOptions<Shop> options) : DbContext(options)
    {
        public DbSet<Item> Items => Set<Item>();
    }

    private sealed class Item
    {
        public int Id { get; set; }
        public string Name { get; set; } = "";
    }
}

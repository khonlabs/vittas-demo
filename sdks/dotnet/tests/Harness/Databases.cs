using System.Net.Sockets;

namespace Tests.Harness;

/// <summary>
/// The databases that the tests use. Without one of them its tests are skipped, except in CI, where all of them have to
/// be there.
/// </summary>
public static class Databases
{
    public const string Postgres = "Host=127.0.0.1;Port=5432;Username=postgres;Password=vittas;Database=postgres";
    public const string MySql = "Server=127.0.0.1;Port=3306;User ID=root;Password=vittas;Database=shop";
    public const string SqlServer =
        "Server=tcp:127.0.0.1,1433;User ID=sa;Password=Vittas-2026;Database=master;TrustServerCertificate=true";
    public const string Mongo = "mongodb://127.0.0.1:27017/?serverSelectionTimeoutMS=3000";
    public const string RabbitMq = "amqp://guest:guest@127.0.0.1:5672";
    public const string Redis = "127.0.0.1:6379";

    public static void Need(int port) =>
        Assert.SkipUnless(IsThere(port) || Environment.GetEnvironmentVariable("CI") != null, $"Nothing runs on port {port}");

    public static bool IsThere(int port)
    {
        var isThere = false;
        try
        {
            using var client = new TcpClient();
            isThere = client.ConnectAsync("127.0.0.1", port).Wait(TimeSpan.FromSeconds(1));
        }
        catch (AggregateException) { }
        return isThere;
    }
}

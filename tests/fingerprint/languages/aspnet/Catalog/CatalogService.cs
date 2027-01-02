using Shop.Clients;

namespace Shop.Catalog;

public record Room(int Price);
public record Guest(int Level);

public class CatalogService(UpstreamClient client)
{
    private static readonly Dictionary<string, int> Rates = new() { ["standard"] = 900 };

    public string Warehouse() => "Bangkok"; //v2

    public Task<Dictionary<string, object>> StockAsync(string status) =>
        client.GetJsonAsync($"{Environment.GetEnvironmentVariable("UPSTREAM_URL")}/{status}");

    public async Task<Dictionary<string, object>> RecommendAsync() =>
        await client.GetJsonAsync($"{Environment.GetEnvironmentVariable("CLOSED_URL")}/recommendations");

    public async Task<Dictionary<string, object>> PartnerAsync() =>
        await client.GetJsonAsync(Environment.GetEnvironmentVariable("SLOW_URL")!);

    public byte[] Image(string name) => File.ReadAllBytes($"images/{name}");

    public int Page(string page) => int.Parse(page);

    public int Rate(string room) => Rates[room];

    public int Compare(string room) => Rate(room) - 100;

    public int Move(string? roomId, string? guestId)
    {
        var room = roomId is null ? null : new Room(900);
        var guest = guestId is null ? null : new Guest(1);
        var discount = 5 * guest.Level;
        return room.Price - discount;
    }

    public void ExportCsv() => throw new NotImplementedException();

    public void ExportPdf() => throw new NotImplementedException();

    public string Time(string zone) => TimeZoneInfo.FindSystemTimeZoneById(zone).Id;

    public DateOnly Expiry(string text) => DateOnly.Parse(text);
}

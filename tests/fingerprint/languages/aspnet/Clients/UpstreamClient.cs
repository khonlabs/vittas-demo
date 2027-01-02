namespace Shop.Clients;

public class UpstreamException(int status) : Exception($"Upstream answered {status}")
{
    public int Status => status;
    public bool IsTemporary => status >= 502; //v2
}

public class UpstreamClient(HttpClient client)
{
    public async Task<Dictionary<string, object>> GetJsonAsync(string url)
    {
        var response = await client.GetAsync(url);
        if (!response.IsSuccessStatusCode) throw new UpstreamException((int)response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<Dictionary<string, object>>())!;
    }
}

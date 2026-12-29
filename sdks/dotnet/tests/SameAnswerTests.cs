using Tests.Harness;

namespace Tests;

/// <summary>The first promise of the SDK: the app answers as if it were not there.</summary>
public sealed class SameAnswerTests
{
    [Fact]
    public async Task An_app_gives_the_same_answers_with_the_SDK_as_without_it()
    {
        await using var plain = await Measured.Run(ShopApp.Build, ShopApp.Use, withVittas: false);
        await using var measured = await Measured.Run(ShopApp.Build, ShopApp.Use);
        var different = new List<string>();
        foreach (var (one, other) in ShopApp.Requests().Zip(ShopApp.Requests()))
        {
            var expected = await Describe(plain, one);
            var actual = await Describe(measured, other);
            if (expected != actual)
            {
                different.Add($"--- without\n{expected}\n--- with\n{actual}");
            }
        }
        Assert.True(different.Count == 0, string.Join("\n\n", different));
    }

    private static async Task<string> Describe(App app, HttpRequestMessage request)
    {
        // The page for an error has the ID of the trace in it
        request.Headers.TryAddWithoutValidation("traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
        var name = $"{request.Method} {request.RequestUri}";
        try
        {
            using var client = new HttpClient(new SocketsHttpHandler { AllowAutoRedirect = false, ActivityHeadersPropagator = null });
            client.BaseAddress = app.Client.BaseAddress;
            using var answer = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
            var headers = answer
                .Headers.Concat(answer.Content.Headers)
                .Where(header => header.Key != "Date")
                .Select(header => $"{header.Key}: {string.Join(", ", header.Value)}");
            var before = $"{name}\n{(int)answer.StatusCode} {answer.Version}\n{string.Join('\n', headers)}\n";
            try
            {
                var body = await answer.Content.ReadAsByteArrayAsync();
                return $"{before}\n{WithoutIds(System.Text.Encoding.UTF8.GetString(body))}";
            }
            catch (HttpRequestException broken)
            {
                return $"{before}\nbroke: {broken.HttpRequestError}";
            }
        }
        catch (HttpRequestException broken)
        {
            return $"{name}\nbroke: {broken.HttpRequestError}";
        }
    }

    /// <summary>The activity of a request has a new ID each time.</summary>
    private static string WithoutIds(string body) =>
        System.Text.RegularExpressions.Regex.Replace(body, "(0af7651916cd43dd8448eb211c80319c-)[0-9a-f]{16}", "$1?");
}

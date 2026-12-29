namespace KhonLabs;

/// <summary>
/// What an app tells Vittas about itself. An app with the variables of the Connect page needs none of this. Every value
/// can also be in <c>appsettings.json</c>, under <c>Vittas</c>.
/// </summary>
public sealed class VittasOptions
{
    /// <summary>Where Vittas runs, such as <c>https://vittas.example.com</c>.</summary>
    public string? Endpoint { get; set; }

    /// <summary>The API key of the project. Keep it out of the code.</summary>
    public string? ApiKey { get; set; }

    /// <summary>The name that this app has in Vittas. The name of its project when nobody says it.</summary>
    public string? Service { get; set; }

    /// <summary>What runs, when it is not the commit that the host tells.</summary>
    public string? Version { get; set; }

    /// <summary>Where it runs. The environment of ASP.NET Core when nobody says it, such as <c>production</c>.</summary>
    public string? Environment { get; set; }

    /// <summary>Whether the lines of the log are sent.</summary>
    public bool? Logs { get; set; }

    /// <summary>Whether metrics are sent.</summary>
    public bool? Metrics { get; set; }

    /// <summary>
    /// The layers of middleware and filters whose names do not say what they do, as in <c>["TenantFilter"] = "guard"</c>.
    /// </summary>
    public IDictionary<string, string> Layers { get; } = new Dictionary<string, string>();

    /// <summary>Names of <c>ActivitySource</c>s of the app or a library, whose activities become steps.</summary>
    public IList<string> Sources { get; } = [];

    /// <summary>Names of <c>Meter</c>s of the app or a library, whose metrics are sent.</summary>
    public IList<string> Meters { get; } = [];
}

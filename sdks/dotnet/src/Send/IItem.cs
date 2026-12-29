namespace KhonLabs.VittasSdk.Send;

/// <summary>One step, line or metric that waits to be sent.</summary>
internal interface IItem
{
    /// <summary>Who made it, such as a logger.</summary>
    string Scope { get; }

    /// <summary>About how many letters it keeps in memory.</summary>
    int Weight { get; }

    /// <summary>Writes its fields. Values are cleaned here, so the app never waits for that.</summary>
    void Write(Protobuf output);
}

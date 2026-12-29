namespace KhonLabs.VittasSdk.Core;

/// <summary>Says what a step is.</summary>
/// <param name="NativeName">What the framework calls this step.</param>
/// <param name="IsLazy">
/// Lazy steps are only sent when they took a millisecond, failed, or something ran inside them.
/// </param>
internal sealed record StepOptions(
    string Name,
    Layer Layer,
    string NativeName,
    IReadOnlyList<KeyValuePair<string, object>>? Attributes = null,
    bool IsLazy = false
)
{
    public StepOptions Lazy() => this with { IsLazy = true };

    /// <summary>What a function does after those behind it. Most do nothing then.</summary>
    public StepOptions Afterwards() => this with { Name = $"{Name} after next()", IsLazy = true };

    /// <summary>Where the step comes from, such as the namespace of a controller.</summary>
    public StepOptions In(string? module) =>
        string.IsNullOrEmpty(module) ? this : this with { Attributes = [.. Attributes ?? [], new(Names.Module, module)] };
}

using System.Collections;
using System.ComponentModel.DataAnnotations;
using System.Text.RegularExpressions;

namespace KhonLabs.VittasSdk.Clean;

/// <summary>
/// Reads what a validator threw. Never the message, because an app can write the value into it, and FluentValidation does
/// that in some of its own.
/// </summary>
internal static partial class InvalidInput
{
    /// <summary>Enough to see what is wrong, even when every item of a long list is.</summary>
    public const int MaxFields = 20;

    /// <summary>Positions in a list and keys of a dictionary are not names of fields.</summary>
    [GeneratedRegex("""^[A-Za-z_]\w*$""")]
    private static partial Regex Field { get; }

    /// <summary>Whether a validator threw it, so that its message must not be used.</summary>
    public static bool IsAbout(Exception thrown) =>
        thrown is ValidationException || thrown.GetType().FullName == "FluentValidation.ValidationException";

    /// <summary>The fields and the rules they broke, such as <c>Items.*.Price: GreaterThan</c>, one on each line.</summary>
    public static string In(Exception thrown)
    {
        var problems = thrown is ValidationException one ? Of(one) : Of(thrown);
        return string.Join('\n', problems.Distinct().Take(MaxFields));
    }

    /// <summary>For the message of a step. The lines are one sentence there.</summary>
    public static string MessageAbout(string fields) =>
        fields.Length == 0 ? "Invalid input" : $"Invalid input at {fields.Replace("\n", ", ", StringComparison.Ordinal)}";

    private static IEnumerable<string> Of(ValidationException thrown)
    {
        var rule = thrown.ValidationAttribute is { } attribute ? NameOf(attribute) : "Not valid";
        var fields = thrown.ValidationResult.MemberNames.ToArray();
        return fields.Length == 0 ? [rule] : fields.Select(field => $"{PathOf(field)}: {rule}");
    }

    private static IEnumerable<string> Of(Exception thrown)
    {
        // The library is one of the app, so its classes only have a name here. It is loaded, because it threw this
        var failure = Type.GetType("FluentValidation.Results.ValidationFailure, FluentValidation");
        var all = Type.GetType("FluentValidation.ValidationException, FluentValidation")?.GetProperty("Errors");
        if (all?.GetValue(thrown) is not IEnumerable errors)
        {
            yield break;
        }
        foreach (var error in errors)
        {
            var field = failure?.GetProperty("PropertyName")?.GetValue(error) as string ?? "";
            var rule = failure?.GetProperty("ErrorCode")?.GetValue(error) as string ?? "";
            rule = Without(rule, "Validator");
            yield return (field.Length, rule.Length) switch
            {
                (0, 0) => "Not valid",
                (0, _) => rule,
                (_, 0) => $"{PathOf(field)}: Not valid",
                _ => $"{PathOf(field)}: {rule}",
            };
        }
    }

    public static string NameOf(ValidationAttribute rule) => Without(rule.GetType().Name, "Attribute");

    private static string PathOf(string field) =>
        string.Join(
            '.',
            field
                .Replace("[", ".", StringComparison.Ordinal)
                .Replace("]", "", StringComparison.Ordinal)
                .Split('.', StringSplitOptions.RemoveEmptyEntries)
                .Select(part => Field.IsMatch(part) ? part : "*")
        );

    private static string Without(string name, string end) =>
        name.EndsWith(end, StringComparison.Ordinal) ? name[..^end.Length] : name;
}

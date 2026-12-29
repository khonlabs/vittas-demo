using System.Collections;
using System.ComponentModel.DataAnnotations;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.Extensions.DependencyInjection;

namespace KhonLabs.VittasSdk.Web;

/// <summary>
/// The declared fields that were not accepted and the rules they broke, such as <c>Amount: Range</c>. Never the value, and
/// not the message either, because it can contain the value.
/// </summary>
internal static partial class InvalidFields
{
    /// <summary>Enough to see what is wrong, even when every item of a long list is.</summary>
    private const int Max = 20;

    /// <summary>One part of a path such as <c>$.items[0].price</c>.</summary>
    [GeneratedRegex("""\[(?<index>\d+)\]|\['[^']*'\]|\[[^\]]*\]|(?<name>[^.\[\]$]+)""")]
    private static partial Regex Part { get; }

    public static string In(ActionContext context)
    {
        var known = context.HttpContext.RequestServices.GetService<IModelMetadataProvider>();
        var parameters = new Dictionary<string, ModelMetadata>(StringComparer.OrdinalIgnoreCase);
        foreach (var parameter in context.ActionDescriptor.Parameters.Concat(context.ActionDescriptor.BoundProperties))
        {
            if (known != null)
            {
                parameters[parameter.BindingInfo?.BinderModelName ?? parameter.Name] = known.GetMetadataForType(
                    parameter.ParameterType
                );
            }
        }
        var fields = context
            .ModelState.Where(field => field.Value is { ValidationState: ModelValidationState.Invalid })
            .SelectMany(field => ProblemsAt(field.Key, field.Value!, parameters))
            .Distinct()
            .Take(Max);
        return string.Join('\n', fields);
    }

    private static IEnumerable<string> ProblemsAt(
        string key,
        ModelStateEntry entry,
        Dictionary<string, ModelMetadata> parameters
    )
    {
        var (path, metadata) = Find(key, parameters);
        foreach (var error in entry.Errors)
        {
            var rule = RuleOf(error, metadata);
            yield return path.Length == 0 ? rule : $"{path}: {rule}";
        }
    }

    /// <summary>
    /// Follows a path through what the app has declared. The caller chooses the keys of a dictionary and the names of
    /// fields that do not exist, so those are values.
    /// </summary>
    private static (string Path, ModelMetadata? Metadata) Find(string key, Dictionary<string, ModelMetadata> parameters)
    {
        var path = new List<string>();
        ModelMetadata? at = null;
        foreach (Match part in Part.Matches(key))
        {
            var name = part.Groups["name"].Value;
            if (name.Length == 0)
            {
                path.Add("*");
                at = at?.ElementMetadata;
                continue;
            }
            if (at != null)
            {
                at = PropertyOf(at, name);
            }
            else if (path.Count == 0)
            {
                // The fields of a body come without the name of its parameter
                at =
                    parameters.GetValueOrDefault(name)
                    ?? parameters.Values.Select(type => PropertyOf(type, name)).FirstOrDefault(found => found != null);
            }
            path.Add(at == null ? "*" : at.PropertyName ?? name);
        }
        return (string.Join('.', path), at);
    }

    private static ModelMetadata? PropertyOf(ModelMetadata type, string name) =>
        typeof(IDictionary).IsAssignableFrom(type.ModelType)
            ? null
            : type.Properties.FirstOrDefault(property =>
                string.Equals(property.PropertyName, name, StringComparison.OrdinalIgnoreCase)
                || string.Equals(property.BinderModelName, name, StringComparison.OrdinalIgnoreCase)
            );

    private static string RuleOf(ModelError error, ModelMetadata? metadata)
    {
        var rules = metadata?.ValidatorMetadata.OfType<ValidationAttribute>().ToArray() ?? [];
        var broken = rules.FirstOrDefault(rule => SaysTheSame(rule, metadata!, error.ErrorMessage));
        if (broken == null && metadata is { IsRequired: true } && error.ErrorMessage.Contains("required", StringComparison.Ordinal))
        {
            return "Required";
        }
        if (broken == null && metadata != null && (error.Exception != null || rules.Length == 0))
        {
            return $"Expected {TypeOf(metadata.UnderlyingOrModelType)}";
        }
        return broken == null ? "Not valid" : NameOf(broken);
    }

    private static bool SaysTheSame(ValidationAttribute rule, ModelMetadata metadata, string message)
    {
        try
        {
            return rule.FormatErrorMessage(metadata.GetDisplayName()) == message;
        }
        catch (Exception)
        {
            // A rule of the app can need more than a name for its message
            return false;
        }
    }

    private static string NameOf(ValidationAttribute rule)
    {
        var name = rule.GetType().Name;
        return name.EndsWith("Attribute", StringComparison.Ordinal) ? name[..^"Attribute".Length] : name;
    }

    private static string TypeOf(Type type) =>
        Type.GetTypeCode(type) switch
        {
            _ when type.IsEnum => type.Name,
            TypeCode.Boolean => "boolean",
            TypeCode.String or TypeCode.Char => "string",
            TypeCode.DateTime => "date",
            TypeCode.Object when typeof(IEnumerable).IsAssignableFrom(type) => "array",
            TypeCode.Object => type.Name,
            _ => "number",
        };
}

using System.Collections;
using System.ComponentModel.DataAnnotations;
using System.Text.RegularExpressions;
using KhonLabs.VittasSdk.Clean;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.AspNetCore.Mvc.RazorPages;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.Extensions.DependencyInjection;

namespace KhonLabs.VittasSdk.Web;

/// <summary>
/// The declared fields that were not accepted and the rules they broke, such as <c>Amount: Range</c>. Never the value, and
/// not the message either, because it can contain the value.
/// </summary>
internal static partial class InvalidFields
{
    /// <summary>One part of a path such as <c>$.items[0].price</c>.</summary>
    [GeneratedRegex("""\[(?<index>\d+)\]|\['[^']*'\]|\[[^\]]*\]|(?<name>[^.\[\]$]+)""")]
    private static partial Regex Part { get; }

    /// <summary>How ASP.NET Core says that a value has the wrong type. All other messages are of the app.</summary>
    [GeneratedRegex("""^The value .* is (?:not valid|invalid)|^The JSON |\bLineNumber: """, RegexOptions.Singleline)]
    private static partial Regex Unreadable { get; }

    public static string In(ActionContext context)
    {
        var known = context.HttpContext.RequestServices.GetService<IModelMetadataProvider>() as ModelMetadataProvider;
        var parameters = new Dictionary<string, ModelMetadata>(StringComparer.OrdinalIgnoreCase);
        foreach (var parameter in known == null ? [] : ParametersOf(context.ActionDescriptor))
        {
            parameters[parameter.BindingInfo?.BinderModelName ?? parameter.Name] = Describe(parameter, known!);
        }
        var invalid = context.ModelState.Where(field => field.Value is { ValidationState: ModelValidationState.Invalid });
        var fields = WithoutRepetition([.. invalid], context)
            .SelectMany(field => ProblemsAt(field.Key, field.Value!, parameters))
            .Distinct()
            .Take(InvalidInput.MaxFields);
        return string.Join('\n', fields);
    }

    private static IEnumerable<ParameterDescriptor> ParametersOf(ActionDescriptor action)
    {
        var handlers = (action as CompiledPageActionDescriptor)?.HandlerMethods.SelectMany(handler => handler.Parameters);
        return action.Parameters.Concat(action.BoundProperties).Concat(handlers ?? []);
    }

    /// <summary>With the rules that are at the parameter itself, as in <c>[Range(1, 9)] int count</c>.</summary>
    private static ModelMetadata Describe(ParameterDescriptor parameter, ModelMetadataProvider known) =>
        parameter switch
        {
            IParameterInfoParameterDescriptor argument => known.GetMetadataForParameter(argument.ParameterInfo),
            IPropertyInfoParameterDescriptor { PropertyInfo: var property } => known.GetMetadataForProperty(property, property.PropertyType),
            _ => known.GetMetadataForType(parameter.ParameterType),
        };

    /// <summary>
    /// When ASP.NET Core cannot read a body, it says so for the field, for the parameter as a whole, and sometimes for
    /// nothing in particular.
    /// </summary>
    private static KeyValuePair<string, ModelStateEntry?>[] WithoutRepetition(
        KeyValuePair<string, ModelStateEntry?>[] fields,
        ActionContext context
    )
    {
        var body = context.ActionDescriptor.Parameters.FirstOrDefault(parameter =>
            parameter.BindingInfo?.BindingSource == BindingSource.Body
        );
        var named = fields.Where(field => field.Key.Length > 0).ToArray();
        var inside = named.Where(field => field.Key != body?.Name).ToArray();
        return inside.Length > 0 ? inside
            : named.Length > 0 ? named
            : fields;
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
            path.Add(at == null ? "*" : at.Name ?? name);
        }
        return (string.Join('.', path), at);
    }

    private static ModelMetadata? PropertyOf(ModelMetadata type, string name) =>
        typeof(IDictionary).IsAssignableFrom(type.ModelType)
            ? null
            // A record keeps the rules at its constructor
            : (type.BoundConstructor?.BoundConstructorParameters ?? []).Concat(type.Properties).FirstOrDefault(property =>
                string.Equals(property.Name, name, StringComparison.OrdinalIgnoreCase)
                || string.Equals(property.BinderModelName, name, StringComparison.OrdinalIgnoreCase)
            );

    private static string RuleOf(ModelError error, ModelMetadata? metadata)
    {
        var rules = metadata?.ValidatorMetadata.OfType<ValidationAttribute>().ToArray() ?? [];
        var broken = rules.FirstOrDefault(rule => SaysTheSame(rule, metadata!, error.ErrorMessage));
        if (broken == null && error.ErrorMessage.EndsWith(" field is required.", StringComparison.Ordinal))
        {
            return "Required";
        }
        if (broken == null && metadata != null && (error.Exception != null || Unreadable.IsMatch(error.ErrorMessage)))
        {
            return $"Expected {TypeOf(metadata.UnderlyingOrModelType)}";
        }
        return broken == null ? "Not valid" : InvalidInput.NameOf(broken);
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

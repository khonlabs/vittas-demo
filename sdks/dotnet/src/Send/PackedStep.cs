using KhonLabs.VittasSdk.Clean;
using KhonLabs.VittasSdk.Core;

namespace KhonLabs.VittasSdk.Send;

/// <summary>Writes one step as a span.</summary>
internal sealed class PackedStep(Step step, string framework) : IItem
{
    /// <summary>What a span has besides its texts.</summary>
    private const int Frame = 200;

    /// <summary>What OTLP calls "the parent ran in this process" and "the parent ran in another one".</summary>
    private const uint HasLocalParent = 0x100;
    private const uint HasRemoteParent = 0x300;

    public string Scope => Names.Scope;

    public int Weight { get; } = WeightOf(step);

    private static int WeightOf(Step step)
    {
        var weight = Frame + (step.Exception?.Stack.Length ?? 0) + (step.Problem?.Message.Length ?? 0);
        foreach (var (_, value) in step.Attributes)
        {
            weight += value switch
            {
                string text => text.Length,
                string[] texts => texts.Sum(text => 8 + text.Length),
                Array all => 8 * all.Length,
                _ => 8,
            };
        }
        return weight;
    }

    public void Write(Protobuf output)
    {
        var query = step.Attributes.FirstOrDefault(pair => pair.Key == Names.Query).Value as string;
        var system = step.Attributes.FirstOrDefault(pair => pair.Key == Names.DatabaseSystem).Value as string;
        var shape = query == null ? null : Sql.Clean(query, system ?? "");

        Otlp.Ids(output, 1, 2, step.Entry!.TraceId, step.Id);
        if (step.ParentId != default)
        {
            Otlp.Id(output, 4, step.ParentId);
        }
        output.Text(5, string.IsNullOrEmpty(shape) ? step.Name : Sql.SummaryOf(shape));
        output.Number(6, (int)step.Layer.Kind(step.IsEntry));
        output.Fixed(7, step.StartedAt);
        output.Fixed(8, step.EndedAt);
        Otlp.Attribute(output, 9, Names.Framework, framework);
        Otlp.Attribute(output, 9, Names.Layer, step.Layer.Id());
        Otlp.Attribute(output, 9, Names.Native, step.NativeName);
        foreach (var (name, value) in step.Attributes)
        {
            Otlp.Attribute(output, 9, name, name == Names.Query ? shape : value);
        }
        if (step.Problem is { Type.Length: > 0 } problem)
        {
            Otlp.Attribute(output, 9, Names.ErrorType, problem.Type);
        }
        if (step.Exception is { } exception)
        {
            output.Message(
                11,
                () =>
                {
                    output.Fixed(1, exception.At);
                    output.Text(2, "exception");
                    Write(output, 3, exception);
                }
            );
        }
        // A job that another job asked for counts on its own because of this
        output.Flags(16, step.IsEntry && step.Entry.HasRemoteParent ? HasRemoteParent : HasLocalParent);
        output.Message(
            15,
            () =>
            {
                output.Text(2, step.Problem?.Message ?? "");
                output.Number(3, step.Problem is { IsError: true } ? 2 : 0);
            }
        );
    }

    public static void Write(Protobuf output, int field, ExceptionEvent exception)
    {
        Otlp.Attribute(output, field, Names.ExceptionType, exception.Type);
        Otlp.Attribute(output, field, Names.ExceptionMessage, exception.Message);
        Otlp.Attribute(output, field, Names.ExceptionStack, exception.Stack);
    }
}

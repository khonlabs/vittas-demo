using System.Diagnostics;
using System.Reflection;
using KhonLabs.VittasSdk.Core;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;

namespace KhonLabs.VittasSdk.Web;

/// <summary>Measures every middleware, whoever added it.</summary>
/// <remarks>
/// ASP.NET Core keeps its middleware in a list that nobody outside can read, and builds the pipeline from it once. Right
/// before that, each of them is put inside one of ours. When a later version keeps them elsewhere, their steps are missing
/// and all else works.
/// </remarks>
internal sealed class PipelineSteps : IStartupFilter
{
    private const BindingFlags Hidden = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public;

    public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) =>
        app =>
        {
            next(app);
            if (Send.Sdk.Running == null)
            {
                return;
            }
            Safely.Run(() =>
            {
                if (ListOf(app) is { } all)
                {
                    Trace(all);
                    // First, so it sees the request as the server gave it and all that went wrong inside
                    all.Insert(0, next => new Outermost(next).Run);
                }
            });
        };

    private static List<Func<RequestDelegate, RequestDelegate>>? ListOf(object app) =>
        app.GetType().GetField("_components", Hidden)?.GetValue(app) as List<Func<RequestDelegate, RequestDelegate>>;

    private static void Trace(List<Func<RequestDelegate, RequestDelegate>> all)
    {
        for (var index = 0; index < all.Count; index++)
        {
            var middleware = all[index];
            if (InnerPipelineOf(middleware) is { } inner)
            {
                Trace(inner);
            }
            else if (TypeOf(middleware)?.FullName == "Microsoft.AspNetCore.Routing.EndpointMiddleware")
            {
                all[index] = next => new EndpointSteps(middleware(next)).Run;
            }
            else
            {
                var options = Describe(middleware);
                all[index] = next =>
                {
                    var traced = new TracedMiddleware(options);
                    return traced.Around(middleware(traced.Before(next)));
                };
            }
        }
    }

    /// <summary>
    /// A <see cref="WebApplication"/> has a list of its own, which a middleware of the outer one leads to.
    /// </summary>
    private static List<Func<RequestDelegate, RequestDelegate>>? InnerPipelineOf(Delegate middleware)
    {
        if (middleware.Target?.GetType() is not { Name: "WireSourcePipeline" } type)
        {
            return null;
        }
        var app = type.GetFields(Hidden).Select(field => field.GetValue(middleware.Target)).OfType<WebApplication>().FirstOrDefault();
        var builder = app?.GetType().GetProperty("ApplicationBuilder", Hidden)?.GetValue(app);
        return builder == null ? null : ListOf(builder);
    }

    /// <summary>The class of a middleware that has one.</summary>
    private static Type? TypeOf(Delegate middleware) =>
        middleware is { Method.Name: "CreateMiddleware", Target: { } binder }
            ? FieldsOf(binder).OfType<Type>().FirstOrDefault()
            : null;

    private static IEnumerable<object?> FieldsOf(object target) =>
        target.GetType().GetFields(Hidden).Select(field => field.GetValue(target));

    private static StepOptions Describe(Delegate middleware)
    {
        const string native = "middleware";
        if (TypeOf(middleware) is { } type)
        {
            return WebNames.Describe(type, Layer.Middleware, native);
        }
        // `app.Use(function)` keeps the function in an object that the compiler made
        var function = middleware.Target == null ? null : FieldsOf(middleware.Target).OfType<Delegate>().FirstOrDefault();
        var method = (function ?? middleware).Method;
        var owner = method.DeclaringType;
        while (owner is { DeclaringType: { } outer } && owner.Name.Contains('<'))
        {
            owner = outer;
        }
        var name = WebNames.NameOf(method);
        if (name == null && WebNames.IsFramework(owner))
        {
            // Such as `MapExtensions`, which has what `app.Map` does
            name = owner!.Name.Replace("Extensions", "", StringComparison.Ordinal);
        }
        return WebNames.Describe(name ?? "inline middleware", owner, Layer.Middleware, native);
    }

    /// <summary>Knows how the whole pipeline ended. It is no step.</summary>
    private sealed class Outermost(RequestDelegate next)
    {
        [StackTraceHidden]
        public Task Run(HttpContext context)
        {
            if (Exchange.Of(context) is not { } exchange)
            {
                return next(context);
            }
            return Work.Run(exchange.Trace, [StackTraceHidden] () => next(context), thrown => RequestListener.PipelineIsOver(context, exchange, thrown));
        }
    }

    private sealed class TracedMiddleware(StepOptions options)
    {
        private readonly StepOptions afterwards = options.Afterwards();

        /// <summary>What the server or the middleware in front calls.</summary>
        public RequestDelegate Around(RequestDelegate middleware) =>
            [StackTraceHidden]
            (context) =>
            {
                var exchange = Exchange.Of(context);
                var passage = exchange == null ? null : Safely.Get(() => exchange.Enter(this, options, afterwards), null);
                return passage == null
                    ? middleware(context)
                    : Work.Run(exchange!.Trace, [StackTraceHidden] () => middleware(context), thrown => exchange.Leave(passage, thrown));
            };

        /// <summary>What the middleware itself calls.</summary>
        public RequestDelegate Before(RequestDelegate next) =>
            [StackTraceHidden]
            (context) =>
            {
                var exchange = Exchange.Of(context);
                var passage = exchange == null ? null : Safely.Get(() => exchange.Of(this), null);
                if (passage == null)
                {
                    return next(context);
                }
                Safely.Run(passage.GoOn);
                return Work.Run(exchange!.Trace, [StackTraceHidden] () => next(context), passage.ComeBack);
            };
    }
}

using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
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
internal sealed class PipelineSteps(Startup startup) : IStartupFilter
{
    private const BindingFlags Hidden = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public;

    public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) =>
        app =>
        {
            startup.Begin();
            if (Send.Sdk.Running == null)
            {
                next(app);
                return;
            }
            // First, so it sees the request as the server gave it and all that went wrong inside
            Func<RequestDelegate, RequestDelegate> outermost = inner => new Outermost(inner).Run;
            app.Use(outermost);
            next(app);
            Safely.Run(() =>
            {
                if (ListOf(app) is not { } all)
                {
                    Safely.Warn("Middleware and handlers will be no steps, because this version of ASP.NET Core keeps them elsewhere");
                    return;
                }
                Trace(all, outermost);
            });
        };

    private static List<Func<RequestDelegate, RequestDelegate>>? ListOf(object app) =>
        app is ApplicationBuilder
            ? typeof(ApplicationBuilder).GetField("_components", Hidden)?.GetValue(app) as List<Func<RequestDelegate, RequestDelegate>>
            : null;

    private static void Trace(List<Func<RequestDelegate, RequestDelegate>> all, Func<RequestDelegate, RequestDelegate> outermost)
    {
        for (var index = 0; index < all.Count; index++)
        {
            var middleware = all[index];
            if (middleware == outermost)
            {
                continue;
            }
            if (InnerPipelineOf(middleware) is { } inner)
            {
                Trace(inner, outermost);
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
        if (middleware.Target is not { } target || target.GetType().Name != "WireSourcePipeline")
        {
            return null;
        }
        var app = FieldsOf(target).OfType<WebApplication>().FirstOrDefault();
        var builder = app == null ? null : typeof(WebApplication).GetProperty("ApplicationBuilder", Hidden)?.GetValue(app);
        return builder == null ? null : ListOf(builder);
    }

    /// <summary>The class of a middleware that has one.</summary>
    private static Type? TypeOf(Delegate middleware) =>
        middleware is { Method.Name: "CreateMiddleware", Target: { } binder }
            ? FieldsOf(binder).OfType<Type>().FirstOrDefault()
            : null;

    /// <remarks>All that matter are private classes inside of these three, which a trimmed app has to keep.</remarks>
    [DynamicDependency(DynamicallyAccessedMemberTypes.NonPublicNestedTypes, typeof(WebApplicationBuilder))]
    [DynamicDependency(DynamicallyAccessedMemberTypes.NonPublicNestedTypes, typeof(UseMiddlewareExtensions))]
    [DynamicDependency(DynamicallyAccessedMemberTypes.NonPublicNestedTypes, typeof(UseExtensions))]
    [UnconditionalSuppressMessage("Trimming", "IL2075", Justification = "Kept by the lines above")]
    [UnconditionalSuppressMessage("Trimming", "IL2110", Justification = "The fields are only read")]
    [UnconditionalSuppressMessage("Trimming", "IL2111", Justification = "Their methods are not called")]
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

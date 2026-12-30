using System.Collections.Concurrent;
using System.Diagnostics.CodeAnalysis;
using System.Reflection;
using KhonLabs.VittasSdk.Core;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Mvc.Diagnostics;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.RazorPages.Infrastructure;

namespace KhonLabs.VittasSdk.Web;

/// <summary>Measures the filters, the arguments, the method and the result of a controller or a Razor Page.</summary>
/// <remarks>
/// ASP.NET Core says before and after it calls each of them, so nothing has to be added to the app. It does not say why
/// one of them failed. The exception shows up in what it says next, or on its way out of the endpoint.
/// </remarks>
internal sealed class ActionSteps(RequestTrace trace)
{
    private static readonly StepOptions Bind = new StepOptions("bind arguments", Layer.Pipe, "model binding").Lazy();
    private static readonly StepOptions Write = new StepOptions("write response", Layer.Request, "IActionResult").Lazy();

    /// <summary>
    /// What a filter is called for. One filter can be called for several of them, and only the async filters of the same
    /// part come back one after the other.
    /// </summary>
    private enum Part
    {
        Resource,
        Action,
        Page,
        Exception,
        Result,
    }

    private static readonly ConcurrentDictionary<(Type, Part), StepOptions> Filters = [];

    private sealed record AsyncFilter(Part Part, object Filter, StepOptions Afterwards);

    private readonly Stack<AsyncFilter> around = [];
    private Step? open;
    private bool isBinding;

    /// <summary>The async filter that the open step belongs to, if it does.</summary>
    private AsyncFilter? openAround;

    /// <summary>The last exception that a filter was told about.</summary>
    private Exception? passing;

    /// <summary>The controller threw something, and nobody knows yet what.</summary>
    private bool hasFailed;

    /// <summary>It is over, and only a later event says whether that went well.</summary>
    private Step? undecided;

    public static void Hear(object? data)
    {
        // Each event has a type of its own, which says the same as its name
        switch (data)
        {
            case BeforeActionEventData heard:
                Of(heard.HttpContext)?.Begin(Bind, true);
                break;

            case BeforeAuthorizationFilterOnAuthorizationEventData heard:
                Of(heard.AuthorizationContext)?.Begin(Guard(heard.Filter));
                break;
            case AfterAuthorizationFilterOnAuthorizationEventData heard:
                Of(heard.AuthorizationContext)?.GoOnToBind(heard.AuthorizationContext.Result);
                break;

            case BeforeResourceFilterOnResourceExecutionEventData heard:
                Of(heard.ResourceExecutingContext)?.Enter(Part.Resource, heard.Filter);
                break;
            case AfterResourceFilterOnResourceExecutionEventData heard:
                Of(heard.ResourceExecutedContext)?.Leave(heard.Filter, heard.ResourceExecutedContext.Exception);
                break;
            case BeforeResourceFilterOnResourceExecutingEventData heard:
                Of(heard.ResourceExecutingContext)?.Begin(Filter(Part.Resource, heard.Filter));
                break;
            case AfterResourceFilterOnResourceExecutingEventData heard:
                Of(heard.ResourceExecutingContext)?.GoOnToBind(heard.ResourceExecutingContext.Result);
                break;
            case BeforeResourceFilterOnResourceExecutedEventData heard:
                Of(heard.ResourceExecutedContext)?.Return(Part.Resource, heard.Filter, heard.ResourceExecutedContext.Exception);
                break;
            case AfterResourceFilterOnResourceExecutedEventData heard:
                Of(heard.ResourceExecutedContext)?.ComeBackTo(Part.Resource);
                break;

            case BeforeActionFilterOnActionExecutionEventData heard:
                Of(heard.ActionExecutingContext)?.Check(heard.ActionExecutingContext);
                Of(heard.ActionExecutingContext)?.Enter(Part.Action, heard.Filter);
                break;
            case AfterActionFilterOnActionExecutionEventData heard:
                Of(heard.ActionExecutedContext)?.Leave(heard.Filter, heard.ActionExecutedContext.Exception);
                break;
            case BeforeActionFilterOnActionExecutingEventData heard:
                Of(heard.ActionExecutingContext)?.Check(heard.ActionExecutingContext);
                Of(heard.ActionExecutingContext)?.Begin(Filter(Part.Action, heard.Filter));
                break;
            case AfterActionFilterOnActionExecutingEventData heard:
                Of(heard.ActionExecutingContext)?.EndFilter(heard.ActionExecutingContext.Result);
                break;
            case BeforeActionFilterOnActionExecutedEventData heard:
                Of(heard.ActionExecutedContext)?.Return(Part.Action, heard.Filter, heard.ActionExecutedContext.Exception);
                break;
            case AfterActionFilterOnActionExecutedEventData heard:
                Of(heard.ActionExecutedContext)?.ComeBackTo(Part.Action);
                break;

            case BeforeControllerActionMethodEventData heard:
                Of(heard.ActionContext)?.Check(heard.ActionContext);
                Of(heard.ActionContext)?.Begin(Method(heard.ActionContext));
                break;
            case AfterControllerActionMethodEventData heard:
                Of(heard.ActionContext)?.EndMethod(Part.Action, heard.Result == null);
                break;

            case BeforePageFilterOnPageHandlerExecutionEventData heard:
                Of(heard.HandlerExecutionContext)?.Check(heard.HandlerExecutionContext);
                Of(heard.HandlerExecutionContext)?.Enter(Part.Page, heard.Filter);
                break;
            case AfterPageFilterOnPageHandlerExecutionEventData heard:
                Of(heard.HandlerExecutedContext)?.Leave(heard.Filter, heard.HandlerExecutedContext.Exception);
                break;
            case BeforePageFilterOnPageHandlerExecutingEventData heard:
                Of(heard.HandlerExecutingContext)?.Check(heard.HandlerExecutingContext);
                Of(heard.HandlerExecutingContext)?.Begin(Filter(Part.Page, heard.Filter));
                break;
            case AfterPageFilterOnPageHandlerExecutingEventData heard:
                Of(heard.HandlerExecutingContext)?.EndFilter(heard.HandlerExecutingContext.Result);
                break;
            case BeforePageFilterOnPageHandlerExecutedEventData heard:
                Of(heard.HandlerExecutedContext)?.Return(Part.Page, heard.Filter, heard.HandlerExecutedContext.Exception);
                break;
            case AfterPageFilterOnPageHandlerExecutedEventData heard:
                Of(heard.HandlerExecutedContext)?.ComeBackTo(Part.Page);
                break;
            case BeforeHandlerMethodEventData heard:
                Of(heard.ActionContext)?.Check(heard.ActionContext);
                Of(heard.ActionContext)?.Begin(Method(heard.HandlerMethodDescriptor));
                break;
            case AfterHandlerMethodEventData heard:
                Of(heard.ActionContext)?.EndHandler(heard.HandlerMethodDescriptor, heard.Result);
                break;

            case BeforeExceptionFilterOnException heard:
                Of(heard.ExceptionContext)?.Return(Part.Exception, heard.Filter, heard.ExceptionContext.Exception);
                break;
            case AfterExceptionFilterOnExceptionEventData heard:
                Of(heard.ExceptionContext)?.EndFilter(heard.ExceptionContext.Result);
                break;

            case BeforeResultFilterOnResultExecutionEventData heard:
                Of(heard.ResultExecutingContext)?.Learn(null);
                Of(heard.ResultExecutingContext)?.Enter(Part.Result, heard.Filter);
                break;
            case AfterResultFilterOnResultExecutionEventData heard:
                Of(heard.ResultExecutedContext)?.Leave(heard.Filter, heard.ResultExecutedContext.Exception);
                break;
            case BeforeResultFilterOnResultExecutingEventData heard:
                Of(heard.ResultExecutingContext)?.Learn(null);
                Of(heard.ResultExecutingContext)?.Begin(Filter(Part.Result, heard.Filter));
                break;
            case AfterResultFilterOnResultExecutingEventData heard:
                Of(heard.ResultExecutingContext)?.EndFilter(heard.ResultExecutingContext.Cancel ? heard.ResultExecutingContext : null);
                break;
            case BeforeResultFilterOnResultExecutedEventData heard:
                Of(heard.ResultExecutedContext)?.Return(Part.Result, heard.Filter, heard.ResultExecutedContext.Exception);
                break;
            case AfterResultFilterOnResultExecutedEventData heard:
                Of(heard.ResultExecutedContext)?.ComeBackTo(Part.Result);
                break;

            case BeforeActionResultEventData heard:
                Of(heard.ActionContext)?.Learn(null);
                Of(heard.ActionContext)?.Begin(Write);
                break;
            case AfterActionResultEventData heard:
                Of(heard.ActionContext)?.EndWriting();
                break;
        }
    }

    private static ActionSteps? Of(ActionContext context) => Of(context.HttpContext);

    private static ActionSteps? Of(HttpContext context) => Exchange.Of(context)?.Action;

    private static StepOptions Guard(IFilterMetadata filter) =>
        WebNames.Describe(filter.GetType(), Layer.Guard, "authorization filter");

    private static StepOptions Filter(Part part, IFilterMetadata filter) =>
        Filters.GetOrAdd((filter.GetType(), part), key => Describe(key.Item1, key.Item2));

    [UnconditionalSuppressMessage("Trimming", "IL2070", Justification = "MVC itself does not work in a trimmed app")]
    private static StepOptions Describe(Type filter, Part part)
    {
        var options = WebNames.Describe(filter, Layer.Middleware, $"{part.ToString().ToLowerInvariant()} filter");
        // One that comes from ActionFilterAttribute is called for all that this can do, and most have code for one of them
        var method = part == Part.Page ? "OnPageHandlerExecut" : part == Part.Exception ? "OnException" : $"On{part}Execut";
        var isWritten = filter
            .GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)
            .Any(each => each.Name.Contains(method, StringComparison.Ordinal) && !WebNames.IsFramework(each.DeclaringType));
        return isWritten ? options : options.Lazy();
    }

    private static StepOptions Method(ActionContext context) =>
        context.ActionDescriptor is ControllerActionDescriptor action
            ? new StepOptions(
                $"{WebNames.NameOf(action.ControllerTypeInfo)}.{action.MethodInfo.Name}",
                Layer.Handler,
                "controller action"
            ).In(action.ControllerTypeInfo.Namespace)
            : new StepOptions(context.ActionDescriptor.DisplayName ?? "action", Layer.Handler, "controller action");

    private static StepOptions Method(HandlerMethodDescriptor handler)
    {
        var page = handler.MethodInfo.DeclaringType;
        var name = page == null ? handler.MethodInfo.Name : $"{WebNames.NameOf(page)}.{handler.MethodInfo.Name}";
        return new StepOptions(name, Layer.Handler, "page handler").In(page?.Namespace);
    }

    private void Begin(StepOptions options, bool binds = false)
    {
        // Without an end, the one before has called what begins now, or was the arguments
        trace.End(open);
        open = trace.Begin(options);
        openAround = null;
        isBinding = binds;
    }

    private void EndOpen(Failure? failure = null)
    {
        trace.End(open, failure);
        open = null;
        isBinding = false;
    }

    /// <summary>A filter that has a result answers the request itself, which is worth knowing however fast it was.</summary>
    private void EndFilter(object? result)
    {
        if (result != null)
        {
            open?.Keep();
        }
        EndOpen();
    }

    /// <summary>What comes after the filters that look at the request, and is over when anything else starts.</summary>
    private void GoOnToBind(object? result)
    {
        EndFilter(result);
        if (result == null)
        {
            Begin(Bind, true);
        }
    }

    /// <summary>The arguments have been read. Says which of them were not accepted.</summary>
    private void Check(ActionContext context)
    {
        if (!isBinding)
        {
            return;
        }
        if (context.ModelState.IsValid)
        {
            EndOpen();
            return;
        }
        var fields = InvalidFields.In(context);
        open?.Describe(Names.Invalid, fields);
        EndOpen(Failure.Refused(fields));
    }

    private void EndMethod(Part part, bool hasThrown)
    {
        hasFailed = hasThrown;
        // The exception comes with one of the next events
        EndOpen(hasThrown ? Failure.Without("Exception", "", _ => true) : null);
        if (!hasThrown)
        {
            ComeBackTo(part);
        }
        else
        {
            BeginAround(part);
        }
    }

    /// <summary>One that returns nothing gives nothing as well when it has thrown.</summary>
    private void EndHandler(HandlerMethodDescriptor handler, object? result)
    {
        if (result == null && handler.MethodInfo.ReturnType is var type && (type == typeof(void) || type == typeof(Task)))
        {
            EndUndecided(Part.Page);
        }
        else
        {
            EndMethod(Part.Page, result == null);
        }
    }

    private void EndWriting() => EndUndecided(Part.Result);

    private void EndUndecided(Part part)
    {
        trace.Stop(open);
        undecided = open;
        open = null;
        BeginAround(part);
    }

    /// <summary>An async filter starts, and calls what is behind it.</summary>
    private void Enter(Part part, IFilterMetadata filter)
    {
        var options = Filter(part, filter);
        Begin(options);
        openAround = new(part, filter, options.Afterwards());
        around.Push(openAround);
    }

    private void Leave(IFilterMetadata filter, Exception? thrown)
    {
        Learn(thrown);
        if (around.TryPeek(out var last) && ReferenceEquals(last.Filter, filter))
        {
            around.Pop();
            ComeBackTo(last.Part);
        }
        else
        {
            EndOpen();
        }
    }

    /// <summary>A filter that has two methods is called for the second time.</summary>
    private void Return(Part part, IFilterMetadata filter, Exception? thrown)
    {
        Learn(thrown);
        var options = Filter(part, filter);
        Begin(part == Part.Exception ? options : options.Afterwards());
    }

    private void Learn(Exception? thrown)
    {
        var isKnown =
            undecided != null || hasFailed || thrown != null && passing != null && Causes.IsSame(thrown, passing);
        undecided?.End(thrown);
        undecided = null;
        if (thrown == null)
        {
            return;
        }
        if (hasFailed)
        {
            hasFailed = false;
            trace.Entry.Learn(thrown);
        }
        if (!isKnown && open != null)
        {
            // Nobody tells that a filter has thrown, so it was whatever is still open
            if (openAround != null && around.TryPeek(out var last) && last == openAround)
            {
                around.Pop();
            }
            EndOpen(Failure.Of(thrown));
        }
        passing = thrown;
    }

    /// <summary>Something is over, and the async filter around it goes on, if there is one.</summary>
    private void ComeBackTo(Part part)
    {
        EndOpen();
        BeginAround(part);
    }

    private void BeginAround(Part part)
    {
        if (around.TryPeek(out var filter) && (filter.Part == part || part == Part.Result && filter.Part == Part.Resource))
        {
            Begin(filter.Afterwards);
            openAround = filter;
        }
    }

    /// <summary>The endpoint is over. Whatever was still open has thrown the exception.</summary>
    public void End(Exception? thrown)
    {
        Learn(thrown);
        EndOpen(thrown == null ? null : Failure.Of(thrown));
        around.Clear();
    }
}

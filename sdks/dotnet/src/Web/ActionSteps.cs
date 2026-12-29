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

    /// <summary>What an async filter is part of, because only those of the same part come back one after the other.</summary>
    private enum Part
    {
        Resource,
        Action,
        Result,
    }

    private sealed record AsyncFilter(Part Part, object Filter, StepOptions Afterwards);

    private readonly Stack<AsyncFilter> around = [];
    private Step? open;
    private bool isBinding;

    /// <summary>The controller threw something, and nobody knows yet what.</summary>
    private bool hasFailed;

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
                Of(heard.ResourceExecutingContext)?.Begin(Filter(heard.Filter));
                break;
            case AfterResourceFilterOnResourceExecutingEventData heard:
                Of(heard.ResourceExecutingContext)?.GoOnToBind(heard.ResourceExecutingContext.Result);
                break;
            case BeforeResourceFilterOnResourceExecutedEventData heard:
                Of(heard.ResourceExecutedContext)?.Return(heard.Filter, heard.ResourceExecutedContext.Exception);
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
                Of(heard.ActionExecutingContext)?.Begin(Filter(heard.Filter));
                break;
            case AfterActionFilterOnActionExecutingEventData heard:
                Of(heard.ActionExecutingContext)?.EndFilter(heard.ActionExecutingContext.Result);
                break;
            case BeforeActionFilterOnActionExecutedEventData heard:
                Of(heard.ActionExecutedContext)?.Return(heard.Filter, heard.ActionExecutedContext.Exception);
                break;
            case AfterActionFilterOnActionExecutedEventData heard:
                Of(heard.ActionExecutedContext)?.ComeBackTo(Part.Action);
                break;

            case BeforeControllerActionMethodEventData heard:
                Of(heard.ActionContext)?.Check(heard.ActionContext);
                Of(heard.ActionContext)?.Begin(Method(heard.ActionContext));
                break;
            case AfterControllerActionMethodEventData heard:
                Of(heard.ActionContext)?.EndMethod(heard.Result == null);
                break;

            case BeforePageFilterOnPageHandlerExecutionEventData heard:
                Of(heard.HandlerExecutionContext)?.Check(heard.HandlerExecutionContext);
                Of(heard.HandlerExecutionContext)?.Enter(Part.Action, heard.Filter);
                break;
            case AfterPageFilterOnPageHandlerExecutionEventData heard:
                Of(heard.HandlerExecutedContext)?.Leave(heard.Filter, heard.HandlerExecutedContext.Exception);
                break;
            case BeforePageFilterOnPageHandlerExecutingEventData heard:
                Of(heard.HandlerExecutingContext)?.Check(heard.HandlerExecutingContext);
                Of(heard.HandlerExecutingContext)?.Begin(Filter(heard.Filter));
                break;
            case AfterPageFilterOnPageHandlerExecutingEventData heard:
                Of(heard.HandlerExecutingContext)?.EndFilter(heard.HandlerExecutingContext.Result);
                break;
            case BeforePageFilterOnPageHandlerExecutedEventData heard:
                Of(heard.HandlerExecutedContext)?.Return(heard.Filter, heard.HandlerExecutedContext.Exception);
                break;
            case AfterPageFilterOnPageHandlerExecutedEventData heard:
                Of(heard.HandlerExecutedContext)?.ComeBackTo(Part.Action);
                break;
            case BeforeHandlerMethodEventData heard:
                Of(heard.ActionContext)?.Check(heard.ActionContext);
                Of(heard.ActionContext)?.Begin(Method(heard.HandlerMethodDescriptor));
                break;
            case AfterHandlerMethodEventData heard:
                Of(heard.ActionContext)?.EndMethod(heard.Result == null);
                break;

            case BeforeExceptionFilterOnException heard:
                Of(heard.ExceptionContext)?.Return(heard.Filter, heard.ExceptionContext.Exception);
                break;
            case AfterExceptionFilterOnExceptionEventData heard:
                Of(heard.ExceptionContext)?.EndFilter(heard.ExceptionContext.Result);
                break;

            case BeforeResultFilterOnResultExecutionEventData heard:
                Of(heard.ResultExecutingContext)?.Enter(Part.Result, heard.Filter);
                break;
            case AfterResultFilterOnResultExecutionEventData heard:
                Of(heard.ResultExecutedContext)?.Leave(heard.Filter, heard.ResultExecutedContext.Exception);
                break;
            case BeforeResultFilterOnResultExecutingEventData heard:
                Of(heard.ResultExecutingContext)?.Begin(Filter(heard.Filter));
                break;
            case AfterResultFilterOnResultExecutingEventData heard:
                Of(heard.ResultExecutingContext)?.EndFilter(heard.ResultExecutingContext.Cancel ? heard.ResultExecutingContext : null);
                break;
            case BeforeResultFilterOnResultExecutedEventData heard:
                Of(heard.ResultExecutedContext)?.Return(heard.Filter, heard.ResultExecutedContext.Exception);
                break;
            case AfterResultFilterOnResultExecutedEventData heard:
                Of(heard.ResultExecutedContext)?.ComeBackTo(Part.Result);
                break;

            case BeforeActionResultEventData heard:
                Of(heard.ActionContext)?.Begin(Write);
                break;
            case AfterActionResultEventData heard:
                Of(heard.ActionContext)?.ComeBackTo(Part.Result);
                break;
        }
    }

    private static ActionSteps? Of(ActionContext context) => Of(context.HttpContext);

    private static ActionSteps? Of(HttpContext context) => Exchange.Of(context)?.Action;

    private static StepOptions Guard(IFilterMetadata filter) =>
        WebNames.Describe(filter.GetType(), Layer.Guard, "authorization filter");

    private static StepOptions Filter(IFilterMetadata filter) =>
        WebNames.Describe(
            filter.GetType(),
            Layer.Middleware,
            filter switch
            {
                IExceptionFilter or IAsyncExceptionFilter => "exception filter",
                IActionFilter or IAsyncActionFilter => "action filter",
                IResourceFilter or IAsyncResourceFilter => "resource filter",
                IPageFilter or IAsyncPageFilter => "page filter",
                _ => "result filter",
            }
        );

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
        EndOpen(Failure.Refused($"Invalid input at {fields.Replace("\n", ", ", StringComparison.Ordinal)}"));
    }

    private void EndMethod(bool hasThrown)
    {
        hasFailed = hasThrown;
        // The exception comes with one of the next events
        EndOpen(hasThrown ? Failure.Without("Exception", "", _ => true) : null);
        if (!hasThrown)
        {
            ComeBackTo(Part.Action);
        }
        else
        {
            BeginAround(Part.Action);
        }
    }

    /// <summary>An async filter starts, and calls what is behind it.</summary>
    private void Enter(Part part, IFilterMetadata filter)
    {
        var options = Filter(filter);
        Begin(options);
        around.Push(new(part, filter, options.Afterwards()));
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
    private void Return(IFilterMetadata filter, Exception? thrown)
    {
        Learn(thrown);
        var options = Filter(filter);
        Begin(filter is IExceptionFilter or IAsyncExceptionFilter ? options : options.Afterwards());
    }

    private void Learn(Exception? thrown)
    {
        if (thrown != null && hasFailed)
        {
            hasFailed = false;
            trace.Entry.Learn(thrown);
        }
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

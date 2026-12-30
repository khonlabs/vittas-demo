using System.Text.Json.Serialization;
using Compiled;
using KhonLabs;

// What works differently in a program that is compiled ahead of time, because nothing can be made while it runs
var builder = WebApplication.CreateSlimBuilder(args);
builder.Services.ConfigureHttpJsonOptions(options => options.SerializerOptions.TypeInfoResolverChain.Insert(0, Shapes.Default));
builder.Services.AddSingleton<IPrices, Prices>();
builder.Services.TraceWithVittas<IPrices>();
builder.Services.AddVittas();
var app = builder.Build();
app.MapGet("/order/{id:int}", async (int id, IPrices prices) =>
{
    var amount = await Vittas.Trace("count", async () => { await Task.Yield(); return id; });
    var size = await Vittas.Trace("measure", async ValueTask<Size> () => { await Task.Yield(); return new Size(2); });
    await Vittas.Job("tell the store", () => Task.Delay(1));
    return new Order(id, await prices.Of(id) * amount * size.Factor);
});
app.MapPost("/order", (Order order) => order);
app.MapGet("/broken", string () => throw new InvalidOperationException("the store is closed"));
app.Run();

namespace Compiled
{
    internal sealed record Order(int Id, decimal Total);

    internal readonly record struct Size(int Factor);

    internal interface IPrices
    {
        Task<decimal> Of(int id);
    }

    internal sealed class Prices : IPrices
    {
        public Task<decimal> Of(int id) => Vittas.Trace("price", () => Task.FromResult(1.5m));
    }

    [JsonSerializable(typeof(Order))]
    internal sealed partial class Shapes : JsonSerializerContext;
}

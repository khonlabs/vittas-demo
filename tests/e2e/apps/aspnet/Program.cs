var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<OrderService>();
var app = builder.Build();
app.UseMiddleware<RequireUser>();
app.MapGet("/orders/{id:int}", (int id, OrderService orders) => orders.FindAsync(id));
app.Run();

class RequireUser(RequestDelegate next)
{
    public Task InvokeAsync(HttpContext context) => next(context);
}

class OrderService
{
    public async Task<object> FindAsync(int id)
    {
        await Task.Delay(20);
        return new { id };
    }
}

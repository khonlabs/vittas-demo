using Dapper;
using Npgsql;
using Shop.Billing;
using Shop.Catalog;
using Shop.Clients;
using Shop.Orders;
using Shop.Users;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddVittas();
var database = Environment.GetEnvironmentVariable("DATABASE");
builder.Services.AddSingleton(NpgsqlDataSource.Create($"Host=127.0.0.1;Username=vittas;Password=vittas;Database={database}"));
builder.Services.AddHttpClient<UpstreamClient>(client => client.Timeout = TimeSpan.FromMilliseconds(400));
builder.Services.AddScoped<Pricing>().AddScoped<OrderService>().AddScoped<UserRepository>().AddScoped<CatalogService>().AddScoped<BillingService>();
var app = builder.Build();

await using (var connection = await app.Services.GetRequiredService<NpgsqlDataSource>().OpenConnectionAsync())
    await connection.ExecuteAsync("""
        CREATE TABLE IF NOT EXISTS net_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE);
        CREATE TABLE IF NOT EXISTS net_customers (id uuid PRIMARY KEY, email text);
        CREATE TABLE IF NOT EXISTS net_profiles (id uuid PRIMARY KEY, name text);
        CREATE TABLE IF NOT EXISTS net_invoices (id uuid PRIMARY KEY, total int);
        CREATE TABLE IF NOT EXISTS net_deposits (amount numeric(8, 2));
        """);

app.MapGet("/version", () => "2"); //v2
app.MapGet("/health", () => "ok");
app.MapPost("/orders", (Order order, OrderService orders) => orders.CreateAsync(order));
app.MapPost("/cart/preview", (Order order, OrderService orders) => orders.Preview(order));
app.MapPost("/installments", (Body body, Pricing pricing) => pricing.Installment(body.Months));
app.MapGet("/orders/{id}", (string id, OrderService orders) => orders.FindAsync(id));
app.MapPost("/orders/{id}/cancel", (string id, OrderService orders) => orders.CancelAsync(id));
app.MapPost("/orders/{id}/ship", (string id, Body body, OrderService orders) => orders.Ship(id, body.State!));
app.MapGet("/orders/{id}/tracking", (string id, string status, OrderService orders) => orders.TrackAsync(status));
app.MapPost("/users", (Body body, UserRepository users) => users.CreateAsync(body.Email!));
app.MapGet("/users/{id}", (string id, UserRepository users) => users.FindAsync(id));
app.MapGet("/users/{id}/coupons", (string id, UserRepository users) => users.CouponsAsync(id));
app.MapPost("/settings", (Body body, UserRepository users) => users.Settings(body.Raw!));
app.MapGet("/stock", (string status, CatalogService catalog) => catalog.StockAsync(status));
app.MapGet("/recommendations", (CatalogService catalog) => catalog.RecommendAsync());
app.MapGet("/home", async (CatalogService catalog) => new { recommended = await catalog.RecommendAsync() });
app.MapGet("/images/{name}", (string name, CatalogService catalog) => catalog.Image(name));
app.MapGet("/accounts/{id}/page", (string id, CatalogService catalog) => catalog.Page(id));
app.MapGet("/me/wishlist", (HttpContext context) =>
{
    var session = (Session?)context.Items["session"];
    return new { owner = session.User, items = Array.Empty<int>() };
});
app.MapGet("/me/reviews", (HttpContext context) =>
{
    var session = (Session?)context.Items["session"];
    return new { author = session.User, reviews = Array.Empty<int>() };
});
app.MapGet("/slow", (CatalogService catalog) => catalog.PartnerAsync());
app.MapPost("/transfers", (Body body, BillingService billing) => billing.Transfer(body.Balance, (int)body.Amount));
app.MapPost("/transfers/schedule", (Body body, BillingService billing) => billing.Schedule(body.Balance, (int)body.Amount));
app.MapGet("/fee/{currency}", (string currency, Pricing pricing) => pricing.Fee(currency));
app.MapGet("/quote/{room}", (string room, CatalogService catalog) => catalog.Rate(room));
app.MapGet("/compare/{room}", (string room, CatalogService catalog) => catalog.Compare(room));
app.MapPost("/move", (Body body, CatalogService catalog) => catalog.Move(body.RoomId, body.GuestId));
app.MapGet("/limit/{phone}", (string phone, BillingService billing) => billing.Limit(phone));
app.MapGet("/profile/{id}", (string id, UserRepository users) => users.ProfileAsync(id));
app.MapGet("/invoices/{id}", (string id, BillingService billing) => billing.InvoiceAsync(id));
app.MapGet("/customers/{id}", (string id, UserRepository users) => users.CustomerAsync(id));
app.MapGet("/export/csv", (CatalogService catalog) => catalog.ExportCsv());
app.MapGet("/export/pdf", (CatalogService catalog) => catalog.ExportPdf());
app.MapGet("/average", (BillingService billing) => billing.Average([]));
app.MapPost("/deposit", (Body body, BillingService billing) => billing.DepositAsync(body.Amount));
app.MapGet("/notify/{id}", (string id, BillingService billing) => billing.Notify(id));
app.MapGet("/receipt/{id}", (string id, BillingService billing) => billing.Receipt(new() { ["rate"] = id }));
app.MapGet("/time", (string zone, CatalogService catalog) => catalog.Time(zone));
app.MapGet("/expiry/{text}", (string text, CatalogService catalog) => catalog.Expiry(text));
app.Run($"http://127.0.0.1:{Environment.GetEnvironmentVariable("PORT")}");

record Body(string? Email, string? Raw, string? State, int Months, int Balance, long Amount, string? RoomId, string? GuestId);
record Session(string User);

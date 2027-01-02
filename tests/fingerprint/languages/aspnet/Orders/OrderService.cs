using Shop.Clients;

namespace Shop.Orders;

public record Order(string Sku, int Quantity, double Price, string Coupon);
public class OrderNotFoundException(string id) : Exception($"Order {id} not found");
public class CartLockedException : Exception; //v2
public class OutOfStockException(int left, string sku) : Exception($"Only {left} left of {sku}");

public class OrderService(Pricing pricing, UpstreamClient client)
{
    private const int InStock = 10;

    public async Task<double> CreateAsync(Order order)
    {
        var total = Preview(order); //v1
        var total = TotalOf(order); //v2
        await ReserveAsync(order);
        return total;
    }

    private double TotalOf(Order order) //v2
    { //v2
        var net = Preview(order); //v2
        return net + pricing.Vat(net); //v2
    } //v2

    public double Preview(Order order)
    {
        var total = order.Price * order.Quantity;
        return order.Coupon == "" ? total : pricing.ApplyCoupon(total, order.Coupon);
    }

    private async Task ReserveAsync(Order order)
    {
        await Task.Yield();
        if (order.Quantity > InStock) throw new OutOfStockException(InStock, order.Sku);
    }

    public async Task<Order> FindAsync(string id)
    {
        await Task.Yield();
        throw new OrderNotFoundException(id);
    }

    public Task CancelAsync(string id) => FindAsync(id);

    public void Ship(string id, string state)
    {
        if (state != "paid") throw new InvalidOperationException($"Cannot ship an order that is {state}");
    }

    public Task<Dictionary<string, object>> TrackAsync(string status) =>
        client.GetJsonAsync($"{Environment.GetEnvironmentVariable("UPSTREAM_URL")}/{status}");
}

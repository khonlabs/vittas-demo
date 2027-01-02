namespace Shop.Orders;

public record Coupon(string Code, double Rate);

public class Pricing
{
    private static readonly Dictionary<string, Coupon> Coupons = new() { ["WELCOME"] = new("WELCOME", 0.1) };
    private static readonly Dictionary<string, double> Fees = new() { ["THB"] = 0, ["EUR"] = 0.02 };
    private static readonly int[] Steps = [3, 6, 12];

    public double Vat(double total) => total * 0.07; //v2

    public double ApplyCoupon(double total, string code)
    {
        var coupon = Coupons.GetValueOrDefault(code);
        return total * (1 - coupon.Rate);
    }

    public double Fee(string currency)
    {
        if (!Fees.TryGetValue(currency, out var fee)) throw new ArgumentException($"Unsupported currency {currency}");
        return fee;
    }

    public int Installment(int months)
    {
        var digits = months / 6;
        return Steps[digits];
    }
}

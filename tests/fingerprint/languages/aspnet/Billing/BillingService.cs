using Dapper;
using Npgsql;

namespace Shop.Billing;

public class InsufficientFundsException(int balance, int amount) : Exception($"Balance {balance} is less than {amount}");

public class BillingService(NpgsqlDataSource source)
{
    public void Refund() { } //v2

    private static void Debit(int balance, int amount)
    {
        if (amount > balance) throw new InsufficientFundsException(balance, amount);
    }

    public void Transfer(int balance, int amount) => Debit(balance, amount);

    public void Schedule(int balance, int amount) => Debit(balance, amount);

    public void Limit(string phone) => throw new InvalidOperationException($"Daily limit reached for {phone}");

    public async Task<int> InvoiceAsync(string id)
    {
        await using var connection = await source.OpenConnectionAsync();
        return await connection.QuerySingleAsync<int>("SELECT total FROM net_invoices WHERE id = @id::uuid", new { id });
    }

    public int Average(List<int> amounts) => amounts.Sum() / amounts.Count;

    public async Task DepositAsync(long amount)
    {
        await using var connection = await source.OpenConnectionAsync();
        await connection.ExecuteAsync("INSERT INTO net_deposits (amount) VALUES (@amount)", new { amount });
    }

    public void Notify(string id)
    {
        var attempts = 3;
        throw new InvalidOperationException($"Gave up after {attempts} attempts: mailbox of user {id} is full");
    }

    public double Receipt(Dictionary<string, object> values) => (double)values["rate"] * 1.07;
}

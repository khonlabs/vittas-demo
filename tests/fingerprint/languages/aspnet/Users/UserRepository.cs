using System.Text.Json;
using Dapper;
using Npgsql;

namespace Shop.Users;

public class ProfileException(string id, Exception cause) : Exception($"Could not load profile {id}", cause);

public class UserRepository(NpgsqlDataSource source)
{
    private static string Normalize(string email) => email.Trim().ToLowerInvariant(); //v2

    public async Task<Guid> CreateAsync(string email)
    {
        await using var connection = await source.OpenConnectionAsync();
        return await connection.QuerySingleAsync<Guid>("INSERT INTO net_users (email) VALUES (@email) RETURNING id", new { email }); //v1
        return await connection.QuerySingleAsync<Guid>("INSERT INTO net_users (email) VALUES (@email) RETURNING id", new { email = Normalize(email) }); //v2
    }

    public async Task<string> FindAsync(string id)
    {
        await using var connection = await source.OpenConnectionAsync();
        return await connection.QuerySingleAsync<string>("SELECT email FROM net_users WHERE id = @id::uuid", new { id });
    }

    public async Task<string> CouponsAsync(string id)
    {
        await using var connection = await source.OpenConnectionAsync();
        return await connection.QuerySingleAsync<string>("SELECT code FROM net_user_coupons WHERE user_id = @id", new { id });
    }

    public async Task<string> CustomerAsync(string id)
    {
        await using var connection = await source.OpenConnectionAsync();
        return await connection.QuerySingleAsync<string>("SELECT email FROM net_customers WHERE id = @id::uuid", new { id });
    }

    public async Task<string> ProfileAsync(string id)
    {
        await using var connection = await source.OpenConnectionAsync();
        try
        {
            return await connection.QuerySingleAsync<string>("SELECT name FROM net_profiles WHERE id = @id::uuid", new { id });
        }
        catch (Exception error)
        {
            throw new ProfileException(id, error);
        }
    }

    public Dictionary<string, object> Settings(string raw) => JsonSerializer.Deserialize<Dictionary<string, object>>(raw)!;
}

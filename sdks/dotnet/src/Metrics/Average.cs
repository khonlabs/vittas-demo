namespace KhonLabs.VittasSdk.Metrics;

/// <summary>
/// The average of everything since the last time it was read. Metrics are sent every 30 seconds, and a look that rare
/// would miss a rush of a few seconds.
/// </summary>
internal sealed class Average
{
    private readonly Lock gate = new();
    private double sum;
    private int count;

    public void Add(double value)
    {
        lock (gate)
        {
            sum += value;
            count++;
        }
    }

    public double? Next()
    {
        lock (gate)
        {
            double? average = count == 0 ? null : sum / count;
            sum = 0;
            count = 0;
            return average;
        }
    }
}

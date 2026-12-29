namespace KhonLabs.VittasSdk.Send;

/// <summary>What is packed and waits to be sent.</summary>
/// <param name="bytes">Never change, so sending them twice is safe: Vittas knows the bytes that it already has.</param>
internal sealed class Batch(ReadOnlyMemory<byte> bytes, int count)
{
    public ReadOnlyMemory<byte> Bytes => bytes;

    /// <summary>How many items are in it.</summary>
    public int Count => count;

    /// <summary>How many came right after it and were dropped. They are over when this batch is.</summary>
    public long Followers { get; set; }
}

/// <summary>How much may wait.</summary>
/// <param name="Items">
/// Above this, new ones are dropped. That is better than using memory without end while the app measures faster than one
/// thread can pack.
/// </param>
/// <param name="Weight">The same for how large they are.</param>
/// <param name="Bytes">
/// Enough for about 200,000 steps, because they are compressed. Dropping new data is better than using memory without end.
/// </param>
internal sealed record Limits(int Items, long Weight, long Bytes)
{
    public static readonly Limits Usual = new(8_192, 32 * 1024 * 1024, 16 * 1024 * 1024);
}

/// <summary>One kind of data on its way from the app to Vittas, first in and first out.</summary>
/// <remarks>
/// An item is in one of three places: collected, in the hands of the thread that packs, or in a batch that waits until
/// Vittas has it. Every method here is one step under the lock, and none of them waits or calls code of the app.
/// <c>formal/Lane.tla</c> has the same steps, and a test compares both in every order that threads can take them.
/// </remarks>
/// <param name="gate">The lock, which all lanes share, so one thread can wait for any of them.</param>
internal sealed class Lane(object gate, Signal signal, Limits limits)
{
    private List<IItem> collected = [];
    private long weight;
    private int inHand;
    private readonly Queue<Batch> waiting = [];
    private long waitingBytes;
    private Batch? newest;

    public Signal Signal => signal;

    /// <summary>How many items were ever taken in.</summary>
    public long Accepted { get; private set; }

    /// <summary>
    /// How many of them need no more work, because Vittas has them or they were given up. These are always the oldest.
    /// </summary>
    public long Settled { get; private set; }

    /// <summary>How many items found no room, since the last time someone asked.</summary>
    public long Dropped { get; private set; }

    public int Collected => collected.Count;
    public long Weight => weight;
    public int InHand => inHand;
    public IEnumerable<Batch> Waiting => waiting;

    /// <summary>Takes in an item, or says no when too much is waiting.</summary>
    /// <param name="isEssential">There is still room for it when there is none for the others.</param>
    public bool Add(IItem item, bool isEssential = false)
    {
        lock (gate)
        {
            var share = isEssential ? 2 : 1;
            if (collected.Count >= share * limits.Items || weight >= share * limits.Weight)
            {
                Dropped++;
                return false;
            }
            collected.Add(item);
            weight += item.Weight;
            Accepted++;
            return true;
        }
    }

    /// <summary>Gives everything collected to the one thread that packs. It has to hand back all of it.</summary>
    public IReadOnlyList<IItem> Take()
    {
        lock (gate)
        {
            var taken = collected;
            inHand += taken.Count;
            collected = [];
            weight = 0;
            return taken;
        }
    }

    /// <summary>Hands back the oldest items as a batch, or without one when they could not be packed.</summary>
    public void Post(int count, ReadOnlyMemory<byte>? bytes)
    {
        lock (gate)
        {
            inHand -= count;
            if (bytes is { } packed && waitingBytes + packed.Length <= limits.Bytes)
            {
                newest = new Batch(packed, count);
                waiting.Enqueue(newest);
                waitingBytes += packed.Length;
                return;
            }
            Dropped += bytes == null ? 0 : count;
            if (newest == null)
            {
                Settled += count;
            }
            else
            {
                newest.Followers += count;
            }
        }
    }

    /// <summary>The oldest batch, which stays here while it is on its way.</summary>
    public Batch? First()
    {
        lock (gate)
        {
            return waiting.TryPeek(out var batch) ? batch : null;
        }
    }

    /// <summary>The oldest batch has arrived, or never will.</summary>
    public void Settle()
    {
        lock (gate)
        {
            var batch = waiting.Dequeue();
            waitingBytes -= batch.Bytes.Length;
            Settled += batch.Count + batch.Followers;
            if (waiting.Count == 0)
            {
                newest = null;
            }
        }
    }

    public long TakeDropped()
    {
        lock (gate)
        {
            var dropped = Dropped;
            Dropped = 0;
            return dropped;
        }
    }
}

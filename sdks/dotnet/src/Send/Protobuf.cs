using System.Buffers.Binary;
using System.Numerics;
using System.Text;

namespace KhonLabs.VittasSdk.Send;

/// <summary>
/// Writes the format of Protocol Buffers, which OpenTelemetry sends its data in. Each value follows the number of its
/// field in the schema.
/// </summary>
internal sealed class Protobuf
{
    /// <summary>What the last three bits in front of a value say about its form.</summary>
    private const int Varint = 0;
    private const int EightBytes = 1;
    private const int WithLength = 2;
    private const int FourBytes = 5;

    private const int UsualSize = 16_384;

    /// <summary>A single batch that was larger than usual should not keep its memory for good.</summary>
    private const int LargestKept = 4 * 1024 * 1024;

    private byte[] bytes = new byte[UsualSize];

    public int Size { get; private set; }

    /// <summary>Forgets everything after this size, such as the first half of something that failed.</summary>
    public void CutTo(int earlier) => Size = earlier;

    /// <summary>Starts over, and uses the same memory again.</summary>
    public void Clear()
    {
        Size = 0;
        if (bytes.Length > LargestKept)
        {
            bytes = new byte[UsualSize];
        }
    }

    public ReadOnlySpan<byte> Written => bytes.AsSpan(0, Size);

    public void Number(int field, long value)
    {
        Write((ulong)field << 3 | Varint);
        Write((ulong)value);
    }

    public void Signed(int field, int value) => Number(field, (uint)(value << 1 ^ value >> 31));

    public void Fixed(int field, long value)
    {
        Write((ulong)field << 3 | EightBytes);
        BinaryPrimitives.WriteInt64LittleEndian(Room(8), value);
    }

    public void Flags(int field, uint value)
    {
        Write((ulong)field << 3 | FourBytes);
        BinaryPrimitives.WriteUInt32LittleEndian(Room(4), value);
    }

    public void Real(int field, double value) => Fixed(field, BitConverter.DoubleToInt64Bits(value));

    /// <summary>Half of an emoji becomes a question mark, because a receiver refuses all of a batch for it.</summary>
    public void Text(int field, string value)
    {
        Write((ulong)field << 3 | WithLength);
        var length = Encoding.UTF8.GetByteCount(value);
        Write((ulong)length);
        Encoding.UTF8.GetBytes(value, Room(length));
    }

    public void Bytes(int field, ReadOnlySpan<byte> value)
    {
        Write((ulong)field << 3 | WithLength);
        Write((ulong)value.Length);
        value.CopyTo(Room(value.Length));
    }

    /// <summary>Numbers one after the other, in a single field.</summary>
    public void Numbers(int field, IEnumerable<long> values) =>
        Message(
            field,
            () =>
            {
                foreach (var value in values)
                {
                    Write((ulong)value);
                }
            }
        );

    /// <summary>A value that has fields of its own.</summary>
    public void Message(int field, Action content)
    {
        Write((ulong)field << 3 | WithLength);
        var start = Size;
        content();
        // The length goes in front, and is only known now
        var length = Size - start;
        var room = SizeOf(length);
        Room(room);
        Array.Copy(bytes, start, bytes, start + room, length);
        Size = start;
        Write((ulong)length);
        Size += length;
    }

    private void Write(ulong value)
    {
        while (value > 0x7F)
        {
            Room(1)[0] = (byte)(value | 0x80);
            value >>= 7;
        }
        Room(1)[0] = (byte)value;
    }

    private static int SizeOf(int value) => (BitOperations.Log2((uint)value | 1) + 7) / 7;

    private Span<byte> Room(int more)
    {
        if (Size + more > bytes.Length)
        {
            Array.Resize(ref bytes, Math.Max(Size + more, bytes.Length * 2));
        }
        Size += more;
        return bytes.AsSpan(Size - more, more);
    }
}

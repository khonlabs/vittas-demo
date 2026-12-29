package io.github.khonlabs.vittas.internal.send;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Writes the format of Protocol Buffers, which OpenTelemetry sends its data in. Each value follows
 * the number of its field in the schema.
 */
final class Protobuf {

  /** What the last three bits in front of a value say about its form. */
  private static final int VARINT = 0;

  private static final int EIGHT_BYTES = 1;
  private static final int WITH_LENGTH = 2;
  private static final int FOUR_BYTES = 5;

  private byte[] bytes = new byte[16_384];
  private int size;

  int size() {
    return size;
  }

  /** Forgets everything after this size, such as the first half of something that failed. */
  void cutTo(int earlier) {
    size = earlier;
  }

  byte[] toBytes() {
    return Arrays.copyOf(bytes, size);
  }

  void number(int field, long value) {
    varint((long) field << 3 | VARINT);
    varint(value);
  }

  void signed(int field, int value) {
    number(field, Integer.toUnsignedLong(value << 1 ^ value >> 31));
  }

  void fixed(int field, long value) {
    varint((long) field << 3 | EIGHT_BYTES);
    littleEndian(value, 8);
  }

  void fixed(int field, int value) {
    varint((long) field << 3 | FOUR_BYTES);
    littleEndian(value, 4);
  }

  void real(int field, double value) {
    fixed(field, Double.doubleToRawLongBits(value));
  }

  void text(int field, String value) {
    bytes(field, value.getBytes(StandardCharsets.UTF_8));
  }

  void bytes(int field, byte[] value) {
    varint((long) field << 3 | WITH_LENGTH);
    varint(value.length);
    makeRoom(value.length);
    System.arraycopy(value, 0, bytes, size, value.length);
    size += value.length;
  }

  /** Numbers one after the other, in a single field. */
  void numbers(int field, Iterable<Long> values) {
    message(field, () -> values.forEach(this::varint));
  }

  /** A value that has fields of its own. */
  void message(int field, Runnable content) {
    varint((long) field << 3 | WITH_LENGTH);
    int start = size;
    content.run();
    // The length goes in front, and is only known now
    int length = size - start;
    int room = sizeOf(length);
    makeRoom(room);
    System.arraycopy(bytes, start, bytes, start + room, length);
    size = start;
    varint(length);
    size += length;
  }

  private void varint(long value) {
    makeRoom(10);
    long rest = value;
    while ((rest & ~0x7FL) != 0) {
      bytes[size++] = (byte) (rest | 0x80);
      rest >>>= 7;
    }
    bytes[size++] = (byte) rest;
  }

  private static int sizeOf(int value) {
    return (38 - Integer.numberOfLeadingZeros(value | 1)) / 7;
  }

  private void littleEndian(long value, int count) {
    makeRoom(count);
    for (int index = 0; index < count; index++) {
      bytes[size++] = (byte) (value >>> 8 * index);
    }
  }

  private void makeRoom(int more) {
    if (size + more > bytes.length) {
      bytes = Arrays.copyOf(bytes, Math.max(size + more, bytes.length * 2));
    }
  }
}

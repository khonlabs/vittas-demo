package io.github.khonlabs.vittas.internal.web;

import jakarta.servlet.ServletOutputStream;
import jakarta.servlet.WriteListener;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpServletResponseWrapper;
import java.io.FilterWriter;
import java.io.IOException;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;

/**
 * Counts how much the app writes. Everything goes straight through to the server, and nothing is
 * kept here.
 */
final class CountedResponse extends HttpServletResponseWrapper {

  private final Exchange exchange;
  private ServletOutputStream stream;
  private PrintWriter writer;

  CountedResponse(HttpServletResponse response, Exchange exchange) {
    super(response);
    this.exchange = exchange;
  }

  @Override
  public ServletOutputStream getOutputStream() throws IOException {
    ServletOutputStream real = super.getOutputStream();
    if (stream == null) {
      stream = new CountedStream(real);
    }
    return stream;
  }

  @Override
  public PrintWriter getWriter() throws IOException {
    PrintWriter real = super.getWriter();
    if (writer == null) {
      writer = new PassingWriter(real);
    }
    return writer;
  }

  @Override
  public void flushBuffer() throws IOException {
    exchange.flushes();
    super.flushBuffer();
  }

  @Override
  public void resetBuffer() {
    super.resetBuffer();
    exchange.forgetWritten();
  }

  @Override
  public void reset() {
    super.reset();
    exchange.forgetWritten();
    // The app can choose again between bytes and text
    stream = null;
    writer = null;
  }

  @Override
  public void sendError(int status) throws IOException {
    super.sendError(status);
    exchange.leaveToServer();
  }

  @Override
  public void sendError(int status, String message) throws IOException {
    super.sendError(status, message);
    exchange.leaveToServer();
  }

  @Override
  public void sendRedirect(String location) throws IOException {
    super.sendRedirect(location);
    exchange.forgetWritten();
  }

  private final class CountedStream extends ServletOutputStream {

    private final ServletOutputStream real;

    CountedStream(ServletOutputStream real) {
      this.real = real;
    }

    @Override
    public void write(int value) throws IOException {
      real.write(value);
      exchange.wrote(1);
    }

    @Override
    public void write(byte[] bytes, int from, int length) throws IOException {
      real.write(bytes, from, length);
      exchange.wrote(length);
    }

    @Override
    public void flush() throws IOException {
      exchange.flushes();
      real.flush();
    }

    @Override
    public void close() throws IOException {
      exchange.flushes();
      real.close();
    }

    @Override
    public boolean isReady() {
      return real.isReady();
    }

    @Override
    public void setWriteListener(WriteListener listener) {
      real.setWriteListener(listener);
    }
  }

  /** A server never throws from its writer, and only tells about a lost connection when asked. */
  private final class PassingWriter extends PrintWriter {

    private final PrintWriter real;

    PassingWriter(PrintWriter real) {
      super(new CountedWriter(real));
      this.real = real;
    }

    @Override
    public boolean checkError() {
      // Asking sends what was written
      exchange.flushes();
      return real.checkError();
    }

    /** Jetty writes numbers and dates in the language of the answer, and others in that of Java. */
    @Override
    public PrintWriter format(String format, Object... arguments) {
      return hasOwnFormat()
          ? format(getLocale(), format, arguments)
          : super.format(format, arguments);
    }

    private boolean hasOwnFormat() {
      try {
        return real.getClass().getMethod("format", String.class, Object[].class).getDeclaringClass()
            != PrintWriter.class;
      } catch (NoSuchMethodException impossible) {
        return false;
      }
    }
  }

  private final class CountedWriter extends FilterWriter {

    private final boolean isUnicode;

    CountedWriter(PrintWriter real) {
      super(real);
      isUnicode = StandardCharsets.UTF_8.name().equalsIgnoreCase(getCharacterEncoding());
    }

    @Override
    public void write(int letter) throws IOException {
      super.write(letter);
      exchange.wrote(sizeOf((char) letter));
    }

    @Override
    public void write(char[] letters, int from, int length) throws IOException {
      super.write(letters, from, length);
      long size = 0;
      for (int index = from; index < from + length; index++) {
        size += sizeOf(letters[index]);
      }
      exchange.wrote(size);
    }

    @Override
    public void write(String text, int from, int length) throws IOException {
      super.write(text, from, length);
      long size = 0;
      for (int index = from; index < from + length; index++) {
        size += sizeOf(text.charAt(index));
      }
      exchange.wrote(size);
    }

    @Override
    public void flush() throws IOException {
      exchange.flushes();
      super.flush();
    }

    @Override
    public void close() throws IOException {
      exchange.flushes();
      super.close();
    }

    /** How many bytes the server makes of it. A pair of surrogates becomes four. */
    private int sizeOf(char letter) {
      if (!isUnicode || letter < 0x80) {
        return 1;
      }
      return letter < 0x800 || Character.isSurrogate(letter) ? 2 : 3;
    }
  }
}

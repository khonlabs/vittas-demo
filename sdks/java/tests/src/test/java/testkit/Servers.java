package testkit;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import org.junit.jupiter.api.Assumptions;

/** Programs that some tests need and that cannot run inside of them. */
public final class Servers {

  private Servers() {}

  /**
   * Skips the tests when the program does not run on this computer. In CI it has to be there, so
   * they fail instead.
   */
  public static void need(int port) {
    Assumptions.assumeTrue(
        System.getenv("CI") != null || isRunning(port), "Nothing listens on port " + port);
  }

  private static boolean isRunning(int port) {
    try (Socket socket = new Socket()) {
      socket.connect(new InetSocketAddress("127.0.0.1", port), 1_000);
      return true;
    } catch (IOException nobodyThere) {
      return false;
    }
  }
}

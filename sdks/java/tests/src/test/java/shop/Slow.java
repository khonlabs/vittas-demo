package shop;

/** Work that takes long enough to be worth a step. */
final class Slow {

  private Slow() {}

  static void work() {
    try {
      Thread.sleep(3);
    } catch (InterruptedException stopped) {
      Thread.currentThread().interrupt();
    }
  }
}

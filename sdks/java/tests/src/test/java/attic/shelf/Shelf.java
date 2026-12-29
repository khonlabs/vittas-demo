package attic.shelf;

/** Has a method that only its own package can call, and no other package can replace. */
public abstract class Shelf {

  private final String label;

  protected Shelf(String label) {
    this.label = label;
  }

  String label() {
    return label;
  }

  public static String read(Shelf shelf) {
    return shelf.label();
  }
}

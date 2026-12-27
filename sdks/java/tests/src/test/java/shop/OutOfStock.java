package shop;

public class OutOfStock extends RuntimeException {

  public OutOfStock(int id) {
    super("Order " + id + " cannot be filled");
  }
}

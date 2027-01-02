package com.acme.shop.orders;

import com.acme.shop.client.UpstreamClient;
import java.util.Map;
import org.springframework.stereotype.Service;

@Service
public class OrderService {
  public record Order(String sku, int quantity, double price, String coupon) {}

  static class OrderNotFoundException extends RuntimeException {
    OrderNotFoundException(String id) {
      super("Order " + id + " not found");
    }
  }

  static class CartLockedException extends RuntimeException {} //v2

  static class OutOfStockException extends RuntimeException {
    OutOfStockException(String sku) {
      super("Only " + IN_STOCK + " left of " + sku);
    }
  }

  private static final int IN_STOCK = 10;
  private final Pricing pricing;
  private final UpstreamClient client;

  OrderService(Pricing pricing, UpstreamClient client) {
    this.pricing = pricing;
    this.client = client;
  }

  public double create(Order order) {
    double total = preview(order); //v1
    double total = totalOf(order); //v2
    reserve(order);
    return total;
  }

  private double totalOf(Order order) { //v2
    double net = preview(order); //v2
    return net + pricing.vat(net); //v2
  } //v2

  public double preview(Order order) {
    double total = order.price() * order.quantity();
    return order.coupon().isEmpty() ? total : pricing.applyCoupon(total, order.coupon());
  }

  private void reserve(Order order) {
    if (order.quantity() > IN_STOCK) throw new OutOfStockException(order.sku());
  }

  public Order find(String id) {
    throw new OrderNotFoundException(id);
  }

  public void cancel(String id) {
    find(id);
  }

  public void ship(String id, String state) {
    if (!state.equals("paid")) throw new IllegalStateException("Cannot ship an order that is " + state);
  }

  public Map<?, ?> track(String status) {
    return client.getJson(System.getenv("UPSTREAM_URL") + "/" + status);
  }
}

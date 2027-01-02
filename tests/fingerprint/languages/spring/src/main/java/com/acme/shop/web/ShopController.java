package com.acme.shop.web;

import com.acme.shop.billing.BillingService;
import com.acme.shop.catalog.CatalogService;
import com.acme.shop.orders.OrderService;
import com.acme.shop.orders.Pricing;
import com.acme.shop.users.UserRepository;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
class ShopController {
  record Body(String email, String raw, String state, Integer months, Integer balance, Long amount, String roomId, String guestId) {}

  record Session(String user) {}

  private final OrderService orders;
  private final Pricing pricing;
  private final UserRepository users;
  private final CatalogService catalog;
  private final BillingService billing;

  ShopController(OrderService orders, Pricing pricing, UserRepository users, CatalogService catalog, BillingService billing) {
    this.orders = orders;
    this.pricing = pricing;
    this.users = users;
    this.catalog = catalog;
    this.billing = billing;
  }

  @GetMapping("/version") //v2
  String version() { //v2
    return "2"; //v2
  } //v2

  @GetMapping("/health")
  String health() {
    return "ok";
  }

  @PostMapping("/orders")
  double createOrder(@RequestBody OrderService.Order order) {
    return orders.create(order);
  }

  @PostMapping("/cart/preview")
  double preview(@RequestBody OrderService.Order order) {
    return orders.preview(order);
  }

  @PostMapping("/installments")
  int installments(@RequestBody Body body) {
    return pricing.installment(body.months());
  }

  @GetMapping("/orders/{id}")
  Object findOrder(@PathVariable String id) {
    return orders.find(id);
  }

  @PostMapping("/orders/{id}/cancel")
  void cancelOrder(@PathVariable String id) {
    orders.cancel(id);
  }

  @PostMapping("/orders/{id}/ship")
  void shipOrder(@PathVariable String id, @RequestBody Body body) {
    orders.ship(id, body.state());
  }

  @GetMapping("/orders/{id}/tracking")
  Object track(@PathVariable String id, @RequestParam String status) {
    return orders.track(status);
  }

  @PostMapping("/users")
  String createUser(@RequestBody Body body) {
    return users.create(body.email());
  }

  @GetMapping("/users/{id}")
  String findUser(@PathVariable String id) {
    return users.find(id);
  }

  @GetMapping("/users/{id}/coupons")
  String coupons(@PathVariable String id) {
    return users.coupons(id);
  }

  @PostMapping("/settings")
  Object settings(@RequestBody Body body) {
    return users.settings(body.raw());
  }

  @GetMapping("/stock")
  Object stock(@RequestParam String status) {
    return catalog.stock(status);
  }

  @GetMapping("/recommendations")
  Object recommendations() {
    return catalog.recommend();
  }

  @GetMapping("/home")
  Object home() {
    return Map.of("recommended", catalog.recommend());
  }

  @GetMapping("/images/{name}")
  byte[] image(@PathVariable String name) throws IOException {
    return catalog.image(name);
  }

  @GetMapping("/accounts/{id}/page")
  int page(@PathVariable String id) {
    return catalog.page(id);
  }

  @GetMapping("/breadcrumb/{name}")
  Object breadcrumb(@PathVariable String name) {
    var category = new CatalogService.Category();
    category.name = name;
    category.parent = category;
    return Map.of("breadcrumb", catalog.breadcrumb(category));
  }

  @GetMapping("/me/wishlist")
  Object wishlist(HttpServletRequest request) {
    Session session = (Session) request.getAttribute("session");
    return Map.of("owner", session.user(), "items", List.of());
  }

  @GetMapping("/me/reviews")
  Object reviews(HttpServletRequest request) {
    Session session = (Session) request.getAttribute("session");
    return Map.of("author", session.user(), "reviews", List.of());
  }

  @GetMapping("/slow")
  Object slow() {
    return catalog.partner();
  }

  @PostMapping("/transfers")
  void transfer(@RequestBody Body body) {
    billing.transfer(body.balance(), body.amount().intValue());
  }

  @PostMapping("/transfers/schedule")
  void schedule(@RequestBody Body body) {
    billing.schedule(body.balance(), body.amount().intValue());
  }

  @GetMapping("/fee/{currency}")
  double fee(@PathVariable String currency) {
    return pricing.fee(currency);
  }

  @GetMapping("/quote/{room}")
  int quote(@PathVariable String room) {
    return catalog.rate(room);
  }

  @GetMapping("/compare/{room}")
  int compare(@PathVariable String room) {
    return catalog.compare(room);
  }

  @PostMapping("/move")
  int move(@RequestBody Body body) {
    return catalog.move(body.roomId(), body.guestId());
  }

  @GetMapping("/limit/{phone}")
  void limit(@PathVariable String phone) {
    billing.limit(phone);
  }

  @GetMapping("/profile/{id}")
  String profile(@PathVariable String id) {
    return users.profile(id);
  }

  @GetMapping("/invoices/{id}")
  int invoice(@PathVariable String id) {
    return billing.invoice(id);
  }

  @GetMapping("/customers/{id}")
  String customer(@PathVariable String id) {
    return users.customer(id);
  }

  @GetMapping("/export/csv")
  void exportCsv() {
    catalog.exportCsv();
  }

  @GetMapping("/export/pdf")
  void exportPdf() {
    catalog.exportPdf();
  }

  @GetMapping("/average")
  int average() {
    return billing.average(List.of());
  }

  @PostMapping("/deposit")
  void deposit(@RequestBody Body body) {
    billing.deposit(body.amount());
  }

  @GetMapping("/notify/{id}")
  void notify(@PathVariable String id) {
    billing.notify(id);
  }

  @GetMapping("/receipt/{id}")
  double receipt(@PathVariable String id) {
    return billing.receipt(Map.of("rate", id));
  }

  @GetMapping("/time")
  String time(@RequestParam String zone) {
    return catalog.time(zone);
  }

  @GetMapping("/expiry/{text}")
  String expiry(@PathVariable String text) {
    return catalog.expiry(text);
  }
}

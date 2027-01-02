package com.acme.shop.orders;

import java.util.Map;
import org.springframework.stereotype.Component;

@Component
public class Pricing {
  record Coupon(String code, double rate) {}

  private static final Map<String, Coupon> COUPONS = Map.of("WELCOME", new Coupon("WELCOME", 0.1));
  private static final Map<String, Double> FEES = Map.of("THB", 0.0, "EUR", 0.02);
  private static final int[] STEPS = {3, 6, 12};

  double vat(double total) { //v2
    return total * 0.07; //v2
  } //v2

  double applyCoupon(double total, String code) {
    Coupon coupon = COUPONS.get(code);
    return total * (1 - coupon.rate());
  }

  public double fee(String currency) {
    if (!FEES.containsKey(currency)) throw new IllegalArgumentException("Unsupported currency " + currency);
    return FEES.get(currency);
  }

  public int installment(int months) {
    int digits = months / 6;
    return STEPS[digits];
  }
}

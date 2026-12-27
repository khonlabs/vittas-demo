package shop;

import org.springframework.stereotype.Component;

/** Always fast, so it says nothing about a slow request. */
@Component
class PriceList {

  int priceOf(int amount) {
    return amount * 20;
  }
}

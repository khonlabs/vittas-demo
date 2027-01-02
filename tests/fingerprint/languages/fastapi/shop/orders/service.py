import os

from shop.core.http import get_json
from shop.orders.pricing import Pricing


class OrderNotFound(Exception):
    pass


class CartLocked(Exception):  #v2
    pass  #v2


class OutOfStock(Exception):
    pass


IN_STOCK = 10


class OrderService:
    def __init__(self):
        self.pricing = Pricing()

    def create(self, order: dict) -> float:
        total = self.preview(order)  #v1
        total = self.total_of(order)  #v2
        self.reserve(order)
        return total

    def total_of(self, order: dict) -> float:  #v2
        net = self.preview(order)  #v2
        return net + self.pricing.vat(net)  #v2

    def preview(self, order: dict) -> float:
        total = order["price"] * order["quantity"]
        return self.pricing.apply_coupon(total, order["coupon"]) if order["coupon"] else total

    def reserve(self, order: dict) -> None:
        if order["quantity"] > IN_STOCK:
            raise OutOfStock(f"Only {IN_STOCK} left of {order['sku']}")

    def find(self, id: str) -> dict:
        raise OrderNotFound(f"Order {id} not found")

    def cancel(self, id: str) -> None:
        self.find(id)

    def ship(self, id: str, state: str) -> None:
        if state != "paid":
            raise RuntimeError(f"Cannot ship an order that is {state}")

    def track(self, status: str) -> dict:
        return get_json(f"{os.environ['UPSTREAM_URL']}/{status}")

from vitthas import trace

from .models import Order


class OrderMissing(Exception):
    pass


@trace
class OrderService:
    def find(self, order_id):
        if order_id == 500:
            raise RuntimeError("the shelf broke")
        try:
            return Order.objects.get(pk=order_id)
        except Order.DoesNotExist as error:
            raise OrderMissing(order_id) from error

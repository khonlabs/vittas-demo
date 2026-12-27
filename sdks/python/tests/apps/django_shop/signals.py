import time

from django.db.models.signals import post_save
from django.dispatch import Signal, receiver

from .models import Order

order_placed = Signal()


@receiver(post_save, sender=Order)
def count_order(sender, instance, **_):
    if instance.product == "slow":
        time.sleep(0.03)


@receiver(order_placed)
def tell_kitchen(sender, order, **_):
    if order.product == "lost":
        raise RuntimeError("the kitchen is closed")
    return order.pk

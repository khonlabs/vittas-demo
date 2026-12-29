import asyncio
import time

from django.db.models.signals import post_save
from django.dispatch import Signal, receiver

from .models import Order

order_placed = Signal()


@receiver(post_save, sender=Order)
def count_order(sender, instance, **_):
    if instance.product == "slow":
        time.sleep(0.03)


class Ledger:
    """Listens for as long as someone needs it."""

    def __init__(self, heard):
        self.heard = heard

    def write(self, sender, **_):
        self.heard.append(self)


class Bell:
    """An object that is called like a function."""

    __qualname__ = "Bell"

    def __call__(self, sender, **_):
        return "ring"


bell = Bell()
order_placed.connect(bell)


@receiver(order_placed)
async def tell_courier(sender, order, **_):
    await asyncio.sleep(0)
    return "on the way"


@receiver(order_placed)
def tell_kitchen(sender, order, **_):
    if order.product == "lost":
        raise RuntimeError("the kitchen is closed")
    return order.pk

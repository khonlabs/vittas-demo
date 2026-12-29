"""The same shop with Django Ninja."""

from django.http import JsonResponse
from ninja import NinjaAPI, Router, Schema
from ninja.security import HttpBearer
from ninja.throttling import AnonRateThrottle

from .models import Order


class Token(HttpBearer):
    def authenticate(self, request, token):
        if token == "broken":
            raise RuntimeError("the lock broke")
        return token if token == "admin" else None


class OrderIn(Schema):
    product: str
    amount: int


class OrderOut(Schema):
    id: int
    product: str


class SoldOut(Exception):
    pass


class Forgotten(Exception):
    pass


api = NinjaAPI()
orders = Router()


@api.exception_handler(SoldOut)
def answer_sold_out(request, error):
    return JsonResponse({"problem": "sold out"}, status=409)


@api.exception_handler(Forgotten)
def answer_nothing(request, error):
    return None


@orders.get("/{int:order_id}", response=OrderOut)
def show(request, order_id: int, size: int = 1):
    if order_id == 13:
        raise SoldOut
    if order_id == 500:
        raise RuntimeError("the ninja broke")
    if order_id == 15:
        raise Forgotten
    if order_id == 14:
        return {"id": "x"}
    return Order.objects.get(pk=order_id)


@orders.post("/", response={201: OrderOut})
def place(request, order: OrderIn):
    return 201, Order.objects.create(**order.dict())


@orders.delete("/{int:order_id}", auth=Token())
def cancel(request, order_id: int):
    return {"cancelled": order_id}


@orders.get("/async/{int:order_id}", response=OrderOut)
async def show_async(request, order_id: int):
    return await Order.objects.aget(pk=order_id)


@orders.get("/often", throttle=[AnonRateThrottle("0/m")])
def often(request):
    return "ok"


api.add_router("/orders", orders)

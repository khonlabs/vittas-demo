import asyncio
import io
import json
import logging
import time

from django.contrib.auth.decorators import login_required, permission_required, user_passes_test
from django.contrib.auth.mixins import LoginRequiredMixin
from django.core.exceptions import PermissionDenied, SuspiciousOperation, ValidationError
from django.db import connection, transaction
from django.http import FileResponse, Http404, HttpResponse, JsonResponse, StreamingHttpResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.template.response import TemplateResponse
from django.views import View
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET
from django.views.generic import DetailView

from .forms import OrderForm
from .models import Order
from .services import OrderMissing, OrderService
from .signals import order_placed, tell_kitchen

log = logging.getLogger("shop")


def index(request):
    return JsonResponse({"shop": "tea"})


def show_order(request, order_id):
    log.info("Looking for order %s", order_id)
    try:
        order = OrderService().find(order_id)
    except OrderMissing as error:
        raise Http404("No such order") from error
    return JsonResponse({"id": order.pk, "product": order.product})


class OrderPage(DetailView):
    model = Order
    template_name = "order.html"


@csrf_exempt
def place_order(request):
    form = OrderForm(request.POST)
    if not form.is_valid():
        return render(request, "order.html", {"form": form})
    with transaction.atomic():
        order = form.save()
        order_placed.send(sender=Order, order=order)
    return JsonResponse({"product": order.product}, status=201)


@csrf_exempt
def import_order(request):
    try:
        given = json.loads(request.body)
    except ValueError:
        return JsonResponse({"problem": "not JSON"}, status=400)
    order = Order(**given)
    order.full_clean()
    order.save()
    return JsonResponse({"product": order.product}, status=201)


class Cart(LoginRequiredMixin, View):
    def get(self, request):
        return HttpResponse("cart")


class Shelf(View):
    def get(self, request, name):
        return HttpResponse(name)

    def post(self, request, name):
        raise RuntimeError("the shelf is full")


@login_required
def account(request):
    return HttpResponse("account")


@permission_required("shop.close", raise_exception=True)
def close(request):
    return HttpResponse("closed")


def is_owner(user):
    return user.is_authenticated


@user_passes_test(is_owner)
def ledger(request):
    return HttpResponse("ledger")


def crash(request):
    raise RuntimeError("the kettle broke")


def late(request):
    raise TimeoutError("the kitchen is slow")


def forbid(request):
    raise PermissionDenied


def suspect(request):
    raise SuspiciousOperation("nice try")


def check(request):
    raise ValidationError({"amount": [ValidationError("12345 is wrong", code="wrong")]})


def nothing(request):
    pass


def _parts(is_broken):
    yield "one "
    Order.objects.count()
    yield b"two "
    if is_broken:
        raise RuntimeError("the pot is empty")
    yield "three"


def stream(request):
    return StreamingHttpResponse(_parts("broken" in request.GET), content_type="text/plain")


async def _async_parts(is_broken):
    yield "one "
    await asyncio.sleep(0)
    if is_broken:
        raise RuntimeError("the pot is empty")
    yield b"two"


async def async_stream(request):
    return StreamingHttpResponse(_async_parts("broken" in request.GET), content_type="text/plain")


def file(request):
    return FileResponse(io.BytesIO(b"hello file"), content_type="text/plain")


def old(request):
    return redirect("/")


@require_GET
def only_get(request):
    return HttpResponse("got")


async def find_async(request, order_id):
    order = await Order.objects.aget(pk=order_id)
    return JsonResponse({"product": order.product})


async def crash_async(request):
    await asyncio.sleep(0)
    raise RuntimeError("the async kettle broke")


def page(request):
    return TemplateResponse(request, "order.html", {"order": get_object_or_404(Order, pk=1)})


def broken_page(request):
    return render(request, "broken.html", {"wrong": _Wrong(), "count": 1})


class _Wrong:
    def __str__(self):
        raise RuntimeError("the page broke")


def slow(request):
    time.sleep(0.03)
    return HttpResponse("slow")


def raw(request):
    with connection.cursor() as cursor:
        cursor.execute("SELECT product FROM django_shop_order WHERE email = 'ann@shop.test' AND id > %s", [0])
        found = cursor.fetchall()
    return JsonResponse(found, safe=False)


def wrong_query(request):
    with connection.cursor() as cursor:
        cursor.execute("SELECT nothing FROM nowhere")


@transaction.non_atomic_requests
def rolled_back(request):
    try:
        with transaction.atomic():
            Order.objects.create(product="tea", amount=1)
            raise LookupError("changed my mind")
    except LookupError:
        return HttpResponse("rolled back")


def taken(request):
    Order.objects.create(product="tea", amount=1, email="ann@shop.test")


def gone(request, exception):
    return HttpResponse("nothing here", status=404)


def failed(request):
    return HttpResponse("something broke", status=500)


def task(request):
    from .tasks import send_receipt

    results = [send_receipt.enqueue(1), send_receipt.enqueue(13)]
    return JsonResponse([str(result.status) for result in results], safe=False)


def signal(request):
    answers = order_placed.send(sender=Order, order=Order(pk=7, product="tea"))
    return JsonResponse([receiver == tell_kitchen and answer for receiver, answer in answers], safe=False)

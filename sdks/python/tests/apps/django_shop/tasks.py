"""Work for later. Django has this since version 6, and a package brings it to older ones."""

try:
    from django.tasks import task
except ImportError:
    from django_tasks import task


@task()
def send_receipt(order_id):
    from .models import Order

    if order_id == 13:
        raise RuntimeError("the printer broke")
    return Order.objects.count()

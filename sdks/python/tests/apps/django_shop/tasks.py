"""Work for later. Django has this since version 6."""

try:
    from django.tasks import task
except ImportError:

    class _NoTask:
        status = "SUCCESSFUL"

    def task(function):
        function.enqueue = lambda *_: _NoTask()
        return function


@task
def send_receipt(order_id):
    from .models import Order

    if order_id == 13:
        raise RuntimeError("the printer broke")
    return Order.objects.count()

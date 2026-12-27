"""Starts the shop, with a few orders in a new database."""

import os
import sys
import tempfile
from pathlib import Path


def make_app(kind="asgi"):
    os.environ["DJANGO_SETTINGS_MODULE"] = "apps.django_shop.settings"
    os.environ.setdefault("SHOP_DATABASE", str(Path(tempfile.mkdtemp()) / "shop.sqlite3"))
    if kind == "asgi":
        from django.core.asgi import get_asgi_application as get_application
    else:
        from django.core.wsgi import get_wsgi_application as get_application
    app = get_application()
    from django.core.management import call_command
    from django.db import connection

    call_command("migrate", run_syncdb=True, verbosity=0, stdout=sys.stderr)
    from .models import Order

    if not Order.objects.exists():
        Order.objects.create(product="tea", amount=1, email="ann@shop.test")
        Order.objects.create(product="secret", amount=2)
    connection.close()
    return app

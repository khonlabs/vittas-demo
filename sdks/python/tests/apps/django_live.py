"""The shop for a real server. Expects a database that `make_app` has made."""

import os

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "apps.django_shop.settings")

from django.core.asgi import get_asgi_application
from django.core.wsgi import get_wsgi_application

application = get_wsgi_application()
async_application = get_asgi_application()

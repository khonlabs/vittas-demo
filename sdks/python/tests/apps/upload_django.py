"""Reads what the caller sends."""

from django.conf import settings
from django.core.wsgi import get_wsgi_application
from django.http import HttpRequest, HttpResponse
from django.urls import path

settings.configure(ALLOWED_HOSTS=["*"], INSTALLED_APPS=["vittas.django"], ROOT_URLCONF=__name__)


def save_upload(request: HttpRequest) -> HttpResponse:
    return HttpResponse(str(len(request.body)))


def move_upload(request: HttpRequest) -> HttpResponse:
    # The same error as when the caller leaves, but it is about a service of the app
    raise ConnectionResetError(104, "The storage is gone")


urlpatterns = [path("uploads", save_upload), path("moves", move_upload)]
application = get_wsgi_application()

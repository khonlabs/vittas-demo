from typing import ClassVar

from django.http import HttpResponse
from django.urls import include, path, re_path, register_converter
from django.urls.converters import StringConverter
from rest_framework.routers import DefaultRouter

from . import api, views
from .ninja_api import api as ninja_api

handler404 = views.gone
handler500 = views.failed

router = DefaultRouter()
router.register("orders", api.OrderViewSet)


class NameConverter(StringConverter):
    """Looks for what the address means, as some apps do in their database."""

    asked: ClassVar[list[str]] = []

    def to_python(self, value):
        self.asked.append(value)
        if value == "nobody":
            raise ValueError
        return value


register_converter(NameConverter, "name")

urlpatterns = [
    path("people/<name:name>/", lambda request, name: HttpResponse("found")),
    path("same/", views.same),
    path("ask-itself/", views.ask_itself),
    path("receivers/", views.receivers),
    path("ledger-once/", views.write_once),
    path("wrong-letter/", views.wrong_letter),
    path("api/hours/", api.Hours.as_view()),
    path("", views.index),
    path("orders/<int:order_id>/", views.show_order),
    path("orders/", views.place_order),
    path("import/", views.import_order),
    path("pages/<int:pk>/", views.OrderPage.as_view()),
    path("cart/", views.Cart.as_view()),
    path("shelves/<slug:name>/", views.csrf_exempt(views.Shelf.as_view())),
    path("protected/<slug:name>/", views.Shelf.as_view()),
    path("account/", views.account),
    path("close/", views.close),
    path("ledger/", views.ledger),
    path("crash/", views.crash),
    path("late/", views.late),
    path("forbidden/", views.forbid),
    path("suspect/", views.suspect),
    path("check/", views.check),
    path("nothing/", views.nothing),
    path("stream/", views.stream),
    path("async-stream/", views.async_stream),
    path("file/", views.file),
    path("old/", views.old),
    path("only-get/", views.only_get),
    path("async/<int:order_id>/", views.find_async),
    path("async-crash/", views.crash_async),
    path("page/", views.page),
    path("broken-page/", views.broken_page),
    path("slow/", views.slow),
    path("raw/", views.raw),
    path("wrong-query/", views.wrong_query),
    path("rolled-back/", views.rolled_back),
    path("taken/", views.taken),
    path("task/", views.task),
    path("signal/", views.signal),
    re_path(r"^reports/(?P<year>\d{4})/(?:sales|costs)/$", lambda request, year: HttpResponse(year)),
    path("api/", include(router.urls)),
    path("api/status/", api.Status.as_view()),
    path("api/check/", api.check_order),
    path("api/shelf/", api.check_shelf),
    path("ninja/", ninja_api.urls),
]

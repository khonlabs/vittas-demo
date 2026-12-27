from django.http import HttpResponse
from django.urls import include, path, re_path
from rest_framework.routers import DefaultRouter

from . import api, views
from .ninja_api import api as ninja_api

handler404 = views.gone
handler500 = views.failed

router = DefaultRouter()
router.register("orders", api.OrderViewSet)

urlpatterns = [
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
    path("ninja/", ninja_api.urls),
]

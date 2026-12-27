import time

from django.http import JsonResponse
from django.urls import path


def require_user(get_response):
    def check(request):
        time.sleep(0.002)
        return get_response(request)

    return check


def find_order(request, id):
    time.sleep(0.02)
    return JsonResponse({"id": id})


urlpatterns = [path("orders/<int:id>", find_order)]

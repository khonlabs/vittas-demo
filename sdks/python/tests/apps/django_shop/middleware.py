import functools
import time

from asgiref.sync import iscoroutinefunction, markcoroutinefunction
from django.http import HttpResponse
from django.utils.decorators import sync_and_async_middleware


def add_time(get_response):
    def middleware(request):
        response = get_response(request)
        if "x-slow" in request.headers:
            time.sleep(0.03)
        response["x-took"] = "0"
        return response

    return middleware


def do_nothing(get_response):
    """Turned off by its settings."""
    return get_response


class Maintenance:
    """Answers by itself, can look at the view, and hides one kind of exception."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if "x-closed" in request.headers:
            return HttpResponse("closed", status=503)
        if "x-broken" in request.headers:
            raise RuntimeError("the middleware broke")
        return self.get_response(request)

    def process_view(self, request, view, args, kwargs):
        if "x-moved" in request.headers:
            return HttpResponse("moved", status=410)

    def process_exception(self, request, exception):
        if isinstance(exception, TimeoutError):
            return HttpResponse("later", status=504)

    def process_template_response(self, request, response):
        if response.context_data is not None:
            response.context_data["shop"] = "Tea House"
        return response


@sync_and_async_middleware
def stamp(get_response):
    if iscoroutinefunction(get_response):

        async def middleware(request):
            response = await get_response(request)
            response["x-stamp"] = "shop"
            return response

    else:

        def middleware(request):
            response = get_response(request)
            response["x-stamp"] = "shop"
            return response

    return middleware


class Modern:
    """A class that only runs on the event loop."""

    sync_capable = False
    async_capable = True

    def __init__(self, get_response):
        self.get_response = get_response
        markcoroutinefunction(self)

    async def __call__(self, request):
        return await self.get_response(request)


def choose_shop(get_response):
    """Copies the name of what comes behind it, as if it were a decorator."""

    @functools.wraps(get_response)
    def middleware(request):
        return get_response(request)

    return middleware

"""Django with answers that stay open, over WSGI and over ASGI with Channels."""

from channels.generic.websocket import AsyncWebsocketConsumer
from channels.routing import ProtocolTypeRouter, URLRouter
from django.conf import settings
from django.core.asgi import get_asgi_application
from django.core.wsgi import get_wsgi_application
from django.http import JsonResponse, StreamingHttpResponse
from django.urls import path

from apps.open_parts import TYPES, parts, parts_async

settings.configure(
    ALLOWED_HOSTS=["*"], INSTALLED_APPS=["vittas.django", "channels"], ROOT_URLCONF=__name__, SECRET_KEY="shop"
)


def order(request):
    return JsonResponse({"id": 1})


def answer(request, name):
    return StreamingHttpResponse(parts(name), content_type=TYPES[name])


async def answer_async(request, name):
    return StreamingHttpResponse(parts_async(name), content_type=TYPES[name])


urlpatterns = [path("order", order), path("async/<name>", answer_async), path("<name>", answer)]


class Chat(AsyncWebsocketConsumer):
    async def receive(self, text_data=None, bytes_data=None):
        await self.send(text_data)


wsgi = get_wsgi_application()
asgi = ProtocolTypeRouter(
    {"http": get_asgi_application(), "websocket": URLRouter([path("async/chat", Chat.as_asgi())])}
)

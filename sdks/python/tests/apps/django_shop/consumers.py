"""A chat over WebSockets and an answer that waits for news, with Channels."""

from channels.generic.http import AsyncHttpConsumer
from channels.generic.websocket import AsyncJsonWebsocketConsumer, WebsocketConsumer
from channels.routing import ProtocolTypeRouter, URLRouter
from django.urls import path, re_path

from .models import Order


class Chat(AsyncJsonWebsocketConsumer):
    async def receive_json(self, content):
        if content == "crash":
            raise RuntimeError("the chat broke")
        await self.send_json({"orders": await Order.objects.acount()})


class OldChat(WebsocketConsumer):
    def receive(self, text_data=None, bytes_data=None):
        self.send(str(Order.objects.count()))


class News(AsyncHttpConsumer):
    async def handle(self, body):
        if body == b"crash":
            raise RuntimeError("no news")
        count = await Order.objects.acount()
        await self.send_response(200, b"%d" % count, headers=[(b"content-type", b"text/plain")])


app = ProtocolTypeRouter(
    {"http": URLRouter([re_path(r"^shops/(?P<shop>\w+)/", URLRouter([path("news/<int:page>/", News.as_asgi())]))])}
)

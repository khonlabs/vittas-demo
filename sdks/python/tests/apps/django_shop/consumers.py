"""A chat over WebSockets, with Channels."""

from channels.generic.websocket import AsyncJsonWebsocketConsumer, WebsocketConsumer

from .models import Order


class Chat(AsyncJsonWebsocketConsumer):
    async def receive_json(self, content):
        if content == "crash":
            raise RuntimeError("the chat broke")
        await self.send_json({"orders": await Order.objects.acount()})


class OldChat(WebsocketConsumer):
    def receive(self, text_data=None, bytes_data=None):
        self.send(str(Order.objects.count()))

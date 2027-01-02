"""FastAPI with answers that stay open."""

from fastapi import FastAPI, WebSocket
from fastapi.responses import StreamingResponse

from apps.open_parts import TYPES, parts_async
from vittas.fastapi import vittas

app = vittas(FastAPI())


@app.api_route("/order", methods=["GET", "POST"])
async def order():
    return {"id": 1}


@app.api_route("/{name}", methods=["GET", "HEAD", "POST"])
async def answer(name: str):
    return StreamingResponse(parts_async(name), media_type=TYPES[name])


@app.websocket("/chat")
async def chat(socket: WebSocket):
    await socket.accept()
    async for word in socket.iter_text():
        await socket.send_text(word)

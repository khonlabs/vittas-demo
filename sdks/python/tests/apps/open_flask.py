"""Flask with answers that stay open."""

from flask import Flask, Response
from flask_sock import Sock

from apps.open_parts import TYPES, parts
from vittas.flask import vittas

app = vittas(Flask(__name__))
sock = Sock(app)


@app.route("/order", methods=["GET", "POST"])
def order():
    return {"id": 1}


@app.route("/<name>", methods=["GET", "POST"])
def answer(name):
    return Response(parts(name), content_type=TYPES[name])


@sock.route("/chat")
def chat(ws):
    while True:
        ws.send(ws.receive())

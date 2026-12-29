"""An app that people talk to, with Flask-Sock and with Flask-SocketIO."""

import time

from flask import Flask, abort, request
from flask_sock import Sock
from flask_socketio import ConnectionRefusedError, Namespace, SocketIO

from vittas import trace
from vittas.flask import vittas


@trace
def look_up(word):
    time.sleep(0.002)
    return word.upper()


class Orders(Namespace):
    def on_connect(self):
        if "closed" in request.args:
            raise ConnectionRefusedError("The shop is closed")

    def on_add(self, product):
        if product == "rock":
            raise ValueError("No rocks")
        return look_up(product)


app = vittas(Flask(__name__))
sock = Sock(app)
socketio = SocketIO(app, async_mode="threading")
socketio.on_namespace(Orders("/orders"))


@app.before_request
def check_ticket():
    if "ticket" not in request.args:
        abort(401)


@sock.route("/chat/<room>")
def chat(ws, room):
    ws.send(f"welcome to {room}")
    while (word := ws.receive()) != "bye":
        if word == "crash":
            raise RuntimeError("No chat")
        ws.send(look_up(word))

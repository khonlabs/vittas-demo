"""Reads what the caller sends."""

from flask import Flask, request

from vittas.flask import vittas

app = vittas(Flask(__name__))


@app.post("/uploads")
def save_upload() -> str:
    return str(len(request.get_data()))


@app.post("/moves")
def move_upload() -> str:
    # The same error as when the caller leaves, but it is about a service of the app
    raise ConnectionResetError(104, "The storage is gone")

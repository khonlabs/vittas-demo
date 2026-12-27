"""The shop as a server runs it."""

from apps.fastapi_shop import make_app
from vittas.fastapi import vittas

app = vittas(make_app())

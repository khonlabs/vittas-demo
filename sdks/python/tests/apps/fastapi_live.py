"""The shop as a server runs it."""

from apps.fastapi_shop import make_app
from vitthas.fastapi import vitthas

app = vitthas(make_app())

"""The shop as a server runs it."""

from apps.flask_shop import make_app
from vittas.flask import vittas

app = vittas(make_app())

"""How an app hears that the caller left before all of the body arrived. WSGI has no word for it, so each server and
framework has its own."""

# Django and Werkzeug only raise these when they can't read the body
_ONLY_THEN = {("django.http.request", "UnreadablePostError"), ("werkzeug.exceptions", "ClientDisconnected")}
# What Gunicorn reads the body with. Flask hands on the error of the connection from there.
_READERS = {"gunicorn.http.body", "gunicorn.http.unreader"}


def says_caller_left(error: BaseException) -> bool:
    """The connection to a database can be lost with the same error, so it also has to come from the right place."""
    if any((kind.__module__, kind.__qualname__) in _ONLY_THEN for kind in type(error).__mro__):
        return True
    if not isinstance(error, ConnectionError):
        return False
    trace = error.__traceback__
    while trace is not None:
        if trace.tb_frame.f_globals.get("__name__") in _READERS:
            return True
        trace = trace.tb_next
    return False

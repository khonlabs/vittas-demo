"""Chats of Flask-Sock and Flask-SocketIO. A chat stays open for hours, so every message is a job of its own."""

import sys
from collections.abc import Callable
from typing import Any

import flask
from opentelemetry.context import Context, create_key

from vittas._core.clean import clean_path
from vittas._core.context import attach, get_current
from vittas._core.functions import module_of, patch
from vittas._core.job import end_job, job, start_job
from vittas._core.safely import safely
from vittas._core.step import Step, StepOptions, current_step, go_back
from vittas._core.wsgi import Environ, Exchange


def is_socket(environ: Environ) -> bool:
    return str(environ.get("HTTP_UPGRADE", "")).lower() == "websocket"


def can_follow(environ: Environ) -> bool:
    """Whether we hear when the app accepts the WebSocket. With anything but simple-websocket, which Flask-Sock is
    built on, the request would go on until the caller leaves."""
    has_another = "uwsgi" in sys.modules or "eventlet.input" in environ or "wsgi.websocket" in environ
    return "simple_websocket" in sys.modules and not has_another


def is_transport(app: Any, environ: Environ) -> bool:
    """A request in which Socket.IO only waits for the next event, which can take half a minute."""
    server = getattr(app.extensions.get("socketio"), "sockio_mw", None)
    path = getattr(server, "engineio_path", None)
    return isinstance(path, str) and str(environ.get("PATH_INFO", "")).startswith(path)


_CONVERSATION = create_key("vittas-conversation")


class Conversation:
    """What a WebSocket is doing, in the thread that its view runs in."""

    def __init__(self, name: str, view: Any, environ: Environ) -> None:
        self._name = name
        self._about = module_of(view)
        self._job: Step | None = None
        # Between two messages, the app only does what nobody asked for
        self._idle = Context({**get_current(), _CONVERSATION: self})
        attach(self._idle)
        self.environ = environ

    @safely
    def begin(self, event: str, *, is_lazy: bool = False) -> None:
        self.end()
        options = StepOptions(f"{self._name} {event}", "job", f"WebSocket {event}", self._about, is_lazy=is_lazy)
        self._job = start_job(options)
        if self._job is not None:
            attach(self._job.context(self._idle))

    @safely
    def end(self, error: BaseException | None = None) -> None:
        job, self._job = self._job, None
        if job is not None:
            go_back(self._idle, job.context(self._idle))
            end_job(job, error)


def conversation_in(environ: Environ) -> Conversation | None:
    """An app can send a request to itself while it answers a message, which is another one."""
    conversation = get_current().get(_CONVERSATION)
    is_this_one = isinstance(conversation, Conversation) and conversation.environ is environ
    return conversation if is_this_one else None  # type: ignore[return-value]


@safely
def _accept(environ: Environ) -> None:
    exchange = Exchange.of(environ)
    if exchange is None:
        return
    route, step = exchange.route(), current_step()
    # Socket.IO has none
    view = flask.current_app.view_functions.get(flask.request.endpoint or "") if flask.has_request_context() else None
    # The view goes on for as long as the chat does
    while step is not None and step is not exchange.step:
        step.end_quietly()
        step = step.around
    exchange.switch_protocols()
    name = f"WS {route or clean_path(str(environ.get('PATH_INFO', '')))}"
    exchange.conversation = Conversation(name, view, environ)
    exchange.conversation.begin("open", is_lazy=True)


def _measure_accept(original: Any) -> Any:
    def __init__(self: Any, environ: Environ, *given: Any, **named: Any) -> None:  # noqa: N807
        original(self, environ, *given, **named)
        _accept(environ)

    return __init__


def _measure_receive(original: Any) -> Any:
    def receive(self: Any, *given: Any, **named: Any) -> Any:
        """The app asks for the next message when it is done with the one before."""
        conversation = conversation_in(self.environ)
        if conversation is None:
            return original(self, *given, **named)
        conversation.end()
        try:
            message = original(self, *given, **named)
        except Exception:
            # The caller has left, and the app cleans up
            conversation.begin("close", is_lazy=True)
            raise
        if message is not None:
            conversation.begin("message")
        return message

    return receive


def measure_sock() -> None:
    from simple_websocket.ws import Server

    patch(Server, "__init__", _measure_accept)
    patch(Server, "receive", _measure_receive)


def _measure_event(original: Any) -> Any:
    from socketio import exceptions

    @safely
    def describe(handler: Callable[..., Any], message: str | None, namespace: str) -> StepOptions:
        # Without a name, the caller only says that it got what the app has sent
        name = f"WS {namespace} {message or 'callback'}"
        refused = (exceptions.ConnectionRefusedError,)
        return StepOptions(name, "job", "Socket.IO event", module_of(handler), expected=refused)

    def _handle_event(self: Any, handler: Any, message: Any, namespace: Any, *given: Any) -> Any:
        options = describe(handler, message, namespace)
        if options is None:
            return original(self, handler, message, namespace, *given)
        with job(options):
            return original(self, handler, message, namespace, *given)

    return _handle_event


def measure_socketio() -> None:
    from flask_socketio import SocketIO

    patch(SocketIO, "_handle_event", _measure_event)

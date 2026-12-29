"""An app with habits that are easy to break by measuring them."""

import asyncio
import contextlib
import functools
import inspect
from collections.abc import AsyncIterator, Callable
from typing import Annotated, Any

from fastapi import APIRouter, BackgroundTasks, Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, PlainTextResponse, StreamingResponse
from pydantic import BaseModel
from starlette.applications import Starlette
from starlette.middleware.gzip import GZipMiddleware
from starlette.routing import Host, Mount, Route


class Settings:
    """A dependency that is a class, and that a test replaces with another class."""

    def __init__(self, page: int = 1) -> None:
        self.page = page


class OtherSettings(Settings):
    def __init__(self, page: int = 1, size: int = 5) -> None:
        super().__init__(page * size)


def handles(event: str) -> Callable[[Any], Any]:
    def mark(function: Any) -> Any:
        function.event = event
        return function

    return mark


class Frozen(type):
    """Such as the classes of a library that no one may change."""

    def __setattr__(cls, name: str, value: Any) -> None:
        raise AttributeError(f"{cls.__name__} cannot be changed")


class Rules(metaclass=Frozen):
    def allow(self) -> bool:
        return True


class Tree:
    """Has methods that something else depends on: a registry, their own depth, their signature and their marks."""

    def __init__(self) -> None:
        self.rules = Rules()

    def depth(self, left: int) -> int:
        return 0 if left == 0 else 1 + self.depth(left - 1)

    def planted(self, kind: str, *, tall: bool = False) -> str:
        return f"{kind} {tall}"

    @classmethod
    @handles("grown")
    def grown(cls) -> str:
        return cls.__name__

    @staticmethod
    def leaves() -> int:
        return 3

    @property
    def is_green(self) -> bool:
        return True

    registry: dict[str, Any] = {}
    registry["planted"] = planted


class Chain:
    """Middleware that looks for another one behind it, as some libraries do."""

    def __init__(self, app: Any, *, name: str = "chain") -> None:
        self.app = app
        self.name = name

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        behind = self.app
        while not isinstance(behind, GZipMiddleware):
            behind = behind.app
        scope.setdefault("state", {})["behind"] = behind.minimum_size
        # A copy, so what comes behind it writes its route somewhere else
        await self.app(dict(scope), receive, send)


def closed(app: Any, reason: str) -> Any:
    """Middleware that is a function."""

    async def answer(scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "http" and scope["path"] == "/closed":
            await PlainTextResponse(reason, 503)(scope, receive, send)
            return
        await app(scope, receive, send)

    return answer


class Prices(BaseModel):
    prices: dict[str, int]


async def swallow() -> AsyncIterator[str]:
    with contextlib.suppress(ValueError):
        yield "swallowed"


async def convert() -> AsyncIterator[str]:
    try:
        yield "converted"
    except ValueError as error:
        raise HTTPException(418, "tea") from error


async def twice() -> AsyncIterator[int]:
    yield 1
    yield 2


async def add(first: int, second: int = 2) -> int:
    return first + second


class Caller:
    async def __call__(self, number: int = 1) -> int:
        return number


def logged(function: Any) -> Any:
    @functools.wraps(function)
    def run(*args: Any, **kwargs: Any) -> Any:
        return function(*args, **kwargs)

    return run


def make_app() -> FastAPI:
    app = FastAPI(title="corners")
    app.add_middleware(closed, reason="come back later")  # type: ignore[arg-type]
    app.add_middleware(GZipMiddleware, minimum_size=100_000)
    app.add_middleware(Chain, name="first")
    app.dependency_overrides[Settings] = OtherSettings
    tree = Tree()

    @app.get("/settings")
    async def read_settings(settings: Annotated[Settings, Depends()]) -> Any:
        return [type(settings).__name__, settings.page]

    @app.get("/tree")
    def read_tree(tree: Annotated[Tree, Depends(lambda: tree)]) -> Any:
        return [
            Tree.registry["planted"] is Tree.__dict__["planted"],
            Tree.grown.event,
            str(inspect.signature(tree.planted)),
            tree.planted("oak", tall=True),
            tree.grown(),
            tree.leaves(),
            tree.is_green,
            tree.rules.allow(),
            tree.depth(700),
        ]

    @app.get("/behind")
    async def read_behind(request: Request) -> int:
        return request.state.behind

    for name, given in {
        "swallow": swallow,
        "convert": convert,
        "twice": twice,
        "part": functools.partial(add, 1),
        "caller": Caller(),
        "logged": logged(add),
    }.items():

        def endpoint(value: Annotated[Any, Depends(given)], boom: str = "") -> Any:
            if boom:
                raise {"value": ValueError, "stop": StopIteration, "stop-async": StopAsyncIteration}[boom](boom)
            if inspect.iscoroutine(value):
                # Older versions of FastAPI do not see that they have to wait for it
                value.close()
                return "a coroutine"
            return str(value)

        app.get(f"/given/{name}", name=name)(endpoint)

    @app.post("/prices")
    async def set_prices(prices: Prices) -> int:
        return len(prices.prices)

    @app.get("/group")
    async def fail_together() -> None:
        async with asyncio.TaskGroup() as group:
            group.create_task(asyncio.sleep(5))
            raise ValueError("one of many")

    @app.get("/tasks")
    async def add_tasks(tasks: BackgroundTasks) -> list[str]:
        async def work(number: int, *, fails: bool = False) -> None:
            if fails:
                raise LookupError(f"task {number}")

        tasks.add_task(work, 1)
        tasks.add_task(work, number=2, fails=True)
        tasks.add_task(work, 3)
        return ["added"]

    @app.get("/parts")
    async def send_parts() -> StreamingResponse:
        async def parts() -> AsyncIterator[bytes]:
            yield b"one"
            await asyncio.sleep(0)
            yield b"two"

        return StreamingResponse(parts(), background=None)

    @app.exception_handler(LookupError)
    def answer_lookup(_: Request, error: LookupError) -> JSONResponse:
        return JSONResponse({"lookup": str(error)}, 410)

    @app.exception_handler(404)
    async def answer_nothing(request: Request, _: Any) -> JSONResponse:
        return JSONResponse({"nothing at": request.url.path}, 404)

    def plain(request: Request) -> PlainTextResponse:
        return PlainTextResponse(str(request.path_params))

    tenants = APIRouter(prefix="/tenants/{tenant}")
    tenants.add_api_route("/users/{user:int}", plain, methods=["GET", "PUT"])
    app.include_router(tenants)
    app.router.routes.append(Mount("/shops/{shop}", app=Starlette(routes=[Route("/teas/{tea}", plain)])))
    app.router.routes.append(Host("{part}.shop.test", app=Starlette(routes=[Route("/part/{number}", plain)])))
    return app

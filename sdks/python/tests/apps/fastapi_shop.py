"""A shop that uses each part of FastAPI that the SDK goes around."""

import asyncio
import contextlib
import contextvars
import logging
import sys
import tempfile
import time
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from typing import Annotated, Any

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Depends,
    FastAPI,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    Security,
    WebSocket,
    WebSocketDisconnect,
    WebSocketException,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.security import APIKeyHeader, SecurityScopes
from pydantic import BaseModel, Field
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.staticfiles import StaticFiles

log = logging.getLogger("shop")
tenant: contextvars.ContextVar[str] = contextvars.ContextVar("tenant", default="nobody")


class OutOfStockError(Exception):
    """The app has a handler for this one."""


class NewOrder(BaseModel):
    product: str = Field(max_length=10)
    amount: int = Field(gt=0)
    note: str | None = None


class Order(BaseModel):
    id: int
    product: str
    amount: int = 1


class Orders:
    """Reads the orders. Nobody declares it as a dependency."""

    def read(self, order: int) -> dict[str, Any] | None:
        return {"id": order, "product": "tea"} if order < 100 else None

    async def reserve(self, amount: int) -> None:
        if amount > 50:
            raise OutOfStockError(f"{amount} is too many")
        if amount == 13:
            raise RuntimeError("the shelf broke")


class OrderService:
    def __init__(self, orders: Orders) -> None:
        self.orders = orders

    def find(self, order: int) -> dict[str, Any]:
        found = self.orders.read(order)
        if found is None:
            raise HTTPException(404, "No such order")
        return found

    async def place(self, order: NewOrder) -> dict[str, Any]:
        await self.orders.reserve(order.amount)
        return {"id": 7, **order.model_dump(exclude={"note"})}


def get_service() -> OrderService:
    return OrderService(Orders())


async def get_session() -> AsyncIterator[list[str]]:
    session = ["open"]
    tenant.set("acme")
    try:
        yield session
        await asyncio.sleep(0.03)
    except HTTPException:
        await asyncio.sleep(0.03)
        raise


def get_connection() -> Iterator[str]:
    try:
        yield "connection"
    finally:
        time.sleep(0.03)


@contextlib.asynccontextmanager
async def get_lock() -> AsyncIterator[str]:
    yield "lock"


key = APIKeyHeader(name="x-key", auto_error=False)


async def get_current_user(scopes: SecurityScopes, given: Annotated[str | None, Depends(key)]) -> str:
    if given is None:
        raise HTTPException(401, "Who are you?", headers={"www-authenticate": "key"})
    return f"{given} {scopes.scope_str}"


class RequireRole:
    def __init__(self, role: str) -> None:
        self.role = role

    def __call__(self, user: Annotated[str, Security(get_current_user, scopes=["orders"])]) -> str:
        if self.role not in user:
            raise HTTPException(403, "Not for you")
        return user


class Page:
    def __init__(self, page: int = 1, size: Annotated[int, Query(le=50)] = 10) -> None:
        self.page = page
        self.size = size

    def first(self) -> int:
        return (self.page - 1) * self.size


class Stamp:
    """Middleware without a base class."""

    def __init__(self, app: Any, name: str) -> None:
        self.app = app
        self.name = name

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        async def stamp(message: Any) -> None:
            if message["type"] == "http.response.start":
                message["headers"] = [*message["headers"], (b"x-stamp", self.name.encode())]
            await send(message)

        await self.app(scope, receive, stamp if scope["type"] == "http" else send)


class Maintenance(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: Any) -> Any:
        if request.headers.get("x-closed"):
            return JSONResponse({"detail": "closed"}, 503)
        return await call_next(request)


router = APIRouter(prefix="/orders", tags=["orders"])
Service = Annotated[OrderService, Depends(get_service)]


@router.get("/{order_id}", response_model=Order)
async def read_order(order_id: int, service: Service, session: Annotated[list[str], Depends(get_session)]) -> Any:
    log.info("reading order %s", order_id)
    return service.find(order_id)


@router.post("", status_code=201)
async def place_order(order: NewOrder, service: Service, tasks: BackgroundTasks) -> Order:
    placed = Order(**await service.place(order))
    tasks.add_task(send_mail, placed.id)
    return placed


@router.delete("/{order_id}")
def delete_order(order_id: int, user: Annotated[str, Depends(RequireRole("admin"))]) -> dict[str, Any]:
    return {"deleted": order_id, "by": user}


async def send_mail(order: int) -> None:
    await asyncio.sleep(0)


def count_stock() -> None:
    time.sleep(0.01)
    raise ValueError("cannot count")


reports = FastAPI(title="Reports")


@reports.get("/{year}/sales")
def read_sales(year: int) -> dict[str, int]:
    return {"year": year}


@reports.get("/broken")
def break_report() -> None:
    raise ZeroDivisionError("nothing sold")


def make_app(**options: Any) -> FastAPI:
    app = FastAPI(title="shop", **options)
    folder = Path(tempfile.mkdtemp())
    (folder / "logo.txt").write_text("logo")

    app.add_middleware(CORSMiddleware, allow_origins=["https://shop.test"])
    app.add_middleware(Stamp, name="one")
    app.add_middleware(Maintenance)

    @app.middleware("http")
    async def add_time(request: Request, call_next: Any) -> Any:
        request.state.started = True
        response = await call_next(request)
        response.headers["x-time"] = "now"
        return response

    @app.exception_handler(OutOfStockError)
    async def answer_out_of_stock(request: Request, error: OutOfStockError) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, 409)

    app.include_router(router)
    app.include_router(router, prefix="/v2")
    app.mount("/reports", reports)
    app.mount("/static", StaticFiles(directory=folder))

    @app.get("/")
    def home() -> dict[str, str]:
        return {"shop": "open"}

    @app.get("/tenant")
    async def read_tenant(session: Annotated[list[str], Depends(get_session)]) -> str:
        # What a dependency sets is there in the endpoint
        return tenant.get()

    @app.get("/connection")
    def read_connection(connection: Annotated[str, Depends(get_connection)], page: Annotated[Page, Depends()]) -> Any:
        return {"connection": connection, "first": page.first()}

    @app.get("/crash")
    async def crash() -> None:
        raise RuntimeError("the kettle exploded")

    @app.get("/crash/late")
    async def crash_late(session: Annotated[list[str], Depends(get_session)]) -> StreamingResponse:
        async def parts() -> AsyncIterator[str]:
            yield "half"
            raise RuntimeError("the other half is gone")

        return StreamingResponse(parts())

    @app.get("/wrong", response_model=Order)
    def answer_wrong() -> Any:
        return {"id": "secret-value"}

    @app.get("/stream")
    async def stream() -> StreamingResponse:
        async def parts() -> AsyncIterator[str]:
            for part in ("a", "b", "c"):
                yield part

        return StreamingResponse(parts(), media_type="text/plain")

    @app.get("/file")
    def read_file() -> FileResponse:
        return FileResponse(folder / "logo.txt")

    @app.get("/old")
    def redirect() -> RedirectResponse:
        return RedirectResponse("/")

    @app.get("/count")
    def count(tasks: BackgroundTasks) -> dict[str, bool]:
        tasks.add_task(count_stock)
        return {"counting": True}

    @app.get("/count/slowly")
    def count_slowly(tasks: BackgroundTasks) -> dict[str, bool]:
        tasks.add_task(time.sleep, 0.1)
        tasks.add_task(count_stock)
        return {"counting": True}

    @app.post("/form")
    async def read_form(name: Annotated[str, Form()], age: Annotated[int, Form()] = 1) -> dict[str, Any]:
        return {"name": name, "age": age}

    @app.post("/raw")
    async def read_raw(request: Request) -> dict[str, int]:
        return {"size": len(await request.body())}

    @app.get("/headers")
    async def read_headers(x_number: Annotated[int, Header()]) -> int:
        return x_number

    @app.post("/numbers")
    async def add_numbers(numbers: Annotated[list[int], Body()]) -> int:
        return sum(numbers)

    @app.websocket("/chat/{room}")
    async def chat(socket: WebSocket, room: str, service: Service) -> None:
        if room == "closed":
            raise WebSocketException(1008, "closed")
        await socket.accept()
        await socket.send_text(f"welcome to {room}")
        try:
            while True:
                text = await socket.receive_text()
                if text == "crash":
                    raise RuntimeError("the chat broke")
                if text == "rude":
                    raise WebSocketException(1008, "be nice")
                await socket.send_json(service.find(int(text)))
        except WebSocketDisconnect:
            await asyncio.sleep(0.03)

    if hasattr(sys.modules["fastapi.routing"], "_solve_generator") or hasattr(FastAPI(), "_native_telemetry"):

        @app.get("/events")
        async def events() -> AsyncIterator[dict[str, int]]:
            for number in range(3):
                yield {"number": number}

    return app

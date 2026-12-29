"""What Vittas gets from a GraphQL server. Strawberry is the one that FastAPI recommends."""

import asyncio
import json
from collections.abc import Callable
from typing import Any

import pytest
import strawberry
from asgi import Answer, ask
from collector import Collector, Span
from fastapi import FastAPI
from graphql import GraphQLError
from strawberry.fastapi import GraphQLRouter
from strawberry.permission import BasePermission

from vittas import flush, trace
from vittas.fastapi import vittas


class KettleError(Exception):
    pass


class IsOwner(BasePermission):
    message = "Only the owner may see this"

    def has_permission(self, source: Any, info: Any, **kwargs: Any) -> bool:
        return False


@trace
async def boil(name: str) -> str:
    await asyncio.sleep(0.025)
    return name


@strawberry.type
class Tea:
    name: str

    @strawberry.field
    async def origin(self) -> str:
        return await boil("Taiwan") if self.name == "oolong" else "Japan"


@strawberry.type
class Query:
    @strawberry.field
    async def teas(self, first: int = 2) -> list[Tea]:
        return [Tea(name="oolong"), Tea(name="matcha")][:first]

    @strawberry.field
    def tea(self, name: str) -> Tea | None:
        raise GraphQLError(f"There is no {name}")

    @strawberry.field
    def broken(self) -> str | None:
        raise KettleError("the kettle broke")

    @strawberry.field
    async def slowly_broken(self) -> str | None:
        await asyncio.sleep(0)
        raise KettleError("the kettle broke")

    @strawberry.field
    def returned(self) -> str | None:
        # The library for GraphQL takes that for an exception that was raised
        return KettleError("the kettle broke")  # type: ignore[return-value]

    @strawberry.field(permission_classes=[IsOwner])
    def sales(self) -> int | None:
        return 1


@strawberry.type
class Mutation:
    @strawberry.mutation
    def order(self, name: str) -> str:
        return name


Ask = Callable[..., tuple[Span, Any]]


@pytest.fixture(scope="module")
def app(collector: Collector) -> Any:
    # The schema is there before the SDK starts, as in most apps
    schema = strawberry.Schema(query=Query, mutation=Mutation)
    app = FastAPI()
    app.include_router(GraphQLRouter(schema), prefix="/graphql")
    return vittas(app, service="teas", endpoint=collector.endpoint, api_key="key")


@pytest.fixture
def query(app: Any, collector: Collector) -> Ask:
    def run(text: str, **variables: Any) -> tuple[Span, Any]:
        body = json.dumps({"query": text, "variables": variables}).encode()
        collector.clear()
        answer: Answer = asyncio.run(ask(app, "POST", "/graphql", body, {"content-type": "application/json"}))
        flush()
        (request,) = collector.traces()
        return request, json.loads(answer.body)

    return run


def resolvers(request: Span) -> list[str]:
    return [step.name for step in request.walk() if step["fw.native"] == "GraphQL resolver"]


def test_an_operation_is_the_name_of_its_request(query: Ask) -> None:
    request, answer = query("query Menu { teas { name origin } }")
    assert answer["data"]["teas"][0] == {"name": "oolong", "origin": "Taiwan"}
    assert (request.name, request["graphql.operation.type"], request["graphql.operation.name"]) == (
        "query Menu",
        "query",
        "Menu",
    )
    # A field that only reads a value says nothing, and `origin` of the second one was too fast
    assert resolvers(request) == ["Query.teas", "Tea.origin"]
    assert request.step("boil").parent == request.step("Tea.origin").id


def test_an_operation_without_a_name_is_named_after_its_field(query: Ask) -> None:
    assert query('mutation { order(name: "oolong") }')[0].name == "mutation order"


@pytest.mark.parametrize("field", ["broken", "slowlyBroken", "returned"])
def test_an_exception_makes_the_request_fail_although_the_status_is_200(query: Ask, field: str) -> None:
    request, answer = query(f"{{ {field} }}")
    assert answer["errors"][0]["message"] == "the kettle broke"
    assert request["http.response.status_code"] == 200
    assert request.failed
    resolver = request.step(f"Query.{field}")
    assert resolver.failed
    assert resolver["error.type"] == "test_graphql.KettleError"
    assert len(resolver.errors) == 1
    assert not request.errors


@pytest.mark.parametrize("asked", ['{ tea(name: "mate") { name } }', "{ sales }"])
def test_an_error_that_is_made_for_the_caller_is_no_failure(query: Ask, asked: str) -> None:
    request, answer = query(asked)
    assert answer["errors"]
    assert not any(step.failed for step in request.walk())


def test_an_operation_without_a_name_shows_the_real_name_of_its_field(query: Ask) -> None:
    assert query('mutation { mine: order(name: "oolong") }')[0].name == "mutation order"

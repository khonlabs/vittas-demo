"""What a step says about a database that the app talks to."""

import functools
from dataclasses import dataclass
from pathlib import PurePath

from opentelemetry.util.types import AttributeValue

from .clean import MAX_SQL, clean_sql, summarize_sql
from .step import StepOptions

# What OpenTelemetry calls them, where libraries for Python have another name
_SYSTEMS = {"mssql": "microsoft.sql_server", "oracle": "oracle.db"}


@dataclass(frozen=True, slots=True)
class Database:
    # The library that talks to it
    native: str
    # What OpenTelemetry calls the kind of database, such as `postgresql`
    system: str
    name: str = ""
    # Empty when it is not a server
    host: str = ""
    port: int | None = None

    @property
    def pool_name(self) -> str:
        """Tells the pools of an app apart."""
        return f"{self.host}/{self.name}" if self.host else self.name or self.system

    def step(self, name: str) -> StepOptions:
        """One round trip, such as `COMMIT`."""
        attributes: dict[str, AttributeValue] = {"db.system.name": self.system}
        if self.name:
            attributes["db.namespace"] = self.name
        if self.host:
            attributes["server.address"] = self.host
        if self.port:
            attributes["server.port"] = self.port
        address = f"{self.host}:{self.port}" if self.port else self.host
        return StepOptions(name, "db", self.native, attributes, server=address or None)

    def query(self, sql: str) -> StepOptions:
        """A query, without the values in it."""
        return _describe(self, sql[:MAX_SQL])


@functools.lru_cache(maxsize=256)
def database_of(native: str, system: str, name: str, host: str = "", port: int | None = None) -> "Database":
    """An app has a few databases, and asks which one it is for every query."""
    # The folder is another one on every machine
    is_file = system == "sqlite"
    return Database(native, _SYSTEMS.get(system, system), PurePath(name).name if is_file else name, host, port)


# An app sends the same few queries again and again, because their values are apart from the text
@functools.lru_cache(maxsize=512)
def _describe(database: Database, sql: str) -> StepOptions:
    text = clean_sql(sql, database.system)
    step = database.step(summarize_sql(text) or "query")
    return StepOptions(step.name, "db", step.native, {**step.attributes, "db.query.text": text}, server=step.server)

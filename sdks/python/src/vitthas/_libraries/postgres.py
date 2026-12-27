"""How the drivers of PostgreSQL say where it is."""

from typing import Any

from vitthas._core.database import Database, database_of


def postgres(driver: str, name: Any, host: Any, port: Any) -> Database:
    # An app can name several servers, for when the first one does not answer. A folder means that there is no network.
    is_known = isinstance(host, str) and host != "" and "," not in host and not host.startswith("/")
    return database_of(
        driver,
        "postgresql",
        name if isinstance(name, str) else "",
        host if is_known else "",
        int(port) if is_known and port else None,
    )

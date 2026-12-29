"""Which libraries are measured."""

from importlib import import_module

from vittas._core.imports import when_imported

# The package that an app imports, and our own module for it
_LIBRARIES = {
    "aiohttp": "aiohttp",
    "asyncpg": "asyncpg",
    "celery.app.base": "celery",
    "graphql": "graphql",
    "httpx": "httpx",
    "marshmallow": "marshmallow",
    "psycopg": "psycopg",
    "psycopg_pool": "psycopg_pool",
    "redis": "redis",
    "requests": "requests",
    "sqlalchemy.engine": "sqlalchemy",
    "urllib3": "urllib3",
    "wtforms.form": "wtforms",
}


def _measure(library: str) -> None:
    import_module(f"{__package__}.{library}").measure_library()


def measure_libraries() -> None:
    for name, library in _LIBRARIES.items():
        when_imported(name, lambda library=library: _measure(library))  # type: ignore[misc]

"""Tells the code of the app from the code of libraries."""

import functools
import sys
import sysconfig
from pathlib import Path
from types import CodeType

OWN_PACKAGE = __name__.partition(".")[0]

_LIBRARY_FOLDERS = ("site-packages", "dist-packages")
_STANDARD_LIBRARY = {Path(sysconfig.get_path(name)).resolve() for name in ("stdlib", "platstdlib")}
# An app can have the SDK next to its own code
_OWN_FOLDER = Path(__file__).resolve().parents[1]
# Where `uvicorn` and other tools are that run an app
_TOOLS = Path(sysconfig.get_path("scripts")).resolve()


def is_own(module: str) -> bool:
    """Says whether a module belongs to this SDK."""
    return module == OWN_PACKAGE or module.startswith(f"{OWN_PACKAGE}.")


@functools.lru_cache(maxsize=4096)
def library_file(file: str) -> str | None:
    """Where a file is inside the folder of all libraries, or nothing when it belongs to the app."""
    # A compiled library names the file that it was made from, which is not on this machine
    if file.startswith("<frozen ") or file.endswith(".pyx"):
        return file
    parts = Path(file).parts
    for index in range(len(parts) - 1, -1, -1):
        if parts[index] in _LIBRARY_FOLDERS:
            return "/".join(parts[index:])
    path = Path(file).resolve()
    for folder in (*_STANDARD_LIBRARY, _OWN_FOLDER):
        if path.is_relative_to(folder):
            return f"{folder.name}/{path.relative_to(folder).as_posix()}"
    return f"bin/{path.name}" if path.parent == _TOOLS else None


def is_of_app(code: CodeType) -> bool:
    return library_file(code.co_filename) is None


def is_app_module(name: str) -> bool:
    """Says whether a class or function that names this as its module was written for the app."""
    file = getattr(sys.modules.get(name), "__file__", None)
    # Built into Python, or typed into a prompt
    return name == "__main__" if file is None else library_file(file) is None


@functools.lru_cache(maxsize=4096)
def file_of(file: str, module: str) -> str:
    """The app is in another folder on every machine, but its modules have the same names."""
    if (library := library_file(file)) is not None:
        return library
    parts = Path(file).parts
    names = module.split(".")
    if parts[-1] == "__init__.py":
        names.append("__init__")
    names[-1] += ".py"
    is_named = names == list(parts[-len(names) :])
    return "/".join(names if is_named else parts[-1:])

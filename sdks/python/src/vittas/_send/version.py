"""What this deploy runs: the commit, or an ID made from the files of the app when there is no commit to find."""

import hashlib
import os
import re
import tomllib
from collections.abc import Iterator, Mapping
from pathlib import Path

# Where a host tells the app which commit it runs
_COMMIT_VARIABLES = (
    "SOURCE_COMMIT",  # Coolify
    "RAILWAY_GIT_COMMIT_SHA",
    "RENDER_GIT_COMMIT",
    "HEROKU_BUILD_COMMIT",
    "HEROKU_SLUG_COMMIT",
)
# A host may also say something like `HEAD`, which is the same after every deploy
_COMMIT = re.compile(r"[\da-f]{7,64}", re.IGNORECASE)
# As long as GitHub and `git log --oneline` show it
_SHORT = 7

# What the app runs, and the files that say which version of each library it gets
_CODE = re.compile(
    r".*\.py|pyproject\.toml|requirements.*\.txt|(?:uv|poetry|pdm|pylock.*)\.(?:lock|toml)|Pipfile\.lock", re.IGNORECASE
)
_NOT_THE_APP = {"node_modules", "__pycache__", "site-packages", "dist-packages"}
# Far more than an app has. The app waits while we read, so give up on a folder that holds other things too.
_MAX_ITEMS = 20_000
_MAX_BYTES = 100 * 1024 * 1024


def _folder_of_app(start: Path) -> Path:
    """The nearest folder that says it is a project. The top of the disk holds the whole system, not only the app."""
    for folder in (start, *start.parents):
        if folder != folder.parent and any(
            (folder / name).exists() for name in ("pyproject.toml", "manage.py", "requirements.txt")
        ):
            return folder
    return start


def project_file(start: Path) -> Mapping[str, object]:
    """The part of `pyproject.toml` that names the app."""
    try:
        content = tomllib.loads((_folder_of_app(start) / "pyproject.toml").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    project = content.get("project") or content.get("tool", {}).get("poetry", {})
    return project if isinstance(project, dict) else {}


def _git_folder(start: Path) -> Path | None:
    for folder in (start, *start.parents):
        git = folder / ".git"
        if git.is_dir():
            return git
        if git.is_file():
            # A second checkout or a repository inside another one only says where its own part is
            return folder / git.read_text(encoding="utf-8").strip().removeprefix("gitdir: ")
    return None


def _checked_out_commit(start: Path) -> str | None:
    """What is checked out, for an app that is updated with `git pull`."""
    git = _git_folder(start)
    if git is None or not (git / "HEAD").is_file():
        return None
    head = (git / "HEAD").read_text(encoding="utf-8").strip()
    branch = head.removeprefix("ref: ")
    if branch == head:
        return head
    # All checkouts of a repository share their branches
    shared = git / "commondir"
    branches = git / shared.read_text(encoding="utf-8").strip() if shared.is_file() else git
    if (branches / branch).is_file():
        return (branches / branch).read_text(encoding="utf-8").strip()
    # Git moves branches that have not changed for a while into one file. A new repository has no commit at all.
    packed = branches / "packed-refs"
    lines = packed.read_text(encoding="utf-8").splitlines() if packed.is_file() else []
    return next((line.split(" ")[0] for line in lines if line.endswith(f" {branch}")), None)


def _code_in(root: Path) -> Iterator[Path]:
    seen = 0
    for folder, folders, files in os.walk(root):
        seen += len(folders) + len(files)
        if seen > _MAX_ITEMS:
            raise ValueError("Too many files")
        # Hidden folders hold caches and tools, and a virtual environment holds libraries
        folders[:] = sorted(
            name
            for name in folders
            if not name.startswith(".") and name not in _NOT_THE_APP and not Path(folder, name, "pyvenv.cfg").exists()
        )
        yield from (Path(folder, name) for name in sorted(files) if _CODE.fullmatch(name))


def _hash_of(root: Path) -> str | None:
    """Stands for the code of the app. It is the same on every machine and after every restart, and changes with the
    code or the libraries. Files that an app writes while it runs, such as uploads, don't count."""
    if root == root.parent:
        return None
    # Not a link that leads nowhere, or something that waits until someone writes into it
    files = [file for file in _code_in(root) if file.is_file()]
    if not files or sum(file.stat().st_size for file in files) > _MAX_BYTES:
        return None
    code = hashlib.sha256()
    for file in files:
        content = file.read_bytes()
        code.update(f"{file.relative_to(root).as_posix()}\0{len(content)}\0".encode() + content)
    return code.hexdigest()


def _is_deployed(environment: str) -> bool:
    """Every change on a developer's machine would look like a deploy. Code is rarely written in a container."""
    if environment.lower() in {"production", "prod"}:
        return True
    if environment.lower() in {"development", "dev", "local", "test"}:
        return False
    return Path("/.dockerenv").exists() or Path("/run/.containerenv").exists()


def deployed_version(env: Mapping[str, str], environment: str, folder: Path) -> str | None:
    for name in _COMMIT_VARIABLES:
        if _COMMIT.fullmatch(env.get(name, "")):
            return env[name][:_SHORT]
    if _is_deployed(environment):
        try:
            commit = _checked_out_commit(folder)
            if commit and _COMMIT.fullmatch(commit):
                return commit[:_SHORT]
            if code := _hash_of(_folder_of_app(folder)):
                return f"build {code[:_SHORT]}"
        except (OSError, ValueError):
            # The app may not read everything in its folder, and then the version stays unknown
            return None
    version = project_file(folder).get("version")
    return version if isinstance(version, str) else None

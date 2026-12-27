# 0042 Python installs a file from the receiver, and not a name from an index

Status: accepted (2026-12-27). Extends [ADR 0014](0014-serve-sdk-from-ingest.md), [ADR 0020](0020-keep-every-sdk-file.md) and [ADR 0036](0036-receiver-is-the-registry-for-go-and-java.md) to Python

## Context

The project owner asked for an SDK for FastAPI and Django. The receiver already has the SDKs for the other languages: a file behind a URL for npm, a module proxy for Go and a repository for Maven. Python can do either. `pip`, uv and Poetry install a wheel from its URL, and they can also ask an index for a name.

## Decision

- `ingest` answers `/sdk/python/vitthas-<version>-py3-none-any.whl` with a wheel. An app installs this address, and `pyproject.toml` or `requirements.txt` keeps it.
- `scripts/pack-sdk` makes the wheel itself, in TypeScript. A wheel without compiled code is a zip with the source files and three lists. The same source always gives the same bytes, so packing can still fail when a published version changes.
- FastAPI and Django share one package. It depends on OpenTelemetry and `requests`, and on no framework.
- It shares `SDK_VERSION` with the others.

## Consequences

- An app can be connected right after `docker compose up -d`, with one command and no settings. HTTP is fine, also from another machine.
- Vitthas can be built without Python. Only the tests of the SDK need uv.
- A new version means a new address. The Connect page and the README say so, and tools that update dependencies don't find it by themselves.
- A name that the app installs can't be taken by someone else. `vitthas` is not on PyPI.
- A CI that builds an app has to reach the receiver, as with the other languages.

## Alternatives not chosen

- **An index in the receiver**, as Go and Java have. `pip` asks every index it knows and takes the highest version, so anyone could publish `vitthas` 99 on PyPI and every app would install it. uv is safe from that, but needs a block of settings in the app.
- **PyPI.** Nothing about the address would be left in the app. But it needs an account and a release of its own, a version can never be replaced, and an installation without internet access could not install the SDK. This stays possible later.
- **`uv build` for the wheel.** Everyone who builds the image would need Python tools for a file that takes about 80 lines of code to make. The result was compared with the one of `uv build`: the code is the same.
- **One package for each framework**, as for npm. All of them would hold little more than an import, because nothing is downloaded for the framework that the app doesn't have.

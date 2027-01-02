# Vittas for Python

Sends every step of a [FastAPI](https://fastapi.tiangolo.com), [Django](https://www.djangoproject.com) or [Flask](https://flask.palletsprojects.com) app to Vittas: middleware, permissions, checking the input, views, services, database queries and outgoing requests. Also sends its logs and metrics. Needs Python 3.11 or later.

The SDK reads the address and API key from the variables of the Connect page, or from the `.env` in the folder where your app runs. When something is missing, it says so once in your terminal, and your app runs as usual.

## Install

Your Vittas server has the package. The Connect page fills in the right address.

```sh
uv add http://localhost:4318/sdk/python/vittas-0.14.0-py3-none-any.whl
pip install http://localhost:4318/sdk/python/vittas-0.14.0-py3-none-any.whl
poetry add http://localhost:4318/sdk/python/vittas-0.14.0-py3-none-any.whl
```

In a `requirements.txt`, write `vittas @ ` before the address.

## FastAPI

For FastAPI 0.115 and later. Wrap your app where you make it:

```python
from fastapi import FastAPI
from vittas.fastapi import vittas

app = vittas(FastAPI())
```

You get the same app back. It works with uvicorn, gunicorn, hypercorn and granian, with several workers, and with apps that you mount in it.

## Django

For Django 5.2 and later, with WSGI and with ASGI. Add one line to your settings:

```python
INSTALLED_APPS = [
    "vittas.django",
    # Your apps
]
```

Django REST Framework, Django Ninja, Channels and the tasks of Django 6 are measured as well, also with the `django-tasks` package for older versions. Commands such as `migrate` and `shell`, and the tests of your app, send nothing.

## Flask

For Flask 3.0 and later. Wrap your app where you make it, also inside a function such as `create_app()`:

```python
from flask import Flask
from vittas.flask import vittas

app = vittas(Flask(__name__))
```

You get the same app back. Hooks, blueprints, class-based views, error handlers, Flask-Login, Flask-WTF, Flask-SQLAlchemy, Flask-RESTful, marshmallow, Flask-Sock and Flask-SocketIO are measured as they are. It works with gunicorn, uWSGI, waitress and `flask run`. Commands such as `flask db upgrade` and `flask shell` send nothing.

## Services

Python has no container that makes your services, so mark the ones that you want to see:

```python
from vittas import trace


@trace
class OrderService:  # every public method
    def create(self, order): ...


@trace
def price_of(order): ...  # one function


with trace("render the invoice"):
    ...
```

What FastAPI gets from `Depends()` shows up without it, except for methods that call themselves or that your app also keeps somewhere else, such as in a list of handlers.

## Settings

The variables of the Connect page are enough. Everything can also be set in code, with `vittas(FastAPI(), service="shop")`, the same for Flask, or `VITTAS = {"service": "shop"}` in the settings of Django:

| Option | In place of | What it does |
| --- | --- | --- |
| `endpoint` | `OTEL_EXPORTER_OTLP_ENDPOINT` | The address of the receiver |
| `api_key` | `OTEL_EXPORTER_OTLP_HEADERS` | The key of the project |
| `service` | `OTEL_SERVICE_NAME` | The name of the service |
| `version` | `OTEL_RESOURCE_ATTRIBUTES` | See [the version of your app](#the-version-of-your-app) |
| `environment` | `APP_ENV` or `ENVIRONMENT` | Such as `production` |
| `logs=False` | `OTEL_LOGS_EXPORTER=none` | Sends no logs |
| `metrics=False` | `OTEL_METRICS_EXPORTER=none` | Sends no metrics |
| `layers={"tenant": "guard"}` | | Says what a middleware, hook or dependency is, see below |
| | `OTEL_SDK_DISABLED=true` | Turns everything off |

A name such as `require_user` or `TenantPermission` says that it is a guard, and so does everything in `fastapi.security`. When the guess is wrong, say it yourself with `layers`. The layers are `middleware`, `guard`, `pipe`, `handler` and `provider`.

## Background work

| What | What you see |
| --- | --- |
| Celery | A trace for every task. It continues the trace of the request that sent it |
| Tasks of Django | A trace for every task. Django has no place for what a trace needs, so one that runs in another process does not continue the trace of the request |
| `BackgroundTasks`, `asyncio.create_task`, threads and executors | A step in the request that started them, also when it starts up to 5 seconds after the answer was sent |
| Messages of a WebSocket, in FastAPI, Channels, Flask-Sock and Flask-SocketIO | A trace for every message that arrives |

A Celery worker of a Django project needs nothing. Any other worker starts the SDK itself, before it makes its app:

```python
import vittas
from celery import Celery

vittas.start(service="shop-worker")
celery = Celery("shop")
```

Anything else that runs on its own, such as a schedule, a management command or a queue that the SDK does not know, is a job:

```python
from vittas import headers, job


@job("nightly report")
def send_report(): ...


queue.send(body, headers=headers())  # where you send a message

with job("receipts", headers=message.headers):  # where you handle it
    ...
```

A message that waited longer than a minute gets its own trace. The time and errors of a job count for the job alone, not for the request that sent it.

## GraphQL

With Strawberry and Graphene, every operation is its own route, such as `QUERY Feed`, with a step for each resolver that you wrote. Nothing to add.

## Errors

An exception is sent once, at the step that raised it, with its root cause. Behind a 4xx it is no failure. When you catch one and answer by yourself, tell Vittas:

```python
from vittas import record_error

except PaymentError as error:
    record_error(error)
    return JSONResponse({"detail": "Try again later"}, status_code=502)
```

When the input is wrong, the step says which fields and which rules they broke, such as `body.items.*.amount: greater_than`. What the caller sent never leaves the app.

An exception that ends your app is sent, with the last logs and steps, and so is one that keeps it from starting. Your app ends the way it does without the SDK. So is one that ends a thread, or a task of asyncio that nobody waits for, although your app goes on then.

## Logs

What your app writes with `logging`, loguru or structlog shows up in Vittas, at the step of the request that wrote it. Your terminal and your files look the same as before. Lines that your settings leave out, also with the level or a filter of a handler, are not sent either. `print` is no log. Secrets are hidden, and in lines at the level of an error also what a database says about the values that it was sent.

## Metrics

The memory, processor use, threads, garbage collection and event loop of your app are sent every 30 seconds, and how busy the connections of each database pool are. Add your own numbers to them:

```python
from vittas import counter, gauge, histogram

orders_created = counter("orders.created", unit="{order}")
email_duration = histogram("email.duration", unit="ms")
gauge("queue.length", queue.qsize)

orders_created.add(1, {"plan": "pro"})
email_duration.record(84)
```

What you send with a number, such as `plan`, splits it into one line for each value. Use only what has a few possible values, never the ID of a user or an order.

## The version of your app

Vittas compares requests before and after each deploy, so it has to know when the code is new. The SDK finds out by itself: the version is the commit that Coolify, Railway, Render or Heroku deployed, or the one that is checked out. Without a commit it is an ID made from your `.py` files and your lockfile, such as `build a1b2c3d`.

This works in a container or with `APP_ENV=production`, so what you change on your own machine is not a deploy. There, the version is the one in `pyproject.toml`. To name a version yourself, set `OTEL_RESOURCE_ATTRIBUTES=service.version=...` with every deploy.

## Libraries it sees by itself

| What | Library |
| --- | --- |
| Databases | Everything through the ORM of Django or SQLAlchemy 2, asyncpg, psycopg 3 |
| Redis | `redis`, also with asyncio |
| Checking the input | marshmallow 3.22, and WTForms with or without Flask-WTF |
| Outgoing requests | httpx, requests, urllib3, aiohttp. The other service continues the trace |

## With your own OpenTelemetry

An app that sets up OpenTelemetry keeps it as it is, also with Sentry. The SDK runs beside it, sends its own data to Vittas, and adds nothing to yours. Spans that your app makes itself only go where your setup sends them. Without a setup of your own, they go to Vittas.

## Servers

While Vittas is away, such as for an update, your data waits in memory, up to 16 MB for each of traces, logs and metrics, and is sent when it is back. What is still waiting is sent when the server stops, and each worker process sends its own data. uWSGI needs `--enable-threads`, as for anything else with a thread. It gives a worker that is still busy when it stops no chance to send, so up to the last second of that one can be missing.

## What it does not measure

- Functions of your code without `@trace`. Python has no place where all of them can be seen without slowing down every call
- A generator with `@trace`, because it does its work while someone else reads it
- MongoDB, SQLAlchemy older than 2, and psycopg2, PyMySQL or `sqlite3` when your code calls them itself and not through an ORM
- `stream` and `copy` of psycopg
- gRPC, Kafka and RabbitMQ, except with `job(..., headers=...)`
- `urllib.request`. With `stream=True` in requests, a step ends when the headers are there
- What a WebSocket sends without being asked
- Under WSGI, that a caller left before the answer
- WebSockets in Flask with other extensions than Flask-Sock and Flask-SocketIO
- Connexion, which takes what it needs from its Flask app before `vittas` sees that app
- A WSGI middleware around `app.wsgi_app` has no step of its own. Its time is in the request

Time spent in these shows up in the step that calls them.

## Data it never collects

Bodies, headers, query strings, arguments of tasks, values in SQL and Redis keys never leave the app, unless your app writes them to its log. Databases repeat values in their errors, such as an email that is already taken. Those become `?`. IDs, keys and email addresses in a path become `:id`.

A log is sent the way your app wrote it. Values that are named like a password, token, cookie or key are replaced with `[Redacted]`, but the SDK cannot recognize other private data. An email address in an error, or in a line at level `error` and above, is always a `?`, also one that you wrote yourself, such as `Contact ?`, because the SDK cannot tell it from one of a customer. Lines that a library writes, such as Django, Gunicorn, Celery or httpx, are cleaned like errors, so paths lose their IDs, addresses their query, and a task of Celery what it returned.

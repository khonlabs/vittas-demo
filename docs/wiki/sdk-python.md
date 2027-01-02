# The SDK for Python

`sdks/python` is one package with an adapter for FastAPI 0.115, one for Django 5.2 and one for Flask 3.0, and later versions of each. It has what `packages/sdk` and `packages/sdk-nestjs` have for NestJS, with the same attributes and the same rules. [Framework adapters](adapters.md) explains those, and this page has what is different in Python. How to use it is in its [README](../../sdks/python/README.md).

| Part of `src/vittas` | Job |
| --- | --- |
| `__init__.py`, `fastapi.py`, `django`, `flask.py` | All that an app may import |
| `_start.py` | Puts the other parts together, once for each process |
| `_core` | Creates steps, records errors, carries the trace on, removes personal data by [the list](../../sdks/cleaning.json) that the SDKs of all languages follow. Knows no framework and sends nothing |
| `_send` | Sends OTLP, finds the version, reads loggers, measures the process, notices when it ends |
| `_fastapi`, `_django`, `_flask` | One adapter each. Django REST Framework, Django Ninja and Channels are files in `_django`, and Flask-Login is one in `_flask`. Django and Flask share `_core/wsgi.py`, which follows an answer until the server has read it |
| `_libraries` | One file for each library, for databases, queues, GraphQL and outgoing requests |

It is one package and not one for each framework, because a Python app installs what it needs by itself and nothing has to be left out of a build. A file for a library is only imported when the app imports that library, which `_core/imports.py` waits for.

## How it works

Python can replace any function while the app runs. So everything is measured from inside the app, without a command that starts it in another way, such as `opentelemetry-instrument`.

- **Functions of libraries are replaced one by one with `patch`.** When a version doesn't have the function, only its steps are missing. A mistake in the code around it is caught by `safely`, said once, and never reaches the app
- **Functions of the app are replaced by a `StandIn` when a framework looks at them.** It is equal to the function, has the same hash and everything else that the function has. FastAPI uses functions as keys, in `dependency_overrides` and to call each dependency once, and Django returns the receivers of a signal to whoever sent it
- **The current step is in a `ContextVar`**, so it follows `await` and tasks by itself. A thread starts without any, so `_core/threads.py` hands over the trace and nothing else
- **An exception that nobody caught is heard of where Python tells about it**, in `uncaught.py`: `sys.excepthook` for the process, `threading.excepthook` for a thread, and the loop of asyncio for a task or callback. What the app has set there is still called. An app that sets a hook of its own after the SDK has started takes the place of ours. The loop hears of a task when nobody can ask for its result any more, so what the app handles later is never sent. Only tasks with code of the app in the stack count, because libraries leave some behind themselves
- **Such an exception belongs to the step that raised it**, or else to what the thread or task was started in. A task only tells that since Python 3.12. A thread or task that did a job is left out, because that job has failed with it already, as with every event of Flask-SocketIO. `thrown.py` remembers both for as long as the exception is there
- **What a request or job leaves behind belongs to it when it starts within 5 seconds of its end**, or within 10 minutes inside of a step that is still going on. That is [the rule of every SDK](adapters.md#steps). A thread or task that polls keeps the context of the request that started it, and would be a part of it for as long as the app runs. `StepSpan.step` decides this, the one place where everything asks where it belongs, by the rule in `entry.py`
- **An exception is read where it was raised**, because frameworks clear its stack when they have made an answer. Its cause is what `raise ... from ...` names. Python also notes what else was going on, but `except KeyError: raise OrderMissing(...)` is about the order
- **Only the request itself is a server span.** Vittas counts each one as a request. So steps that share its layer, such as writing the response or waiting for a thread, are internal
- **A job can go on for hours**, so a request or job only keeps what is still open. An exception holds all variables of the functions that it passed through, so its text is taken out at once and only the last 32 stay until the end, to notice when one passes another step. If they stayed longer, they and their request would hold on to each other, and Python would free neither before its next search for such circles. What a failed step means is only known at the end, but no more than 200 wait for it. The app went on after those before, so it has dealt with them

### When an answer began

`open_ended.py` has the rule for answers that [stay open](adapters.md#answers-that-stay-open), and `HTTPRequest` in `request.py` keeps the two moments that it needs. Each adapter says when they come.

| | Headers went out | First part went out |
| --- | --- | --- |
| ASGI | `http.response.start`, or `websocket.accept` | The first `http.response.body` that has something in it |
| WSGI | With the first part, because a server has to wait for it. For a WebSocket, when Flask-Sock has accepted it | When the server has the first part that is not empty |

Daphne keeps the headers of ASGI until the first part, unlike uvicorn, Hypercorn and Granian. So `_keeps_headers` in `asgi.py` asks whether the app runs in Daphne. `test_open_ended.py` compares the span with what a caller sees who stays connected to a real server.

### FastAPI

`vittas(app)` returns the same app, with one function around it that sees each request from the first byte to the last.

| Part | How it gets its step |
| --- | --- |
| Middleware | The app puts its middleware together at the first request. Each class is replaced then, in the same order |
| Dependencies and endpoints | FastAPI describes every function once, when the app starts. The stand-ins go into that description, and one that FastAPI would run in another way is left out |
| Services | What a dependency gives, and the objects it uses itself, when their class belongs to the app and doesn't hold data. A method that calls itself, or that the app keeps somewhere else too, is left alone |
| Checking the input, making the answer | The functions of FastAPI that do it |
| Background tasks | Each is a step. They run one after the other, so several have one around them, or a later one would begin too long after the request to belong to it |
| Waiting for a thread | Functions without `async` share 40 threads, and a slow one lets all others wait |
| Messages of a WebSocket | The request lasts as long as the connection, and each message in it is a job until the next one. An app can receive in one task and work in another, which does not see what the first one puts into its context. So all of them have one object for the socket, which knows the message that is being handled. A task that was started for one message stays with it |

`fastapi.py` only imports FastAPI, and everything else in `_fastapi/setup.py` is loaded once the SDK is on. So when a new version of FastAPI has moved something, the steps are missing, and the app still starts. If the middleware can't be put together with our steps, it is put together without them.

`apps/fastapi_corners.py` is an app with habits that are easy to break, and `test_fastapi.py` compares its answers with and without the SDK. See [ADR 0054](decisions/0054-python-runs-beside-the-app.md).

### Django

`vittas.django` in `INSTALLED_APPS` does its work before the first request. It doesn't run for commands of Django such as `migrate`, or for the process of `runserver` that only watches files. Which command runs is read from what Django is doing and not from the name of the file, because apps rename `manage.py`.

| Part | How it gets its step |
| --- | --- |
| Requests | Over ASGI, the messages between server and app. Over WSGI, the server gets an object that reads the answer and closes it. It is made for each request, because an app can give one answer to several requests |
| Middleware | Django joins it with one function for each part, which is replaced |
| Permissions | Mixins, `@login_required` and other decorators, the classes of Django REST Framework, `auth` in Django Ninja |
| Views, forms, templates, signals, tasks | The functions of Django that call them. Only receivers of the app are shown, and not the signals for every row |
| Queries | Below the ORM and raw cursors, so with any driver |
| Channels | An `AsyncConsumer` that answers over HTTP is a request, with the route of the `URLRouter` that led to it. So is one for a WebSocket, which lasts as long as the connection, and each message in it is a job |

- **What a request leaves in the context lets go of it at the end.** A thread or timer that goes on has the same context, and would keep the request and its answer in memory
- **Nothing is kept by view, form or receiver.** An app can make them while it runs, and Django forgets a receiver when nobody else holds it. So `options.py` only remembers names
- **A request that the app makes to itself**, as with the test client, shows its steps inside the one around it, and does not change its route, status or errors
- **The route is only looked up again when a middleware answered first.** That runs the path converters of the app, so not after Django found no view
- **A class of REST Framework only gets steps on functions.** A `staticmethod` in place of a method gets other arguments
- **Another library may have come first.** Sentry puts functions in place of the methods of a middleware, and `adrf` makes the request of REST Framework by itself. Sentry also puts an iterator of its own into an answer that is still being sent. So the adapter asks for what Django and REST Framework need, and not for how it is made
- **Someone who closes a WebSocket is no failure.** The app only finds out when it sends the next message, as an `OSError`. Only that one is left out
- **A dictionary of REST Framework has keys that the caller chose**, so an error in it is told without them

`tests/answers.py` asks one app everything with and without the SDK, over WSGI and ASGI, and compares the answers. A case that was wrong once belongs in there.

### Flask

`vittas(app)` returns the same app and puts nothing into it. The functions of the class `Flask` are replaced once for the process, so blueprints, extensions and hooks that come later are seen too. An app that was not given to `vittas` in the same process is measured as well.

| Part | How it gets its step |
| --- | --- |
| Requests | `Flask.__call__` and `Flask.wsgi_app`, because an app can put middleware around the second one. The request ends when the server has read the last part of the answer |
| Hooks, views, error handlers, teardown | Flask asks `ensure_sync` for each function right before it calls it. The name of the function that asks says what it is for |
| Login | Flask-Login loads the user when something first asks for it, which is the step `load user`. A caller who isn't logged in was stopped by `login_required` |
| Body, forms, templates, JSON | The functions of Flask, Werkzeug, WTForms and marshmallow that do it |
| Errors | `Flask.log_exception`, which also runs when Flask-RESTful handles the error |
| Messages of a WebSocket | With Flask-Sock, the request has the status 101 and lasts as long as the connection, and each message is a job until the app asks for the next one. With Flask-SocketIO, each event is a job, and the requests that only carry events are left out |

- **The lists of the app stay as they are.** Extensions read `before_request_funcs` and `view_functions`, and compare what is in there. So no function is replaced in them
- **An answer that is a list, or the server's own object for a file, reaches the server unchanged.** Everything else gets an object around it that also closes it
- **The first exception that nobody handled is the cause.** A hook after the request can fail because of it, and Flask then only tells about the hook
- **A request that the app makes to itself with the test client** ends when its last byte was handed over, because many callers never close that answer
- **Nothing of ours is in `environ`.** Apps write it down, pickle it or send it to a queue. The request is found through the context instead
- **The process that only watches files sends nothing**, with `flask run --debug` and `app.run(debug=True)`. With the second one, the app is loaded in it too

`tests/apps/flask_shop.py` has the habits that are easy to break. The tests also pass with Flask 3.0 and Werkzeug 3.1.

## Databases and other libraries

| Library | How it is measured |
| --- | --- |
| The ORM of Django | The wrapper that it puts around the cursor of any driver |
| SQLAlchemy 2, also with SQLModel | The methods of its connection that send something. Rows that go in together are one step |
| asyncpg, psycopg 3 | The methods that send something. They are wrapped as they are found, because another library may have wrapped them before |
| `redis` | The two methods that send a command or a pipeline |
| httpx, requests, urllib3, aiohttp | The method that sends one request. The step ends when the body was read |
| Celery | Its own signals, and headers with the trace in the message. The headers have names of our own, because the OpenTelemetry of the app writes `traceparent`. Tested with workers that use processes, threads and one at a time |
| marshmallow, WTForms | The method that checks. The fields that were wrong and the rules are kept, without names that the caller chose. A schema inside another one belongs to its step |
| graphql-core, with Strawberry, Graphene or Ariadne | The resolvers of the app, from the first operation on, which every server begins by checking the schema |

- When one library is built on another, such as SQLAlchemy on psycopg, only the outer one makes a step
- An exception that a signal handler raises can come up in the middle of our code, such as the time limit of a task in Celery. `_core/safely.py` keeps our own mistakes away from the app, but lets this one go on, because the app waits for it
- `_core/clean.py` takes values out of SQL, addresses and messages. Anyone can write a long text into a message, such as the path of a 404, so its patterns take linear time, and a text is cut to twice its limit first

## Sending

`_send/destination.py` puts these together:

| File | Job |
| --- | --- |
| `outbox.py` | One list for each kind of data, and the one thread that sends. A batch stays until Vittas has accepted it, and is sent again as the same bytes. What the app does while many batches are sent is packed in between, so a long wait for Vittas ends without a loss |
| `weight.py` | About how many letters an item keeps in memory. A batch closes at 2 million of them, and above 32 million outside of a batch new items are dropped, the same as in .NET |
| `connection.py` | One request to the receiver, and what the app hears when it fails |
| `bell.py` | Wakes the thread, and lets `flush()` wait for it. Works in a signal handler that interrupts itself, where a lock of `threading` would wait forever |
| `encode.py` | Writes spans and lines as protobuf. The one of OpenTelemetry took more time than measuring, because it makes an object for every attribute. This one remembers the bytes of attributes that it wrote before, and a test compares both |
| `own_span.py` | The span of a step, which is lighter than one of OpenTelemetry. `cleaned_span.py` is for spans that others make |
| `metrics.py` | The numbers of the app. OpenTelemetry adds them up, in a thread of its own, so one that takes long to read keeps nothing else waiting |

- **While Vittas is away, memory ends at 16 MB of batches and 32 million letters for each kind of data.** An app that logged 20,000 answers of 40 KB meanwhile grew by 57 MB. What found no room is counted, and the app hears the number when Vittas is back. A line lets go of what it will not send right away, because cleaning it comes later
- **The app hears about each cause once.** When Vittas is away or the key is wrong, that is one line for all kinds of data, and one more when sending works again. A batch that Vittas refuses, such as one that is too large, is about that batch only. So each status is said once for as long as the app runs, and nothing is said to work again after it
- **Each server ends in its own way.** Python runs `atexit` when it ends by itself, but not after a signal, not in a process that was copied, and not in uWSGI. `_send/stop.py` has one function for each, and `test_servers.py` proves that the last request arrives with uvicorn and gunicorn, with workers, threads and `preload_app`
- **Servers copy a process that already runs.** Every copy gets an ID of its own, so its metrics are not mixed with those of others. A thread of the original can hold a lock at that moment, and no thread in the copy would ever open it, so `_core/locks.py` opens all of them there
- **In uWSGI, the process that is only copied starts no thread.** uWSGI copies the lock of the interpreter as it is, so a thread that waits for it at that moment leaves the copy waiting forever. `_core/forks.py` knows that process, and starts our work in each copy
- **A copy starts with nothing to send.** What the original has not sent yet is not its own, and its counters begin at zero. With gevent, a copy also gets our thread, which goes to sleep there for good. Ending it would write an error into the log of the app
- **A copy made with `multiprocessing` waits half a second for Vittas when it ends**, and not 2, because the request that made it often waits for it
- **`flush()` waits for what was there when it was called**, and not for what comes after. An app that is busy would never get to the end of that
- **The decision to sample is passed on, and never followed.** Vittas gets every request, but the app that is called next hears the flag that this one was given. When the app has an OpenTelemetry of its own that decided about this request, its decision is the one that counts, also in threads. Only a trace that starts here, with nobody else deciding, says that it is sampled
- **A line of the log is sent when a handler of the app has taken it**, because each handler has a level and filters of its own. Python tells nobody about that, so `_send/logs.py` stands in for the function that every handler goes through. What a library hands over next to a line without writing it, such as the arguments of a task of Celery, is left out
- **A line at the level of an error is cleaned like the message of an exception**, because many apps write only `str(error)`, and a database puts what it was sent into it. Below that level only secrets are hidden, and the rest stays as the app wrote it
- **A line that a library writes is cleaned at every level**, in `_send/library_lines.py`, because nobody chose what is on it. Gunicorn repeats the address of a request, Django the path, httpx the query, and Celery what a task returned or the text of its exception

## Apps with their own OpenTelemetry

The SDK runs beside it and shares nothing, whichever of the two starts first. Only when the place for traces is still free at the first request, the SDK takes it, so that libraries which use OpenTelemetry show up in Vittas. See [ADR 0054](decisions/0054-python-runs-beside-the-app.md). FastAPI measures requests by itself since 0.142 as soon as OpenTelemetry is there. That would show every request twice, so it is turned off, unless the app gave it a destination of its own. The SDK then stays apart from it, because an app can do that without telling the rest of the process. FastAPI can also set itself up from the variables of the Connect page, and that is turned off when they lead to Vittas.

- **The current step has a context of its own**, in `_core/context.py`. The packages of OpenTelemetry that measure a framework begin each request with an empty context. They would take our step away, and what we put back would take their span away. Only when libraries send to Vittas is it the context of OpenTelemetry, because they find the step there. Which one it is depends on the first request, so `settle()` has to come before a request or job reads the context
- **The SDK goes around the app of FastAPI, not into its middleware.** The package for FastAPI looks at the outermost middleware and does nothing when it is not the one of Starlette
- **When libraries send to Vittas, the packages that measure requests get a tracer that records nothing**, because Vittas has those requests already

`test_beside.py` runs an app of each framework with these packages, and compares the spans of the app with and without the SDK.

## What is not measured, and why

- **Functions without `@trace`.** Python can call a function for every call in the process, which is what a profiler does, and it slows down all code. FastAPI's dependencies say which objects are services, and Django and Flask have nothing like it
- **Generators with `@trace`.** They do their work while someone else reads them, so their time would be the one of the reader
- **The way from a request to a task of Django in another process.** A task is stored with its arguments only, and changing those would change what the app sees
- **Permissions and throttles of `django-ninja-extra`.** It has its own way to run them. Its handlers have steps
- **WebSockets in Flask with other extensions** than Flask-Sock and Flask-SocketIO. Each has its own way to run them
- **WSGI middleware.** It is a function around the app, and nothing says what belongs to it and what to the app inside
- The rest is in the [README](../../sdks/python/README.md#what-it-does-not-measure)

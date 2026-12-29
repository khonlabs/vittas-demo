"""A worker without FastAPI or Django."""

import logging
import os

from celery import Celery

import vittas

vittas.start(service="shop-worker")

app = Celery("shop", broker=os.environ["SHOP_BROKER"])
app.conf.task_ignore_result = True
app.conf.broker_connection_retry_on_startup = True
log = logging.getLogger("shop")


class OutOfStockError(Exception):
    pass


@app.task
def brew(tea: str) -> None:
    log.warning("Brewing")
    serve.delay(tea)


@app.task(name="serve the tea")
def serve(tea: str) -> None:
    pass


@app.task(bind=True, max_retries=1, default_retry_delay=0)
def order(self, tea: str) -> None:
    try:
        raise OutOfStockError(f"No {tea} left")
    except OutOfStockError as error:
        raise self.retry(exc=error) from error


@app.task(throws=(OutOfStockError,))
def look(tea: str) -> None:
    raise OutOfStockError(f"No {tea} left")


@app.task
def sell(tea: str) -> None:
    raise OutOfStockError(f"No {tea} left")
